// D5 — Omega supervisor for the Developer (Tirion) step. One process per phase so it can be killed like a real host.
// usage: node d5-supervisor.mjs <tag> <scenario> <phase>
//   phases: run | implicit | guarded | inspect | resolve | journal
//   run      = NightOps admission: refuses if the thread already has a durable run (never restart a failed workflow on the same thread)
//   implicit = what a naive host would do: same-thread runWorkflow with NO NightOps guard (used only where the journal must refuse it)
//   guarded  = operator-procedure continuation (refuses while journal records are open/undecided; never "latest"; never prune())
//   inspect  = reconciliation evidence (Tirion launch/exit/result files, live pid, nsdocker audit, containers by label, done markers)
//   resolve  = audited journal transition decided ONLY from that evidence
//   journal  = journal + checkpoint integrity report
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { D25, WS, TIRION, buildTirionArgs, tirionEnv, verifyProject, readJsonl, appendJsonl, hashTree, diffTrees } from "./lib25.mjs";
import { SCENARIOS } from "./d5-scenarios.mjs";

const [tag, scenario, phase] = process.argv.slice(2);
const S = SCENARIOS[scenario];
if (!S || !/^[a-z0-9]+$/.test(tag ?? "")) { console.error("usage: d5-supervisor.mjs <tag> <scenario> <phase>"); process.exit(2); }
const ID = `d5-${tag}-${scenario}`;
const dir = join(D25, "state", ID);
const project = join(WS, "runs", ID, S.template);
const tmp = join(dir, "tmp");
mkdirSync(tmp, { recursive: true });
// Process-local only: journal location, telemetry off, temp inside the test tree (a force-killed host cannot clean %TEMP%).
process.env.OMEGA_TOOL_JOURNAL_DIR = join(dir, "tool-journal");
process.env.OMEGA_TELEMETRY = "0"; process.env.DO_NOT_TRACK = "1";
process.env.TEMP = tmp; process.env.TMP = tmp;
const JOURNAL_FILE = join(dir, "tool-journal", "tool-journal-runtime.json");

const omega = await import("@future-agi/omega-core");
omega.requireToolJournal(); // MANDATORY, fail-closed (M0-C)

const out = (obj) => { const row = { scenario, phase, pid: process.pid, at: new Date().toISOString(), ...obj }; appendJsonl(join(dir, "results.jsonl"), row); console.log(JSON.stringify(row)); };
const errText = (e) => `${e?.name}: ${e?.message}`.slice(0, 500);
const audit = () => readJsonl(join(dir, "operator-audit.jsonl"));
const attemptNo = () => 1 + audit().filter((a) => a.node === "develop" && a.decision === "retry").length;
const tdirOf = (n) => join(dir, `tirion-a${n}`);
const runIdOf = (n) => `${ID}-a${n}`;
const sessionOf = (n) => `${ID}-a${n}`;

// ---- step tools (both NON-idempotent: the journal must never re-execute them on its own) ----
const develop = omega.tool({
  name: "d5_develop", description: "Developer step: one headless Tirion run (Gemini) whose only command tool is the hardened Docker launcher",
  annotations: { idempotent: false },
  execute: async () => {
    const n = attemptNo(), tdir = tdirOf(n);
    appendJsonl(join(dir, "executions.jsonl"), { step: "develop", attempt: n, pid: process.pid, at: new Date().toISOString() });
    // Host-level duplicate guard: an attempt that was ever launched is never launched again (operator must reconcile first).
    if (existsSync(join(tdir, "launch.json"))) throw new Error(`attempt ${n} was already launched (${tdir}); refusing duplicate launch`);
    const timeoutSec = n === 1 && S.firstTimeoutSec ? S.firstTimeoutSec : S.timeoutSec;
    const args = buildTirionArgs({ name: runIdOf(n), evDir: tdir, project, prompt: S.prompt(ID), mcp: true, runId: runIdOf(n),
      sessionId: sessionOf(n), timeoutSec, maxRequests: S.maxRequests });
    const so = openSync(join(tdir, "stdout.jsonl"), "w"), se = openSync(join(tdir, "stderr.txt"), "w");
    // stdout/stderr go to FILES (not pipes) so an orphaned Tirion can finish and record its result if this host dies.
    const child = spawn(TIRION, args, { cwd: project, env: tirionEnv(), stdio: ["ignore", so, se], windowsHide: true, detached: !!S.detachTirion });
    closeSync(so); closeSync(se);
    writeFileSync(join(tdir, "launch.json"), JSON.stringify({ attempt: n, tirionPid: child.pid, supervisorPid: process.pid, sessionId: sessionOf(n), runId: runIdOf(n), timeoutSec, at: new Date().toISOString() }, null, 2));
    const code = await new Promise((r) => child.on("exit", (c, s) => r(c ?? s)));
    const res = existsSync(join(tdir, "result.json")) ? JSON.parse(readFileSync(join(tdir, "result.json"), "utf8")) : null;
    const summary = { attempt: n, exit: code, classification: res?.exit_classification ?? null, outcome: res?.outcome ?? null, sessionId: sessionOf(n) };
    writeFileSync(join(tdir, "exit.json"), JSON.stringify({ ...summary, at: new Date().toISOString() }, null, 2));
    appendJsonl(join(dir, "effects.jsonl"), { key: "effect:develop", ...summary });
    if (code !== 0) throw new Error(`tirion attempt ${n} exited ${code} (${summary.classification})`);
    return summary;
  },
});
const verify = omega.tool({
  name: "d5_verify", description: "Test Engineer step: run the project's tests in the hardened container (no model)",
  annotations: { idempotent: false },
  execute: async () => {
    const n = 1 + readJsonl(join(dir, "executions.jsonl")).filter((e) => e.step === "verify").length;
    appendJsonl(join(dir, "executions.jsonl"), { step: "verify", attempt: n, pid: process.pid, at: new Date().toISOString() });
    const v = await verifyProject(project, `${ID}-verify${n}`, join(dir, `verify-${n}`));
    appendJsonl(join(dir, "effects.jsonl"), { key: "effect:verify", attempt: n, ...v });
    if (!v.passedAll) throw new Error(`tests failed: ${v.fail}/${v.tests}`);
    return v;
  },
});

const workflow = omega.defineWorkflow({ name: "m0d-d5-crew", version: "1",
  steps: [omega.toolStep("develop", develop, { arguments: {} }), omega.toolStep("verify", verify, { arguments: {} })] });
const store = new omega.FileWorkflowRunStore(join(dir, "workflow-runs.json"));
const checkpointer = omega.createWorkflowCheckpointer({ store, durability: "sync" });
const app = omega.createOmega({ providers: [omega.echoModel()] });
const journalSource = omega.toolJournalSource(app);
if (journalSource === "none") { out({ startup: "FAILED CLOSED: no tool journal" }); process.exit(3); } // host boot check (M0-C)

const INPUT = { job: ID }, THREAD = ID;
const events = [];
const onEvent = (e) => { if (e.kind?.startsWith("workflow.step") || e.kind?.startsWith("tool.")) events.push(`${e.kind}:${e.nodeId ?? e.toolName ?? ""}`); };
const records = async () => (await store.list()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const latestRecord = async () => (await records()).at(-1);
const cpView = (c) => c && ({ id: c.id, phase: c.phase, superstep: c.superstep, nextNodeIds: c.nextNodeIds });
const js = () => new omega.FileOmegaDurableTaskJournalStore(JOURNAL_FILE);
const journalView = async () => existsSync(JOURNAL_FILE)
  ? (await js().list()).map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep, attempt: r.input?.attempt, lineage: r.input?.lineage?.slice(-8), key: r.idempotencyKey?.slice(-16) })) : [];
const RECORD_INPUT_FIELDS = ["taskId", "epochId", "stepId", "idempotencyKey", "stepKind", "input", "metadata", "rollbackRefs", "recordId", "createdAt"];
const recordInput = (r, patch) => ({ ...Object.fromEntries(RECORD_INPUT_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])), ...patch, updatedAt: new Date().toISOString() });
const tally = () => {
  const c = (f) => readJsonl(join(dir, f)).reduce((m, e) => ((m[e.step ?? e.key] = (m[e.step ?? e.key] ?? 0) + 1), m), {});
  return { executions: c("executions.jsonl"), effects: c("effects.jsonl"),
    tirionLaunches: readdirSync(dir).filter((d) => /^tirion-a\d+$/.test(d) && existsSync(join(dir, d, "launch.json"))).length };
};
const stepSummary = (res) => (res?.steps ?? []).filter((s) => s.kind === "tool").map((s) => ({ id: s.nodeId, status: s.status,
  ...(s.error ? { error: String(s.error).slice(0, 240) } : {}), ...(s.toolResult?.metadata?.replayed ? { replayed: true } : {}) }));
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function runSameThread() {
  const before = tally(); let res, error;
  try { res = await app.runWorkflow(workflow, INPUT, { threadId: THREAD, checkpointer, onEvent }); } catch (e) { error = errText(e); }
  const rec = res ? await latestRecord() : undefined;
  return { status: res?.status, error, durableRecordId: rec?.id, steps: stepSummary(res), before, after: tally(), events, journal: await journalView() };
}
async function explicitContinue(checkpointId) {
  const rec = await latestRecord();
  const checkpoint = omega.workflowRunCheckpoint(rec, checkpointId);
  const previousCheckpoints = omega.workflowRunCheckpointsThrough(rec, checkpoint);
  const before = tally();
  const res = await app.resumeWorkflow(workflow, INPUT, { checkpoint, previousCheckpoints, runId: rec.id, onEvent });
  const saved = await store.save(omega.continueWorkflowRunRecord({ record: rec, workflow: workflow.workflow, input: { input: INPUT }, run: res, checkpointId: checkpoint.id, source: `m0d-d5-${phase}` }));
  return { resumedFrom: cpView(checkpoint), recordStatusBefore: rec.status, status: res.status, durableRecordId: saved.id, sameDurableId: saved.id === rec.id,
    durableStatus: saved.status, lineage: omega.workflowRunLineageRunIds(saved), steps: stepSummary(res), before, after: tally() };
}

/** Reconciliation evidence for every Tirion attempt — from the systems of record, never from Omega's view alone. */
async function evidence() {
  const { execFileSync } = await import("node:child_process");
  const attempts = readdirSync(dir).filter((d) => /^tirion-a\d+$/.test(d)).sort().map((d) => {
    const p = join(dir, d); const j = (f) => existsSync(join(p, f)) ? JSON.parse(readFileSync(join(p, f), "utf8")) : null;
    const launch = j("launch.json"), exit = j("exit.json"), result = j("result.json");
    const auditRows = readJsonl(join(p, "nsdocker-audit.jsonl"));
    const outRoot = join(p, "nsdocker-out");
    const markers = existsSync(outRoot) ? readdirSync(outRoot).filter((c) => c.startsWith("nsd-")).map((c) => ({ container: c, done: existsSync(join(outRoot, c, "done.json")) ? JSON.parse(readFileSync(join(outRoot, c, "done.json"), "utf8")) : null })) : [];
    let containers = [];
    try { containers = execFileSync("docker", ["ps", "-a", "--filter", `label=nightshift.m0d.run=${launch?.runId ?? "-"}`, "--format", "{{.Names}}|{{.State}}|{{.Status}}"], { encoding: "utf8", windowsHide: true }).split("\n").filter(Boolean); } catch (e) { containers = ["docker query failed: " + e.message]; }
    return { attempt: d, sessionId: launch?.sessionId, tirionPid: launch?.tirionPid, tirionAlive: launch ? isAlive(launch.tirionPid) : false,
      supervisorPid: launch?.supervisorPid, exitRecordedBySupervisor: exit, result: result && { exit_code: result.exit_code, exit_classification: result.exit_classification, outcome: result.outcome, session_id: result.session_id },
      launcher: { jobStarts: auditRows.filter((a) => a.event === "job-start").map((a) => a.container), jobEnds: auditRows.filter((a) => a.event === "job-end").map((a) => ({ c: a.container, exit: a.exitCode })) },
      containers, doneMarkers: markers };
  });
  return { attempts, projectDiffVsTemplate: diffTrees(hashTree(join(D25, "template", S.template)), hashTree(project)) };
}

try {
  if (phase === "run") {
    const existing = await records(); // this store holds exactly one thread (per-scenario state dir)
    if (existing.length) { out({ guard: "REFUSED: this thread already has a durable run; NightOps never restarts a workflow on the same thread", records: existing.map((r) => ({ id: r.id, status: r.status })), tally: tally() }); process.exit(4); }
    out({ journalSource, ...(await runSameThread()) });
  } else if (phase === "implicit") {
    out({ journalSource, note: "UNGUARDED same-thread runWorkflow (naive host)", ...(await runSameThread()) });
  } else if (phase === "guarded") {
    // Only an audited "retry" or "replay" decision resolves a record; "hold" keeps the continuation refused (fail closed).
    const decided = (r) => audit().some((a) => a.node === r.input?.nodeId && a.superstep === r.input?.superstep && (a.decision === "retry" || a.decision === "replay"));
    const open = existsSync(JOURNAL_FILE) ? (await js().list()).filter((r) => r.status === "started" || (r.status === "failed" && !decided(r))) : [];
    if (open.length) { out({ guard: "REFUSED: journal has open/undecided records; operator reconciliation required first", open: open.map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep })), tally: tally() }); process.exit(5); }
    const rec = await latestRecord();
    const pending = audit().filter((a) => !a.consumed);
    const retry = pending.some((a) => a.decision === "retry");
    const cp = retry ? rec.run.checkpoints.filter((c) => c.phase === "failed").at(-1) : rec.run.checkpoints.filter((c) => c.phase === "after_superstep").at(-1);
    if (!cp) { out({ guard: "REFUSED: no suitable checkpoint", checkpoints: rec.run.checkpoints.map(cpView) }); process.exit(6); }
    const r = await explicitContinue(cp.id);
    for (const a of pending) appendJsonl(join(dir, "operator-audit.jsonl"), { ...a, consumed: true, consumedAt: new Date().toISOString(), consumedBy: "guarded-continuation" });
    out({ guard: "passed", decision: retry ? "retry" : "replay", journalSource, ...r, journal: await journalView() });
  } else if (phase === "inspect") {
    const rec = await latestRecord();
    const open = existsSync(JOURNAL_FILE) ? (await js().list()).filter((r) => r.status === "started" || r.status === "failed") : [];
    out({ recordId: rec?.id, recordStatus: rec?.status, checkpoints: rec?.run?.checkpoints?.map(cpView),
      openJournalRecords: open.map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep })), evidence: await evidence(), tally: tally() });
  } else if (phase === "resolve") {
    const ev = await evidence();
    const live = ev.attempts.filter((a) => a.tirionAlive || a.containers.some((c) => /\|running\|/.test(c)));
    if (live.length) { out({ resolve: "REFUSED: a Tirion process or container from this run is still live; wait for it (never decide on a running effect)", live }); process.exit(7); }
    const store2 = js(); const actions = [];
    for (const r of (await store2.list()).filter((r) => r.status === "started" || r.status === "failed")) {
      const node = r.input?.nodeId;
      if (audit().some((a) => a.node === node && a.superstep === r.input?.superstep)) continue;
      const last = ev.attempts.at(-1);
      const completed = node === "develop" && last?.result?.exit_code === 0 && last?.result?.exit_classification === "success";
      if (r.status === "started" && completed) {
        await store2.save(recordInput(r, { status: "succeeded", result: { attempt: last.attempt, exit: 0, classification: "success", sessionId: last.sessionId, operatorResolved: true } }));
        actions.push({ node, superstep: r.input?.superstep, evidence: `Tirion ${last.attempt} result.json exit 0/success (orphan completed)`, decision: "replay", action: "started -> succeeded" });
      } else {
        if (r.status === "started") await store2.save(recordInput(r, { status: "failed", error: "operator: Tirion run did not complete (no successful result.json)" }));
        actions.push({ node, superstep: r.input?.superstep, evidence: last ? `Tirion ${last.attempt}: result=${JSON.stringify(last.result)} exit=${JSON.stringify(last.exitRecordedBySupervisor?.exit ?? null)}` : "no attempt",
          decision: S.allowRetry ? "retry" : "hold", action: `${r.status} -> failed (${S.allowRetry ? "audited retry approval" : "held for operator; no retry in this scenario"})` });
      }
    }
    for (const a of actions) appendJsonl(join(dir, "operator-audit.jsonl"), { at: new Date().toISOString(), operator: "m0d-d5-test", ...a });
    // Reconciled orphans: containers of this run that have EXITED are recorded above (evidence) and only then removed.
    const { execFileSync } = await import("node:child_process"); const removed = [];
    for (const a of ev.attempts) for (const c of a.containers) { const [name, state] = c.split("|"); if (state === "exited" || state === "created") { try { execFileSync("docker", ["rm", name], { windowsHide: true }); removed.push(name); } catch {} } }
    out({ actions, reconciledContainersRemoved: removed, journal: await journalView(), tally: tally() });
  } else if (phase === "journal") {
    const list = existsSync(JOURNAL_FILE) ? await js().list() : [];
    const keys = list.map((r) => r.idempotencyKey);
    const rec = await latestRecord();
    out({ journalSource, journalFileParses: (() => { try { const L = readFileSync(JOURNAL_FILE, "utf8").split("\n").filter((l) => l.trim()); L.forEach((l) => JSON.parse(l)); return L.length > 0; } catch { return false; } })(), // JSONL: every record line must parse
      records: list.length, uniqueKeys: new Set(keys).size === keys.length,
      byStatus: list.reduce((m, r) => ((m[`${r.input?.nodeId}:${r.status}`] = (m[`${r.input?.nodeId}:${r.status}`] ?? 0) + 1), m), {}),
      durableRecords: (await records()).length, recordStatus: rec?.status, lineage: rec ? omega.workflowRunLineageRunIds(rec) : [],
      checkpoints: rec?.run?.checkpoints?.map(cpView), audit: audit(), tally: tally(), journal: await journalView() });
  } else { console.error("unknown phase"); process.exit(2); }
} catch (e) { out({ error: errText(e), tally: tally(), journal: await journalView().catch(() => "n/a") }); process.exit(1); }
process.exit(0);
