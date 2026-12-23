// C3 — supervisor crash recovery. The Omega supervisor runs on the host, but its ONLY allowed command is the absolute
// docker.exe path with a fixed hardened argv (see docker.mjs); every payload runs inside the C1 isolation boundary.
//
// usage: node c3-supervisor.mjs <scenario> drive
//   scenario: kill-supervisor  (TerminateProcess on the supervisor node process only)
//             kill-tree        (taskkill /T /F: supervisor and its docker.exe client child)
// internal roles (spawned by drive): supervise | recover
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quietProcess, stateDir, reset, appendJsonl, readJsonl, archive, ROOT } from "./lib.mjs";
import { DOCKER, LABEL, docker, dockerCliEnv, hardenedRunArgs, inspectSecurity, cleanupOurs, ourContainers } from "./docker.mjs";

quietProcess();
const [scenario, role] = process.argv.slice(2);
if (!["kill-supervisor", "kill-tree"].includes(scenario)) { console.error("scenario: kill-supervisor|kill-tree"); process.exit(2); }
const dir = stateDir(`c3-${scenario}`);
const inDir = join(dir, "ws", "in"), outDir = join(dir, "ws", "out"), hostWork = join(dir, "host"), tmp = join(hostWork, "tmp");
const SESSIONS = join(dir, "subagent-sessions.json");
const SUPERVISOR_ID = `m0c-c3-${scenario}`;
const SCEN_LABEL = `${LABEL}.scenario=${scenario}`;
const containerName = (job) => `m0c-c3-${scenario}-${job}`;
const log = (step, data) => { const row = { scenario, role, step, at: new Date().toISOString(), ...data }; appendJsonl(join(dir, "results.jsonl"), row); console.log(JSON.stringify(row)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Omega pieces shared by supervise/recover ----
async function omegaSupervisor() {
  // LocalSandbox makes its private temp dir under os.tmpdir() of THIS process (policy env only reaches commands), and a
  // force-killed supervisor cannot delete it. Point this process's temp at the test tree so nothing lands in %TEMP%.
  mkdirSync(tmp, { recursive: true });
  process.env.TEMP = tmp; process.env.TMP = tmp; process.env.TMPDIR = tmp;
  const omega = await import("@future-agi/omega-core");
  const sandbox = new omega.LocalSandbox({
    root: hostWork, commandAllowlist: [DOCKER], inheritEnv: false,
    env: dockerCliEnv({ TMP: tmp, TEMP: tmp }), timeoutMs: 120000,
  });
  const runner = new omega.CommandSubagentRunner({ defaultTimeoutMs: 120000 });
  const store = new omega.FileSubagentSessionStore(SESSIONS);
  const supervisor = new omega.SubagentSupervisor({ runner, store, supervisorId: SUPERVISOR_ID, maxDepth: 1, maxConcurrent: 2 });
  const profileFor = (job, sleepMs) => omega.createShellSubagentProfile({
    id: `docker-worker-${job}`, name: `isolated worker ${job}`, command: DOCKER,
    args: hardenedRunArgs({ name: containerName(job), labels: { [`${LABEL}.scenario`]: scenario, [`${LABEL}.job`]: job }, inDir, outDir },
      ["/ws/in/worker.mjs", job, String(sleepMs)]),
    cwd: hostWork, timeoutMs: 120000,
  });
  return { omega, sandbox, store, supervisor, profileFor };
}
const sessionView = (r) => r && ({ id: r.id, status: r.status, supervisorId: r.supervisorId, supervisorProcessId: r.supervisorProcessId,
  profileId: r.profileId, error: r.error, exitCode: r.result?.exitCode, cancelled: r.result?.cancelled, stdout: r.result?.stdout?.trim?.().slice(0, 120) });
const ground = async (job) => {
  const s = await inspectSecurity(containerName(job));
  return { container: s.error ? "absent" : s.state, doneMarker: existsSync(join(outDir, `done-${job}.json`)),
    workerStarts: readJsonl(join(outDir, "started.jsonl")).filter((e) => e.job === job).length,
    effects: readJsonl(join(outDir, "effects.jsonl")).filter((e) => e.job === job).length };
};
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Host-side read-only query: our docker.exe client processes (matched by our container-name prefix only).
const ourDockerClients = () => {
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      `@(Get-CimInstance Win32_Process -Filter "Name='docker.exe'" | Where-Object { $_.CommandLine -match 'm0c-c3-${scenario}' } | Select-Object ProcessId,ParentProcessId) | ConvertTo-Json -Compress`],
      { encoding: "utf8", windowsHide: true }).trim();
    return out ? [].concat(JSON.parse(out)) : [];
  } catch { return []; }
};

// ================= role: supervise (this process is the one that gets killed) =================
if (role === "supervise") {
  const { sandbox, supervisor, profileFor } = await omegaSupervisor();
  const rec = await supervisor.start({ task: "isolated worker job-1 (8 s, then one non-idempotent effect)", profile: profileFor("job-1", 8000), sandbox });
  writeFileSync(join(dir, "supervise-started.json"), JSON.stringify({ pid: process.pid, sessionId: rec.id }));
  log("started", { session: sessionView(rec) });
  const done = await supervisor.wait(rec.id); // never reached when killed
  log("finished-without-kill", { session: sessionView(done) });
  process.exit(0);
}

// ================= role: recover (new supervisor process, same supervisorId and store) =================
if (role === "recover") {
  const { sandbox, store, supervisor, profileFor } = await omegaSupervisor();
  const before = (await store.list()).map((r) => ({ ...sessionView(r), supervisorProcessAlive: r.supervisorProcessId ? isAlive(r.supervisorProcessId) : null }));
  log("1 persisted state on restart", { sessions: before, groundTruth: await ground("job-1"), dockerClients: ourDockerClients() });

  const swept = await supervisor.sweepStaleSessions();
  log("2 sweepStaleSessions", { swept: swept.map(sessionView), groundTruthNow: await ground("job-1") });

  // NightOps reconciliation policy: the container + done-marker are ground truth; never relaunch while either exists.
  let g = await ground("job-1");
  let reconciliation;
  if (g.container !== "absent" && g.container.status === "running") {
    const w = await docker(["wait", containerName("job-1")], { timeoutMs: 60000 });
    g = await ground("job-1");
    reconciliation = { action: "waited for still-running orphan container", waitExit: w.stdout, after: g };
  } else {
    reconciliation = { action: "container already finished", after: g };
  }
  reconciliation.verdict = g.doneMarker && g.container?.exitCode === 0 ? "COMPLETED (by orphan container)" : g.container === "absent" ? "LOST (relaunch eligible)" : "FAILED";
  appendJsonl(join(dir, "reconcile-ledger.jsonl"), { job: "job-1", ...reconciliation });
  log("3 reconcile against container ground truth", reconciliation);

  // Control: a naive recovery that blindly relaunches job-1 through the supervisor.
  const naive = await supervisor.wait((await supervisor.start({ task: "NAIVE relaunch of job-1", profile: profileFor("job-1", 500), sandbox })).id);
  log("4 naive relaunch of job-1 (control)", { session: sessionView(naive), stderr: naive.result?.stderr?.trim().slice(0, 200), groundTruth: await ground("job-1") });

  // Cancellation: a long job cancelled through the supervisor; then container-level cleanup.
  const c = await supervisor.start({ task: "isolated worker job-2 (60 s), to be cancelled", profile: profileFor("job-2", 60000), sandbox });
  for (let i = 0; i < 40 && (await ground("job-2")).container === "absent"; i++) await sleep(250);
  await sleep(500);
  const cancelled = await supervisor.cancel(c.id, "M0-C cancellation test");
  await sleep(1500);
  const afterCancel = await ground("job-2");
  log("5 supervisor.cancel(job-2)", { session: sessionView(cancelled), groundTruthAfterCancel: afterCancel, dockerClients: ourDockerClients() });
  const stop = afterCancel.container !== "absent" && afterCancel.container.status === "running"
    ? await docker(["stop", "--time", "2", containerName("job-2")]) : { code: "n/a" };
  log("6 container-level stop of job-2", { stopCode: stop.code, groundTruth: await ground("job-2") });

  log("7 final sessions", { sessions: (await store.list()).map(sessionView) });
  process.exit(0);
}

// ================= role: drive (orchestrates one clean scenario run) =================
if (role === "drive") {
  reset(dir);
  for (const d of [inDir, outDir, hostWork, tmp]) mkdirSync(d, { recursive: true });
  writeFileSync(join(inDir, "worker.mjs"), `import fs from "node:fs";
const [job, ms] = process.argv.slice(2);
fs.appendFileSync("/ws/out/started.jsonl", JSON.stringify({ job, at: Date.now() }) + "\\n");
await new Promise((r) => setTimeout(r, Number(ms)));
fs.appendFileSync("/ws/out/effects.jsonl", JSON.stringify({ job, key: "effect:" + job }) + "\\n"); // NON-idempotent effect
fs.writeFileSync("/ws/out/.done-" + job + ".tmp", JSON.stringify({ job }));
fs.renameSync("/ws/out/.done-" + job + ".tmp", "/ws/out/done-" + job + ".json");
console.log("worker " + job + " done");
`);
  log("0 precondition: scenario-scoped cleanup", await cleanupOurs(SCEN_LABEL));

  const sup = spawn(process.execPath, [join(ROOT, "c3-supervisor.mjs"), scenario, "supervise"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  sup.stdout.on("data", (d) => process.stdout.write(`[supervise] ${d}`));
  sup.stderr.on("data", (d) => appendJsonl(join(dir, "supervise-stderr.jsonl"), { text: String(d).slice(0, 500) }));
  let running = false;
  for (let i = 0; i < 80 && !running; i++) {
    await sleep(250);
    const g = await ground("job-1");
    running = existsSync(join(dir, "supervise-started.json")) && g.container !== "absent" && g.container.status === "running" && g.workerStarts > 0;
  }
  const clientsBefore = ourDockerClients();
  log("A supervisor running; container running", { supervisorPid: sup.pid, running, dockerClients: clientsBefore, groundTruth: await ground("job-1") });

  if (!running) { log("ABORT: worker never reached running", {}); await cleanupOurs(SCEN_LABEL); process.exit(1); }
  if (scenario === "kill-supervisor") sup.kill("SIGKILL"); // TerminateProcess: supervisor only
  else execFileSync("taskkill.exe", ["/PID", String(sup.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  if (sup.exitCode === null && sup.signalCode === null) await new Promise((r) => sup.once("exit", r));
  await sleep(300);
  log("B supervisor forcibly terminated", { method: scenario === "kill-supervisor" ? "TerminateProcess(supervisor)" : "taskkill /T /F (tree)",
    supervisorAlive: isAlive(sup.pid), dockerClients: ourDockerClients(), groundTruth: await ground("job-1") });

  const rec = spawn(process.execPath, [join(ROOT, "c3-supervisor.mjs"), scenario, "recover"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  rec.stdout.on("data", (d) => process.stdout.write(`[recover] ${d}`));
  rec.stderr.on("data", () => {});
  const code = await new Promise((r) => rec.once("exit", r));

  const cleanup = await cleanupOurs(SCEN_LABEL);
  await sleep(500);
  log("Z final", { recoverExit: code, cleanup, ourContainersLeft: (await ourContainers(SCEN_LABEL)).length, dockerClientsLeft: ourDockerClients(),
    sandboxTempLeftovers: readdirSync(tmp).filter((n) => n.startsWith("omega-tmp-")),
    effects: readJsonl(join(outDir, "effects.jsonl")), workerStarts: readJsonl(join(outDir, "started.jsonl")).map((e) => e.job), out: readdirSync(outDir) });
  archive(join(dir, "results.jsonl"), `c3-${scenario}-${Date.now()}.jsonl`);
}
