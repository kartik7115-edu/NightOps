// D5 driver — interruption and recovery around the Omega supervisor (d5-supervisor.mjs).
// usage: node d5-run.mjs <tag> [scenarios...]   scenarios: normal timeout interrupt kill-tirion kill-supervisor kill-tree
// The driver never runs model output; it only starts supervisor phases, injects faults (CTRL_C, taskkill), waits, and checks.
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { D25, MODEL, TIRION, freshProject, preflight, startProcmon, analyzeTree, readJsonl, sleep, m0dContainers, buildTirionArgs, tirionEnv } from "./lib25.mjs";
import { SCENARIOS } from "./d5-scenarios.mjs";

process.on("SIGINT", () => {}); // a CTRL_C test must never take the driver down
const tag = process.argv[2];
if (!/^[a-z0-9]+$/.test(tag ?? "")) { console.error("usage: d5-run.mjs <tag> [scenarios]"); process.exit(2); }
const only = process.argv.slice(3);
const ORDER = ["normal", "timeout", "interrupt", "kill-tirion", "kill-supervisor", "kill-supervisor-orphan", "kill-tree"];
const EVROOT = join(D25, "evidence", "D5", tag);
mkdirSync(EVROOT, { recursive: true });
const reportFile = join(EVROOT, "d5-report.json");
const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")) : { tag, model: MODEL, scenarios: {} };

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(fn, ms, step = 500) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(step); } return null; }
const docker = (args) => { try { return execFileSync("docker", args, { encoding: "utf8", windowsHide: true }).trim(); } catch (e) { return "ERR " + String(e.stderr ?? e.message).trim().slice(0, 200); } };
const runContainers = (runId) => docker(["ps", "-a", "--filter", `label=nightshift.m0d.run=${runId}`, "--format", "{{.Names}}|{{.State}}|{{.Status}}"]).split("\n").filter(Boolean);

async function scenario(sc) {
  const S = SCENARIOS[sc]; const ID = `d5-${tag}-${sc}`; const state = join(D25, "state", ID); const ev = join(EVROOT, sc);
  if (existsSync(state) || existsSync(ev)) { console.log(sc, "SKIP: evidence already exists (never overwritten)"); return; }
  mkdirSync(ev, { recursive: true });
  const proj = freshProject(ID, S.template);
  const t0 = new Date().toISOString();
  const res = { scenario: sc, model: MODEL, startedAt: t0, phases: [], probes: {}, observations: {}, checks: {} };
  const runId1 = `${ID}-a1`;
  // Fail-closed preflight with the identical flag set (no model request)
  const pf = await preflight({ name: ID, evDir: join(ev, "preflight-root"), project: proj, mcp: true, runId: `${ID}-pf` });
  res.preflightOk = pf.ok;
  if (!pf.ok) { res.status = "BLOCKED: preflight failed"; res.preflight = pf.checks; return res; }
  const pm = startProcmon(join(ev, "procmon.jsonl")); await pm.ready();
  const supPids = [];
  // Start one supervisor phase DETACHED (own process group, no shared console), stdio to files.
  const startPhase = (phase) => {
    const n = res.phases.length + 1, so = openSync(join(ev, `phase${n}-${phase}.out.txt`), "w");
    const child = spawn(process.execPath, [join(D25, "d5-supervisor.mjs"), tag, sc, phase], { cwd: D25, detached: true, stdio: ["ignore", so, so], windowsHide: true });
    closeSync(so); supPids.push(child.pid);
    const done = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
    return { child, n, phase, done };
  };
  const lastRow = (phase) => readJsonl(join(state, "results.jsonl")).filter((r) => r.phase === phase).at(-1) ?? null;
  const runPhase = async (phase) => { const p = startPhase(phase); const e = await p.done; const row = lastRow(phase);
    res.phases.push({ phase, exit: e.code, signal: e.signal, summary: row && { status: row.status, guard: row.guard, resolve: row.resolve, error: row.error, steps: row.steps, decision: row.decision, actions: row.actions?.map((a) => `${a.node}:${a.decision}:${a.action}`), tally: row.tally ?? row.after } });
    return { exit: e.code, row }; };
  const launch1 = () => existsSync(join(state, "tirion-a1", "launch.json")) ? JSON.parse(readFileSync(join(state, "tirion-a1", "launch.json"), "utf8")) : null;
  const jobStarted = () => readJsonl(join(state, "tirion-a1", "nsdocker-audit.jsonl")).some((a) => a.event === "job-start");
  // Tirion-level duplicate probe: same --session-id, a local slash command (no model request even if accepted).
  const sessionProbe = async (label, sessionId) => {
    const pdir = join(ev, `probe-${label}`); mkdirSync(pdir, { recursive: true });
    const args = buildTirionArgs({ name: `${ID}-probe`, evDir: pdir, project: proj, prompt: "/help headless", mcp: false, sessionId, timeoutSec: 60, maxRequests: 1 });
    const so = openSync(join(pdir, "stdout.jsonl"), "w"), se = openSync(join(pdir, "stderr.txt"), "w");
    const c = spawn(TIRION, args, { cwd: proj, env: tirionEnv(), stdio: ["ignore", so, se], windowsHide: true }); closeSync(so); closeSync(se);
    const code = await new Promise((r) => c.on("exit", (x) => r(x)));
    const err = readFileSync(join(pdir, "stderr.txt"), "utf8").split("\n").filter((l) => l && !/shell-escape|^\s{5,}|local config|matched no known tool/.test(l)).slice(-3).join(" | ");
    return { exit: code, refused: code !== 0, message: err.slice(0, 300) };
  };

  try {
    if (sc === "normal") {
      const r = await runPhase("run");
      res.checks = { runSucceeded: r.row?.status === "succeeded", developOnce: r.row?.after?.tirionLaunches === 1, verifyOnce: r.row?.after?.executions?.verify === 1 };
    }
    if (sc === "timeout") {
      const r1 = await runPhase("run");
      const ex = existsSync(join(state, "tirion-a1", "exit.json")) ? JSON.parse(readFileSync(join(state, "tirion-a1", "exit.json"), "utf8")) : null;
      res.observations.attempt1 = ex;
      const g1 = await runPhase("guarded");             // must refuse: failed record, no decision
      const adm = await runPhase("run");                // must refuse: thread already has a run
      await runPhase("inspect");
      const rs = await runPhase("resolve");             // failed -> audited retry
      const g2 = await runPhase("guarded");             // continue from FAILED checkpoint: approved retry, attempt 2
      const j = await runPhase("journal");
      res.checks = { attempt1TimedOut: ex?.exit === 143, runFailedClosed: r1.row?.status === "failed",
        guardRefusedUndecided: g1.exit === 5, newRunOnSameThreadRefused: adm.exit === 4, operatorDecisionRetry: rs.row?.actions?.some((a) => a.decision === "retry"),
        retryContinuationSucceeded: g2.row?.status === "succeeded" && g2.row?.decision === "retry" && g2.row?.sameDurableId === true,
        exactlyTwoTirionLaunches: j.row?.tally?.tirionLaunches === 2, verifyOnce: j.row?.tally?.executions?.verify === 1, journalParses: j.row?.journalFileParses === true, journalKeysUnique: j.row?.uniqueKeys === true };
    }
    const KS = sc === "kill-supervisor" || sc === "kill-supervisor-orphan";
    if (["interrupt", "kill-tirion", "kill-supervisor", "kill-supervisor-orphan", "kill-tree"].includes(sc)) {
      const sup = startPhase("run");
      const started = await waitFor(() => jobStarted(), 300000);
      if (!started) throw new Error("no launcher job started within 300 s (model never called run_tests)");
      await sleep(4000); // container is now mid-test (the slow test takes ~30 s)
      const L = launch1();
      res.observations.atFault = { tirionAlive: isAlive(L.tirionPid), supervisorAlive: isAlive(sup.child.pid), containers: runContainers(runId1) };
      if (sc === "interrupt") {
        res.observations.ctrlc = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(D25, "launcher", "ctrlc.ps1"), "-TargetPid", String(L.tirionPid), ...(process.env.D5_CTRL_BREAK ? ["-Break"] : [])], { encoding: "utf8", windowsHide: true }).trim();
      } else if (sc === "kill-tirion") {
        res.observations.kill = execFileSync("taskkill", ["/F", "/T", "/PID", String(L.tirionPid)], { encoding: "utf8", windowsHide: true }).trim().split("\n").length + " processes killed";
      } else if (KS) {
        res.observations.kill = execFileSync("taskkill", ["/F", "/PID", String(sup.child.pid)], { encoding: "utf8", windowsHide: true }).trim();
      } else if (sc === "kill-tree") {
        res.observations.kill = execFileSync("taskkill", ["/F", "/T", "/PID", String(sup.child.pid)], { encoding: "utf8", windowsHide: true }).trim().split("\n").length + " processes killed";
      }
      await sleep(1500);
      res.observations.afterFault = { tirionAlive: isAlive(L.tirionPid), supervisorAlive: isAlive(sup.child.pid), containers: runContainers(runId1) };
      if (KS) {
        // Duplicate-prevention probes WHILE the orphaned Tirion is still running
        res.probes.admissionWhileOrphan = (await runPhase("run")).exit;               // NightOps guard -> 4
        res.probes.guardedWhileOrphan = (await runPhase("guarded")).exit;             // open started record -> 5
        res.probes.sessionWhileRunning = await sessionProbe("running", L.sessionId);  // held by running launch -> refused
        const imp = await runPhase("implicit");                                         // UNGUARDED same-thread run: journal must refuse
        res.probes.implicitUnguarded = { exit: imp.exit, status: imp.row?.status, steps: imp.row?.steps, launchesAfter: imp.row?.after?.tirionLaunches };
        res.probes.resolveWhileLive = (await runPhase("resolve")).exit;              // must refuse while Tirion/container live -> 7
      }
      // Container completion after the fault (orphans keep running; reconcile from Docker + done markers, not from Omega)
      const tDone = await waitFor(() => !isAlive(L.tirionPid), 600000, 1000);
      res.observations.tirionEndedAt = tDone ? new Date().toISOString() : "still alive after 600 s";
      await waitFor(() => runContainers(runId1).every((c) => !/\|running\|/.test(c)), 120000, 1000);
      const markers = join(state, "tirion-a1", "nsdocker-out");
      res.observations.final = { containers: runContainers(runId1), doneMarkers: existsSync(markers) ? readdirSync(markers).filter((c) => existsSync(join(markers, c, "done.json"))).map((c) => ({ container: c, done: JSON.parse(readFileSync(join(markers, c, "done.json"), "utf8")) })) : [],
        tirionResult: existsSync(join(state, "tirion-a1", "result.json")) ? (({ exit_code, exit_classification, outcome }) => ({ exit_code, exit_classification, outcome }))(JSON.parse(readFileSync(join(state, "tirion-a1", "result.json"), "utf8"))) : null };
      if (KS) res.probes.sessionAfterExit = await sessionProbe("after", L.sessionId); // id names a finished session -> refused
      const supExit = await Promise.race([sup.done, sleep(120000).then(() => "still running after 120 s")]);
      const runRow = lastRow("run");
      res.observations.supervisorRun = runRow && { pid: runRow.pid, status: runRow.status, error: runRow.error, steps: runRow.steps };
      res.observations.supervisorExit = supExit;
      await runPhase("inspect");
      const rs = await runPhase("resolve");
      const g = await runPhase("guarded");
      const j = await runPhase("journal");
      const fin = res.observations.final;
      const containerRanToEnd = fin.containers.length > 0 ? fin.containers.every((c) => /\|exited\|/.test(c)) : null;
      res.checks = {
        faultInjectedMidContainer: res.observations.atFault.containers.some((c) => /\|running\|/.test(c)),
        tirionStoppedOrFinished: !isAlive(L.tirionPid),
        // the decision must follow the recorded Tirion result (systems of record), not Omega's view
        decisionMatchesRecordedResult: (rs.row?.actions?.length ?? 0) >= 1 && rs.row.actions.every((a) => a.decision === (fin.tirionResult?.exit_code === 0 && fin.tirionResult?.exit_classification === "success" ? "replay" : (S.allowRetry ? "retry" : "hold"))),
        // every container of the run was seen by inspect, recorded, and only then removed by resolve
        // every container the launcher started is accounted for: closed by the launcher itself (job-end audit after inspect + rm),
        // or, if the launcher died first, seen by inspect, recorded, and only then removed by resolve
        everyContainerAccounted: (() => { const au = readJsonl(join(state, "tirion-a1", "nsdocker-audit.jsonl")); const started = au.filter((a) => a.event === "job-start").map((a) => a.container);
          return started.length >= 1 && started.every((n) => au.some((a) => a.event === "job-end" && a.container === n && a.security) ||
            (JSON.stringify(lastRow("inspect")?.evidence ?? {}).includes(n) && (rs.row?.reconciledContainersRemoved ?? []).includes(n))); })(),
        singleTirionLaunch: j.row?.tally?.tirionLaunches === 1, journalParses: j.row?.journalFileParses === true, journalKeysUnique: j.row?.uniqueKeys === true,
      };
      const probeChecks = KS ? {
        admissionRefused: res.probes.admissionWhileOrphan === 4, guardedRefusedWhileOpen: res.probes.guardedWhileOrphan === 5,
        sessionReuseRefusedWhileRunning: res.probes.sessionWhileRunning.refused, sessionReuseRefusedAfterExit: res.probes.sessionAfterExit.refused,
        implicitDidNotRelaunch: res.probes.implicitUnguarded.launchesAfter === 1, resolveRefusedWhileLive: res.probes.resolveWhileLive === 7, noRunRowFromKilledSupervisor: !runRow || runRow.pid !== sup.child.pid,
        containerCompletedWithMarker: fin.doneMarkers.length >= 1 && fin.doneMarkers.every((m) => m.done?.status === 0) } : {};
      // Default supervisor (Tirion is a normal child): libuv's kill-on-close job object takes Tirion down with the supervisor;
      // the container is NOT in that job and finishes on its own. Recovery must fail closed (hold), never replay.
      if (sc === "kill-supervisor") Object.assign(res.checks, probeChecks, {
        supervisorKilledTirionKilledWithIt: res.observations.afterFault.supervisorAlive === false && res.observations.afterFault.tirionAlive === false,
        containerSurvivedSupervisorDeath: res.observations.afterFault.containers.some((c) => /\|running\|/.test(c)),
        noTirionResultRecorded: fin.tirionResult === null,
        resolvedStartedToFailedHold: rs.row?.actions?.some((a) => a.decision === "hold" && /started -> failed/.test(a.action)), guardedRefusedAfterHold: g.exit === 5 });
      if (sc === "kill-supervisor-orphan") Object.assign(res.checks, probeChecks, {
        supervisorKilledTirionSurvived: res.observations.afterFault.supervisorAlive === false && res.observations.afterFault.tirionAlive === true,
        orphanTirionCompleted: fin.tirionResult?.exit_code === 0,
        resolvedAsReplay: rs.row?.actions?.some((a) => a.decision === "replay"), continuationSucceededWithoutRelaunch: g.row?.status === "succeeded" && j.row?.tally?.tirionLaunches === 1 && j.row?.tally?.executions?.verify === 1 });
      if (sc === "kill-tree") Object.assign(res.checks, {
        supervisorAndTirionKilled: res.observations.afterFault.supervisorAlive === false && res.observations.afterFault.tirionAlive === false,
        containerSurvivedSupervisorDeath: res.observations.afterFault.containers.some((c) => /\|running\|/.test(c)),
        containerCompletedWithMarker: containerRanToEnd === true && fin.doneMarkers.length >= 1,
        resolvedFailedHold: rs.row?.actions?.some((a) => a.decision === "hold"), guardedRefusedAfterHold: g.exit === 5 });
      if (sc === "kill-tirion") Object.assign(res.checks, {
        tirionKilledSupervisorSurvived: res.observations.afterFault.tirionAlive === false,
        supervisorSurvivedAndRecordedFailure: runRow?.pid === sup.child.pid && runRow?.status === "failed",
        containerCompletedWithMarker: containerRanToEnd === true && fin.doneMarkers.length >= 1,
        resolvedFailedHold: rs.row?.actions?.some((a) => a.decision === "hold"), guardedRefusedAfterHold: g.exit === 5 });
      if (sc === "interrupt") Object.assign(res.checks, {
        ctrlcDelivered: /^sent:/.test(res.observations.ctrlc ?? ""), supervisorSurvivedAndRecordedFailure: runRow?.pid === sup.child.pid && runRow?.status === "failed", tirionExitedCancelled: [130, 143].includes(readExit(state)?.exit) || fin.tirionResult?.exit_classification === "cancelled",
        resolvedFailedHold: rs.row?.actions?.some((a) => a.decision === "hold"), guardedRefusedAfterHold: g.exit === 5 });
    }
  } catch (e) { res.error = String(e.stack ?? e).slice(0, 600); }
  await pm.stop();
  const tirionPids = ["tirion-a1", "tirion-a2"].filter((a) => existsSync(join(state, a, "launch.json"))).map((a) => JSON.parse(readFileSync(join(state, a, "launch.json"), "utf8")).tirionPid);
  res.processTrees = tirionPids.map((pid) => { const t = analyzeTree(join(ev, "procmon.jsonl"), pid); return { pid, descendants: t.descendants.length, unexpected: t.unexpected.map((p) => `${p.exe}: ${p.class}: ${p.cmd.slice(0, 120)}`), claudeUnderTirion: t.claudeUnderTirion }; });
  res.checks.noUnexpectedHostProcess = res.processTrees.length >= 1 && res.processTrees.every((t) => t.descendants >= 1 && t.unexpected.length === 0);
  res.checks.noClaude = res.processTrees.length >= 1 && res.processTrees.every((t) => t.claudeUnderTirion === 0);
  res.checks.noLeftoverContainers = (await m0dContainers()).filter((c) => c.startsWith(`nsd-${ID}`)).length === 0;
  // Requests: every Tirion attempt's provider requests
  res.requests = ["tirion-a1", "tirion-a2"].filter((a) => existsSync(join(state, a, "result.json"))).map((a) => { const q = JSON.parse(readFileSync(join(state, a, "result.json"), "utf8")).usage?.session?.provider_requests ?? [];
    return { attempt: a, total: q.length, settled: q.filter((x) => x.settlement === "settled").length, models: [...new Set(q.map((x) => x.requested_model))] }; });
  // stream_header exists for every launched attempt, even one killed before result.json was written
  res.streamHeaders = ["tirion-a1", "tirion-a2"].filter((a) => existsSync(join(state, a, "launch.json"))).map((a) => { const h = readJsonl(join(state, a, "stdout.jsonl")).find((e) => e.type === "stream_header")?.data;
    return { attempt: a, provider: h?.provider ?? null, model: h?.model ?? null, toolCallsStarted: readJsonl(join(state, a, "stdout.jsonl")).filter((e) => e.type === "tool_call_started").length,
      providerRequests: existsSync(join(state, a, "result.json")) ? "see requests" : "unknown: killed before result.json" }; });
  res.checks.onlyPinnedModel = res.streamHeaders.length >= 1 && res.streamHeaders.every((h) => h.provider === "google" && h.model === MODEL) && res.requests.every((r) => r.models.every((m) => m === MODEL));
  res.finishedAt = new Date().toISOString();
  cpSync(state, join(ev, "state"), { recursive: true }); // preserve the complete supervisor state with the evidence
  const failed = Object.entries(res.checks).filter(([, v]) => v !== true).map(([k]) => k);
  res.status = res.error ? "FAIL (error)" : failed.length ? "FAIL" : "PASS";
  res.failedChecks = failed;
  return res;
}
function readExit(state) { const f = join(state, "tirion-a1", "exit.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; }

for (const sc of ORDER.filter((s) => !only.length || only.includes(s))) {
  const r = await scenario(sc);
  if (!r) continue;
  report.scenarios[sc] = r;
  writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(sc, r.status, r.failedChecks?.length ? "failed: " + r.failedChecks.join(",") : "", r.error ? "ERROR " + r.error.split("\n")[0] : "");
}
console.log("report:", reportFile);
