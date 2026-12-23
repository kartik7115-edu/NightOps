// @ts-check
// NightOps workflow host: the Omega orchestration of one run, using the D5 guarded-recovery pattern unchanged in substance:
//   run       one durable thread per run (threadId = runId); refuses if the thread already has a durable record
//   inspect   read-only view: run/stages/attempts, checkpoints, open journal records, live processes and containers
//   resolve   operator reconciliation from systems of record (refuses while anything is live; never re-executes)
//   guarded   explicit continuation from a chosen checkpoint, only with an unconsumed human decision (never `latest`, never prune)
//   journal   tool-journal audit
// Mandatory tool journal (fail closed). All run-state writes go through the RunService. No model output reaches a shell.
//
// usage: node src/workflow/host.js <phase> --run <runId> [--mode fixture|live] [--db <file>] [--actor <name>]
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const { positionals, values: argv } = parseArgs({ allowPositionals: true, options: {
  run: { type: "string" }, mode: { type: "string" }, db: { type: "string" }, actor: { type: "string" } } });
const phase = positionals[0];
const RUN_ID = argv.run ?? "";
if (!/^run_[A-Za-z0-9_-]{6,64}$/.test(RUN_ID)) { console.error("--run <runId> is required"); process.exit(2); }
const MODE = argv.mode ?? process.env.NIGHTOPS_MODE ?? "fixture";
const DB = resolve(argv.db ?? process.env.NIGHTOPS_DB ?? join(resolve(import.meta.dirname, "..", ".."), "data", `nightops-${MODE}.db`));
const ACTOR = argv.actor ?? "nightops-host";
const DATA = dirname(DB);
const RUN_DIR = join(DATA, "runs", RUN_ID);
const TMP = join(RUN_DIR, "tmp");
mkdirSync(TMP, { recursive: true });
// Process-local only (as D5): journal location, telemetry off, temp inside the run dir.
process.env.OMEGA_TOOL_JOURNAL_DIR = join(RUN_DIR, "tool-journal");
process.env.OMEGA_TELEMETRY = "0"; process.env.DO_NOT_TRACK = "1";
process.env.TEMP = TMP; process.env.TMP = TMP;
const JOURNAL_FILE = join(RUN_DIR, "tool-journal", "tool-journal-runtime.json");

const omega = await import("@future-agi/omega-core");
omega.requireToolJournal(); // MANDATORY, fail-closed (M0-C)

const { build } = await import("../main.js");
const { S, TERMINAL } = await import("../domain/states.js");
const { runPaths } = await import("./context.js");
const { createStages, StageStop } = await import("./stages.js");
const { redact } = await import("../config/secrets.js");
const { liveRunProcesses, slugContainers } = await import("./procs.js");
const { treeHash } = await import("../util/treehash.js");

const app = await build({ mode: MODE, db: DB });
const R = app.runs, store = app.store;
const run = () => R.must("Run", RUN_ID);
const repo = R.must("Repository", run().repositoryId);
const paths = runPaths(RUN_ID, { dataDir: DATA, repo, live: MODE === "live" });

const out = (obj) => { const row = { phase, runId: RUN_ID, pid: process.pid, at: new Date().toISOString(), ...obj };
  const line = redact(JSON.stringify(row)); mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(join(RUN_DIR, "host-results.jsonl"), line + "\n", { flag: "a" }); console.log(line); };
const errText = (e) => redact(`${e?.name}: ${e?.message}`).slice(0, 500);
const obs = (subjectType, subjectId, summary, payload = {}) =>
  R.addEvidence(RUN_ID, { subjectType, subjectId, kind: "system_observation", source: "nightops.host", summary, payload, recordedBy: ACTOR }).id;

// ---------------------------------------------------------------- Omega workflow (one tool step per stage; all NON-idempotent)
let continuation = null;
const stages = createStages({ app, runId: RUN_ID, actor: ACTOR, paths, get continuation() { return continuation; },
  reanalysisWaitSec: Number(process.env.NIGHTOPS_REANALYSIS_WAIT_SEC ?? 1800), pollMs: Number(process.env.NIGHTOPS_REANALYSIS_POLL_MS ?? 10000) });
const STEPS = [["investigate", stages.investigate], ["plan", stages.plan], ["develop", stages.develop], ["test", stages.test],
  ["reanalysis", stages.reanalysis], ["verify", stages.verify], ["pull_request", stages.proposePr]];

/** Unexpected errors: never leave the run silently "running". A live attempt makes the run indeterminate; otherwise blocked. */
function settleUnexpected(stepId, e) {
  if (e instanceof StageStop) return;
  const live = store.list("ExecutionAttempt", { runId: RUN_ID }).filter((a) => a.status === S.RUNNING);
  const ev = obs("run", RUN_ID, `step ${stepId} raised an unexpected error`, { event: "unexpected_error", step: stepId, error: errText(e), liveAttempts: live.map((a) => a.id) });
  for (const st of store.list("RunStage", { runId: RUN_ID }).filter((s) => s.status === S.RUNNING && !live.some((a) => a.stageId === s.id)))
    R.transition("stage", st.id, S.BLOCKED, [ev], ACTOR);
  if (run().status === S.RUNNING) R.transition("run", RUN_ID, live.length ? S.INDETERMINATE : S.BLOCKED, [ev], ACTOR,
    live.length ? `interrupted during ${stepId}; reconcile before deciding` : `${stepId} failed unexpectedly: ${errText(e).slice(0, 160)}`);
}
const steps = STEPS.map(([id, fn]) => omega.toolStep(id, omega.tool({
  name: `nightops_${id}`, description: `NightOps ${id} stage`, annotations: { idempotent: false },
  execute: async () => {
    writeFileSync(join(RUN_DIR, "executions.jsonl"), JSON.stringify({ step: id, pid: process.pid, at: new Date().toISOString() }) + "\n", { flag: "a" });
    try { return await fn(); } catch (e) { settleUnexpected(id, e); throw new Error(errText(e)); }
  },
}), { arguments: {} }));
const workflow = omega.defineWorkflow({ name: "nightops-crew", version: "1", steps });
const wfStore = new omega.FileWorkflowRunStore(join(RUN_DIR, "workflow-runs.json"));
const checkpointer = omega.createWorkflowCheckpointer({ store: wfStore, durability: "sync" });
const omegaApp = omega.createOmega({ providers: [omega.echoModel()] }); // no model is called by the host itself
const journalSource = omega.toolJournalSource(omegaApp);
if (journalSource === "none") { out({ startup: "FAILED CLOSED: no tool journal" }); process.exit(3); }

const INPUT = { runId: RUN_ID };
const events = [];
const onEvent = (e) => { if (e.kind?.startsWith("workflow.step")) events.push(`${e.kind}:${e.nodeId ?? ""}`); };
const records = async () => (await wfStore.list()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
const cpView = (c) => c && ({ id: c.id, phase: c.phase, superstep: c.superstep, nextNodeIds: c.nextNodeIds });
const js = () => new omega.FileOmegaDurableTaskJournalStore(JOURNAL_FILE);
const journal = async () => existsSync(JOURNAL_FILE) ? await js().list() : [];
const journalView = async () => (await journal()).map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep, lineage: r.input?.lineage?.slice(-8) }));
const RECORD_INPUT_FIELDS = ["taskId", "epochId", "stepId", "idempotencyKey", "stepKind", "input", "metadata", "rollbackRefs", "recordId", "createdAt"];
const recordInput = (r, patch) => ({ ...Object.fromEntries(RECORD_INPUT_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])), ...patch, updatedAt: new Date().toISOString() });
const stepSummary = (res) => (res?.steps ?? []).filter((s) => s.kind === "tool").map((s) => ({ id: s.nodeId, status: s.status,
  ...(s.error ? { error: redact(String(s.error)).slice(0, 240) } : {}), ...(s.toolResult?.metadata?.replayed ? { replayed: true } : {}) }));
const runView = () => ({ status: run().status, fixStatus: run().fixStatus, reason: run().statusReason ?? null,
  stages: store.list("RunStage", { runId: RUN_ID }).sort((a, b) => a.order - b.order).map((s) => `${s.kind}:${s.status}`),
  attempts: store.list("ExecutionAttempt", { runId: RUN_ID }).map((a) => ({ id: a.id, executor: a.executor, no: a.attemptNo, status: a.status })) });

// ---------------------------------------------------------------- liveness (systems of record, not Omega's view)
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const liveProcesses = () => liveRunProcesses({ runId: RUN_ID, slug: paths.slug });
const attemptMeta = (a) => { const f = join(paths.stateDir, `attempt-${a.id}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
/** Containers of an attempt, found by the frozen launcher's label. Fixture mode starts no containers. */
function containersOf(meta) {
  if (MODE !== "live" || !meta?.launcherRun) return [];
  const names = [`label=nightshift.m0d.run=${meta.launcherRun}`];
  const rows = execFileSync("docker", ["ps", "-a", "--filter", names[0], "--format", "{{.Names}}|{{.State}}"], { encoding: "utf8", windowsHide: true }).split("\n").filter(Boolean);
  return rows.map((l) => { const [name, state] = l.split("|"); const done = join(meta.evDir, meta.executor === "tirion" ? "nsdocker-out" : "docker-out", name, "done.json");
    return { name, state, doneStatus: existsSync(done) ? JSON.parse(readFileSync(done, "utf8")).status ?? null : null }; });
}
function evidenceOf(a) {
  const meta = attemptMeta(a);
  const rf = meta && join(meta.evDir, "result.json");
  const result = meta?.executor === "tirion" && rf && existsSync(rf) ? JSON.parse(readFileSync(rf, "utf8")) : null;
  const auditFile = meta && join(meta.evDir, meta.executor === "tirion" ? "nsdocker-audit.jsonl" : "docker-audit.jsonl");
  const audit = auditFile && existsSync(auditFile) ? readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { attemptId: a.id, executor: a.executor, status: a.status, meta, containers: containersOf(meta),
    resultFile: result ? { exitCode: result.exit_code, classification: result.exit_classification } : null,
    launcher: { jobStarts: audit.filter((x) => x.event === "job-start").map((x) => x.container), jobEnds: audit.filter((x) => x.event === "job-end").map((x) => ({ c: x.container, exit: x.exitCode })) } };
}

/** Independent view of every system of record a step could have touched (journal, executions, attempts, evidence, working copy, processes, containers). */
async function refusalSnapshot() {
  const execFile = join(RUN_DIR, "executions.jsonl");
  return {
    journal: (await journal()).map((r) => `${r.idempotencyKey}:${r.status}`).sort(),
    executions: existsSync(execFile) ? readFileSync(execFile, "utf8").split("\n").filter(Boolean).length : 0,
    attempts: store.list("ExecutionAttempt", { runId: RUN_ID }).map((a) => `${a.id}:${a.status}`),
    evidence: store.evidenceFor({ runId: RUN_ID }).length,
    workTree: existsSync(paths.workDir) ? treeHash(paths.workDir) : null,
    liveProcesses: liveProcesses(),
    liveContainers: MODE === "live" ? slugContainers(paths.slug).filter((c) => c.state === "running" || c.state === "restarting") : [],
    containers: MODE === "live" ? slugContainers(paths.slug).map((c) => c.name).sort() : [],
  };
}

async function explicitContinue(rec, checkpointId) {
  const checkpoint = omega.workflowRunCheckpoint(rec, checkpointId);
  const previousCheckpoints = omega.workflowRunCheckpointsThrough(rec, checkpoint);
  let res, error;
  try { res = await omegaApp.resumeWorkflow(workflow, INPUT, { checkpoint, previousCheckpoints, runId: rec.id, onEvent }); } catch (e) { error = errText(e); }
  const saved = res ? await wfStore.save(omega.continueWorkflowRunRecord({ record: rec, workflow: workflow.workflow, input: { input: INPUT }, run: res, checkpointId: checkpoint.id, source: `nightops-${phase}` })) : null;
  return { resumedFrom: cpView(checkpoint), status: res?.status, error, sameDurableId: saved ? saved.id === rec.id : null, lineage: saved ? omega.workflowRunLineageRunIds(saved) : [], steps: stepSummary(res) };
}

const writeHost = () => writeFileSync(join(RUN_DIR, "host.json"), JSON.stringify({ pid: process.pid, phase, at: new Date().toISOString() }));

try {
  if (phase === "run") {
    const existing = await records();
    if (existing.length) { out({ guard: "REFUSED: this run already has a durable Omega thread; NightOps never restarts a workflow on the same thread", records: existing.map((r) => ({ id: r.id, status: r.status })) }); process.exit(4); }
    if (run().status !== S.QUEUED) { out({ guard: `REFUSED: run is ${run().status}; only a queued run is started` }); process.exit(4); }
    if (run().heldByDecisionId) { out({ guard: `REFUSED: run is on hold (${run().heldByDecisionId}); a resume or retry decision releases it` }); process.exit(4); }
    writeHost();
    let res, error;
    try { res = await omegaApp.runWorkflow(workflow, INPUT, { threadId: RUN_ID, checkpointer, onEvent }); } catch (e) { error = errText(e); }
    out({ journalSource, status: res?.status, error, steps: stepSummary(res), run: runView(), journal: await journalView() });
  } else if (phase === "inspect") {
    const rec = (await records()).at(-1);
    out({ recordStatus: rec?.status, checkpoints: rec?.run?.checkpoints?.map(cpView), run: runView(),
      openJournalRecords: (await journal()).filter((r) => r.status === "started" || r.status === "failed").map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep })),
      liveProcesses: liveProcesses(), attempts: store.list("ExecutionAttempt", { runId: RUN_ID }).map(evidenceOf),
      pendingDecisions: store.list("HumanDecision", { runId: RUN_ID }).filter((d) => !d.consumedAt && ["retry", "resume", "unblock"].includes(d.decision)).map((d) => ({ id: d.id, decision: d.decision, subjectId: d.subjectId })) });
  } else if (phase === "resolve") {
    // 1. never decide on a live effect
    const procs = liveProcesses();
    const attempts = store.list("ExecutionAttempt", { runId: RUN_ID }).filter((a) => a.status === S.RUNNING || a.status === S.INDETERMINATE);
    const ev = attempts.map(evidenceOf);
    const liveContainers = ev.flatMap((e) => e.containers.filter((c) => c.state === "running" || c.state === "restarting"));
    if (procs.length || liveContainers.length) { out({ resolve: "REFUSED: a host, Tirion process or container of this run is still live; wait (never decide on a running effect)", procs, liveContainers }); process.exit(7); }
    const actions = [];
    // 2. reconcile every unsettled attempt from systems of record (RunService.reconcileAttempt: replay = record, never re-run)
    for (const e of ev) {
      const sor = { effectLive: false, resultFile: e.resultFile, containers: e.containers.map((c) => ({ state: c.state, doneStatus: c.doneStatus })) };
      const r = R.reconcileAttempt(e.attemptId, { ...sor, launcher: e.launcher, containerNames: e.containers.map((c) => c.name) }, ACTOR);
      R.noteContainers(e.attemptId, e.containers.map((c) => c.name));
      actions.push({ attemptId: e.attemptId, executor: e.executor, decision: r.decision.action, reason: r.decision.reason, attempt: r.attempt.status, reconciliationEvidence: r.evidence.id });
    }
    // 3. journal records: started -> succeeded only when the step's effect is PROVEN complete (develop + replayed attempt); else failed
    const store2 = js();
    for (const r of (await journal()).filter((r) => r.status === "started")) {
      const node = r.input?.nodeId;
      const replayed = node === "develop" && actions.some((a) => a.executor === "tirion" && a.decision === "replay");
      if (replayed) await store2.save(recordInput(r, { status: "succeeded", result: { operatorResolved: true, reconciledBy: "nightops.resolve" } }));
      else await store2.save(recordInput(r, { status: "failed", error: `operator: ${node} did not complete (interrupted); outcome not trusted` }));
      actions.push({ journal: node, superstep: r.input?.superstep, action: `started -> ${replayed ? "succeeded (replay)" : "failed"}` });
    }
    // 4. the run: interrupted runs become indeterminate (a human decides retry / resume / cancel)
    if (run().status === S.RUNNING) {
      const o = obs("run", RUN_ID, "host interrupted (no live host, Tirion process or container found)", { event: "interrupted" });
      const recon = R.addEvidence(RUN_ID, { subjectType: "run", subjectId: RUN_ID, kind: "reconciliation", source: "nightops.resolve",
        summary: `run reconciled after interruption: ${actions.length} action(s)`, payload: { actions, liveProcesses: procs, liveContainers }, recordedBy: ACTOR }).id;
      for (const st of store.list("RunStage", { runId: RUN_ID }).filter((s) => s.status === S.RUNNING && !store.list("ExecutionAttempt", { runId: RUN_ID }).some((a) => a.stageId === s.id && a.status === S.SUCCEEDED)))
        R.transition("stage", st.id, S.INDETERMINATE, [o], ACTOR);
      R.transition("run", RUN_ID, S.INDETERMINATE, [o, recon], ACTOR, "interrupted; reconciled — decide retry, resume or cancel");
    }
    // 5. reconciled orphans: containers that have EXITED are recorded above and only then removed
    const removed = [];
    for (const e of ev) for (const c of e.containers) if (c.state === "exited" || c.state === "created") { try { execFileSync("docker", ["rm", c.name], { windowsHide: true }); removed.push(c.name); } catch {} }
    rmSync(join(RUN_DIR, "host.json"), { force: true });
    out({ actions, reconciledContainersRemoved: removed, run: runView(), journal: await journalView() });
  } else if (phase === "guarded") {
    const rec = (await records()).at(-1);
    if (!rec) { out({ guard: "REFUSED: no durable thread for this run; use `run`" }); process.exit(6); }
    if (TERMINAL.has(run().status) || run().status === S.NEEDS_REVIEW) { out({ guard: `REFUSED: run is ${run().status}; a finished run is never continued (create a new run)` }); process.exit(5); }
    if (run().heldByDecisionId) { out({ guard: `REFUSED: run is on hold (${run().heldByDecisionId})` }); process.exit(5); }
    if (run().changesRequestedDecisionId) { out({ guard: "REFUSED: changes were requested; a retry creates a follow-up run (review API), this thread is not continued" }); process.exit(5); }
    const open = (await journal()).filter((r) => r.status === "started");
    if (open.length) { out({ guard: "REFUSED: journal has started (indeterminate) records; run `resolve` first", open: open.map((r) => ({ node: r.input?.nodeId, superstep: r.input?.superstep })) }); process.exit(5); }
    if (store.list("ExecutionAttempt", { runId: RUN_ID }).some((a) => a.status === S.RUNNING || a.status === S.INDETERMINATE)) { out({ guard: "REFUSED: unreconciled attempts; run `resolve` first" }); process.exit(5); }
    const d = R.pendingDecision(RUN_ID, ["retry", "resume", "unblock"]);
    if (!d) { out({ guard: "REFUSED: no unconsumed human decision (retry / resume / unblock) for this run" }); process.exit(5); }
    const dEv = store.evidenceFor({ runId: RUN_ID }).find((e) => e.kind === "human_decision" && e.payload?.decisionId === d.id);
    // a decision only counts if it was taken AFTER the latest reconciliation (the human saw the reconciled state)
    const evOrder = store.evidenceFor({ runId: RUN_ID }).map((e) => e.id); // append order (seq)
    const lastRecon = store.evidenceFor({ runId: RUN_ID }).filter((e) => e.kind === "reconciliation").at(-1);
    if (lastRecon && evOrder.indexOf(dEv.id) < evOrder.indexOf(lastRecon.id)) { out({ guard: "REFUSED: the decision predates the latest reconciliation; record a fresh decision", decisionId: d.id }); process.exit(5); }
    // checkpoint choice (never `latest`): retry/unblock re-enter the failed step from its failed checkpoint; resume continues after the last completed superstep
    let cur = rec, materialised = null;
    const pick = (r) => { const cps = r.run.checkpoints; return { failedCp: cps.filter((c) => c.phase === "failed").at(-1), afterCp: cps.filter((c) => c.phase === "after_superstep").at(-1) }; };
    let { failedCp, afterCp } = pick(cur);
    if (d.decision !== "resume" && !failedCp) {
      // An interrupted host leaves no `failed` checkpoint. Omega itself produces one: continuing from the last completed
      // superstep, the journal refuses the operator-failed node WITHOUT executing it ("effect is indeterminate").
      // Only done when that refusal is certain (the next node has an operator-failed record) and verified (no execution happened).
      const failedNodes = new Set((await journal()).filter((r) => r.status === "failed").map((r) => r.input?.nodeId));
      if (!afterCp || !afterCp.nextNodeIds?.length || !afterCp.nextNodeIds.every((n) => failedNodes.has(n))) {
        out({ guard: "REFUSED: no failed checkpoint and the next node has no operator-failed journal record", checkpoints: cur.run.checkpoints.map(cpView) }); process.exit(6); }
      // Refusal is NOT taken as proof of "no side effects": every system of record is snapshotted before and after and must be unchanged.
      const before = await refusalSnapshot();
      if (before.liveProcesses.length || before.liveContainers.length) { out({ guard: "REFUSED: something of this run is still live", ...before }); process.exit(7); }
      materialised = await explicitContinue(cur, afterCp.id);
      const after = await refusalSnapshot();
      const changed = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      const refusedOk = materialised.steps.some((x) => afterCp.nextNodeIds.includes(x.id) && x.status === "failed" && /will not execute it again/.test(x.error ?? ""));
      materialised.refusalCheck = { unchanged: Object.keys(before), changed, refusedByJournal: refusedOk };
      if (changed.length || !refusedOk) {
        const ev = obs("run", RUN_ID, "SECURITY: refusal pass was not a clean no-op; continuation stopped", { event: "refusal_check_failed", changed, refusedOk, before, after });
        if (run().status === S.RUNNING) R.transition("run", RUN_ID, S.BLOCKED, [ev], ACTOR, "refusal pass changed state; manual investigation required");
        out({ guard: "STOPPED: refusal pass was not a verified no-op", changed, refusedOk }); process.exit(8);
      }
      cur = (await records()).at(-1); ({ failedCp, afterCp } = pick(cur));
    }
    const cp = d.decision === "resume" ? afterCp : failedCp;
    if (!cp) { out({ guard: "REFUSED: no suitable checkpoint", checkpoints: cur.run.checkpoints.map(cpView) }); process.exit(6); }
    if (d.decision === "resume") {
      // resume = continue WITHOUT re-executing: only valid when the interrupted node's effect was proven and journaled as succeeded
      const failedNext = (await journal()).filter((r) => r.status === "failed" && cp.nextNodeIds?.includes(r.input?.nodeId) && r.input?.superstep === cp.superstep + 1);
      if (failedNext.length) { out({ guard: "REFUSED: resume would continue into a step whose outcome is unknown or failed; a retry decision is required", nodes: failedNext.map((r) => r.input?.nodeId) }); process.exit(5); }
    }
    // run state: authorised by the decision (+ reconciliation for an indeterminate run), always via the RunService
    if (run().status === S.INDETERMINATE) {
      const recon = store.evidenceFor({ runId: RUN_ID }).filter((e) => e.kind === "reconciliation").at(-1);
      if (!recon) { out({ guard: "REFUSED: indeterminate run without reconciliation evidence" }); process.exit(5); }
      for (const st of store.list("RunStage", { runId: RUN_ID }).filter((s) => s.status === S.INDETERMINATE)) R.transition("stage", st.id, S.FAILED, [recon.id], ACTOR);
      R.transition("run", RUN_ID, S.RUNNING, [recon.id, dEv.id], ACTOR);
    } else {
      if (run().status === S.BLOCKED) R.transition("run", RUN_ID, S.QUEUED, [dEv.id], ACTOR);
      if (run().status === S.QUEUED) R.transition("run", RUN_ID, S.RUNNING, [obs("run", RUN_ID, `guarded continuation (${d.decision})`, { event: "continuation", decisionId: d.id })], ACTOR);
    }
    if (d.decision !== "retry") R.consumeDecision(d.id, `guarded continuation (${d.decision})`);
    continuation = { decisionId: d.id, evidenceId: dEv.id, decision: d.decision };
    writeHost();
    const r = await explicitContinue(cur, cp.id);
    if (!R.must("HumanDecision", d.id).consumedAt) R.consumeDecision(d.id, `guarded continuation (${d.decision})`);
    if (run().status === S.RUNNING) // never leave a run "running" without a host
      R.transition("run", RUN_ID, S.BLOCKED, [obs("run", RUN_ID, "continuation ended without reaching an outcome", { event: "continuation_incomplete", omegaStatus: r.status ?? null, error: r.error ?? null })], ACTOR, "continuation ended without an outcome; inspect");
    out({ guard: "passed", decision: d.decision, decisionId: d.id, journalSource, materialisedFailedCheckpoint: materialised && { from: materialised.resumedFrom, steps: materialised.steps, refusalCheck: materialised.refusalCheck }, ...r, run: runView(), journal: await journalView() });
  } else if (phase === "journal") {
    const list = await journal(); const keys = list.map((r) => r.idempotencyKey); const rec = (await records()).at(-1);
    out({ journalSource, records: list.length, uniqueKeys: new Set(keys).size === keys.length, durableRecords: (await records()).length, recordStatus: rec?.status,
      lineage: rec ? omega.workflowRunLineageRunIds(rec) : [], checkpoints: rec?.run?.checkpoints?.map(cpView), journal: await journalView(),
      executions: existsSync(join(RUN_DIR, "executions.jsonl")) ? readFileSync(join(RUN_DIR, "executions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).step) : [] });
  } else { console.error("unknown phase (run | inspect | resolve | guarded | journal)"); process.exit(2); }
} catch (e) { out({ error: errText(e), run: (() => { try { return runView(); } catch { return null; } })() }); process.exit(1); }
process.exit(0);
