// C2 — mandatory tool journal and operator recovery. Pure Omega, in-process deterministic tools; no shell, no model.
// Every process calls requireToolJournal() before building anything (the journal is mandatory in this configuration).
//
// usage: node c2-journal.mjs <case> <phase>
//  startup cases (phase "run"):  req-nojournal | req-optout | req-baddir | req-ok | lost-midrun
//  recovery cases:               notapplied | applied | hazard-latest | newrun
//    phases: reset | crash | implicit | explicit-earliest | guarded | inspect | resolve | latest-unguarded | replay-first | newrun
//    "guarded" = the operator procedure's continuation: refuse while the journal has open (started/failed) records,
//                else continue from the LAST after_superstep checkpoint (never from a failed checkpoint).
import { join } from "node:path";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { quietProcess, stateDir, reset, tally, stepTool, stepSummary, appendJsonl, readJsonl } from "./lib.mjs";

quietProcess();
const [kase, phase] = process.argv.slice(2);
const CASES = {
  "req-nojournal": { journalDir: false },
  "req-optout": { journalDir: true, optOut: true },
  "req-baddir": { journalDir: "bad" },
  "req-ok": { journalDir: true },
  "lost-midrun": { journalDir: true, loseJournalAfter: "j1" },
  notapplied: { journalDir: true, crash: "before-effect" }, // j2 killed before its effect
  applied: { journalDir: true, crash: "after-effect" },     // j2 killed after its effect, before returning
  "hazard-latest": { journalDir: true, crash: "after-effect" }, // explicit continuation from "latest" with no operator action
  newrun: { journalDir: true, crash: "before-effect" },
};
const C = CASES[kase];
if (!C) { console.error("unknown case"); process.exit(2); }
const dir = stateDir(`c2-${kase}`);
if (phase === "reset") { reset(dir); console.log("reset", dir); process.exit(0); }
mkdirSync(dir, { recursive: true });

const JOURNAL_DIR = join(dir, "tool-journal");
const JOURNAL_FILE = join(JOURNAL_DIR, "tool-journal-runtime.json");
if (C.journalDir === true) process.env.OMEGA_TOOL_JOURNAL_DIR = JOURNAL_DIR;
if (C.journalDir === "bad") {
  writeFileSync(join(dir, "blocker.txt"), "a regular file where the journal directory's parent should be");
  process.env.OMEGA_TOOL_JOURNAL_DIR = join(dir, "blocker.txt", "journal"); // cannot be created
}

const omega = await import("@future-agi/omega-core"); // dynamic: env must be set before Omega reads it
omega.requireToolJournal();                            // MANDATORY journal for this host

const out = (obj) => { const row = { case: kase, phase, at: new Date().toISOString(), ...obj }; appendJsonl(join(dir, "results.jsonl"), row); console.log(JSON.stringify(row, null, 2)); };
const errText = (e) => `${e?.name}: ${e?.message}`.slice(0, 400);

// ---- build the app/workflow ("startup") — any failure here is a fail-closed startup ----
let app, workflow, store, checkpointer, journalSource, startupError;
try {
  const steps = ["j1", "j2", "j3"];
  const tools = Object.fromEntries(steps.map((s) => [s, stepTool(omega, dir, s, { crashStep: "j2", crash: C.crash })]));
  workflow = omega.defineWorkflow({ name: "m0c-c2-journal", version: "1", steps: steps.map((s) => omega.toolStep(s, tools[s], { arguments: {} })) });
  store = new omega.FileWorkflowRunStore(join(dir, "workflow-runs.json"));
  checkpointer = omega.createWorkflowCheckpointer({ store, durability: "sync" });
  app = omega.createOmega({ providers: [omega.echoModel()], ...(C.optOut ? { journal: false } : {}) });
  journalSource = omega.toolJournalSource(app);
} catch (e) { startupError = errText(e); }

const INPUT = { job: "c2" };
const THREAD = `c2-${kase}`;
const events = [];
const onEvent = (e) => {
  if (e.kind?.startsWith("workflow.step") || e.kind?.startsWith("tool.")) events.push(`${e.kind}:${e.nodeId ?? e.toolName ?? ""}`);
  if (C.loseJournalAfter && e.kind === "workflow.step.finished" && e.nodeId === C.loseJournalAfter) {
    chmodSync(JOURNAL_FILE, 0o444); // journal becomes unwritable (Windows read-only attribute) mid-run
    events.push("[test] journal file made read-only");
  }
};
const latestRecord = async () => (await store.list()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).at(-1);
const cpView = (c) => c && ({ id: c.id, phase: c.phase, superstep: c.superstep, nextNodeIds: c.nextNodeIds });
const journalStore = () => new omega.FileOmegaDurableTaskJournalStore(JOURNAL_FILE);
const journalView = async () => existsSync(JOURNAL_FILE)
  ? (await journalStore().list()).map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep, attempt: r.input?.attempt, lineage: r.input?.lineage?.slice(-8), key: r.idempotencyKey }))
  : [];
const RECORD_INPUT_FIELDS = ["taskId", "epochId", "stepId", "idempotencyKey", "stepKind", "input", "metadata", "rollbackRefs", "recordId", "createdAt"];
const recordInput = (r, patch) => ({ ...Object.fromEntries(RECORD_INPUT_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])), ...patch, updatedAt: new Date().toISOString() });
const openJournalRecords = async () => existsSync(JOURNAL_FILE)
  ? (await journalStore().list()).filter((r) => r.status === "started" || r.status === "failed") : [];

/** Explicit continuation of the durable run from a chosen checkpoint: same lineage, same durable record id. */
async function explicitContinue(selector) {
  const rec = await latestRecord();
  const checkpoint = omega.workflowRunCheckpoint(rec, selector);
  const previousCheckpoints = omega.workflowRunCheckpointsThrough(rec, checkpoint);
  const before = tally(dir);
  const res = await app.resumeWorkflow(workflow, INPUT, { checkpoint, previousCheckpoints, runId: rec.id, onEvent });
  const continuation = omega.continueWorkflowRunRecord({ record: rec, workflow: workflow.workflow, input: { input: INPUT },
    run: res, checkpointId: checkpoint.id, source: `m0c-c2-${phase}` });
  const saved = await store.save(continuation);
  return { resumedFrom: cpView(checkpoint), recordStatusBefore: rec.status, status: res.status, durableRecordId: saved.id,
    sameDurableId: saved.id === rec.id, durableStatus: saved.status, lineage: omega.workflowRunLineageRunIds(saved),
    steps: stepSummary(res), before, after: tally(dir) };
}

if (startupError) {
  out({ startup: "FAILED CLOSED", startupError, journalSource, tally: tally(dir) });
  process.exit(0);
}

try {
  if (phase === "run" || phase === "crash" || phase === "implicit" || phase === "newrun") {
    // "implicit" = same-thread runWorkflow after the crash (Omega resumes the stopped run: same lineage)
    // "newrun"   = same-thread runWorkflow after the run has FAILED (Omega starts a NEW run: new lineage)
    const before = tally(dir);
    let res, error;
    try { res = await app.runWorkflow(workflow, INPUT, { threadId: THREAD, checkpointer, onEvent }); }
    catch (e) { error = errText(e); }
    if (C.loseJournalAfter && existsSync(JOURNAL_FILE)) chmodSync(JOURNAL_FILE, 0o666); // restore
    const rec = res ? await latestRecord() : undefined;
    out({ journalSource, status: res?.status, error, runId: res?.id, durableRecordId: rec?.id,
      steps: stepSummary(res), before, after: tally(dir), events, journal: await journalView() });
  } else if (phase === "latest-unguarded") {
    // What a naive operator/tool would do: explicit continuation from "latest" (here: the FAILED checkpoint).
    out({ journalSource, ...(await explicitContinue("latest")), journal: await journalView() });
  } else if (phase === "guarded") {
    // Operator-procedure continuation. Refuse while any step is unresolved: "started", or "failed" without an audited decision.
    const audit = readJsonl(join(dir, "operator-audit.jsonl"));
    const decided = (r) => audit.some((a) => a.node === r.input?.nodeId && a.superstep === r.input?.superstep);
    const open = (await openJournalRecords()).filter((r) => r.status === "started" || !decided(r));
    if (open.length) {
      out({ guard: "REFUSED: journal has open records; operator resolution required first",
        open: open.map((r) => ({ node: r.input?.nodeId, status: r.status, superstep: r.input?.superstep })), tally: tally(dir) });
    } else {
      // Checkpoint choice follows the audited decision:
      //  replay -> last after_superstep checkpoint (the step re-enters at its ORIGINAL superstep, so its succeeded record replays)
      //  retry  -> the failed checkpoint (the step runs at a NEW superstep key, i.e. executes once more) — only after audit.
      const rec = await latestRecord();
      const retry = audit.some((a) => a.decision === "retry");
      const cp = retry ? rec.run.checkpoints.filter((c) => c.phase === "failed").at(-1)
                       : rec.run.checkpoints.filter((c) => c.phase === "after_superstep").at(-1);
      out({ guard: "passed", decision: retry ? "retry" : "replay", journalSource, ...(await explicitContinue(cp.id)), journal: await journalView() });
    }
  } else if (phase === "explicit-earliest" || phase === "replay-first") {
    const rec = await latestRecord();
    const first = rec.run.checkpoints[0];
    out({ journalSource, checkpoints: rec.run.checkpoints.map(cpView), ...(await explicitContinue(first.id)), journal: await journalView() });
  } else if (phase === "inspect") {
    // Operator step 1: what is indeterminate, and does the external effect exist? (evidence, not guesswork)
    const rec = await latestRecord();
    const open = (await journalStore().list()).filter((r) => r.status === "started" || r.status === "failed");
    const effects = readJsonl(join(dir, "effects.jsonl"));
    out({ recordId: rec.id, recordStatus: rec.status, checkpoints: rec.run.checkpoints.map(cpView),
      indeterminate: open.map((r) => ({ node: r.input?.nodeId, status: r.status, key: r.idempotencyKey, stepId: r.stepId })),
      effectEvidence: Object.fromEntries(open.map((r) => [r.input?.nodeId, effects.some((e) => e.key === `effect:${r.input?.nodeId}`)])),
      tally: tally(dir) });
  } else if (phase === "resolve") {
    // Operator step 2: resolve each indeterminate step from the evidence, with an audit record.
    const js = journalStore();
    const open = (await js.list()).filter((r) => r.status === "started");
    const effects = readJsonl(join(dir, "effects.jsonl"));
    const actions = [];
    for (const r of open) {
      const node = r.input?.nodeId;
      const applied = effects.some((e) => e.key === `effect:${node}`);
      if (applied) {
        // The effect happened: record it as succeeded so a continuation REPLAYS it (never re-executes it).
        await js.save(recordInput(r, { status: "succeeded", result: { step: node, value: `${node}-done`, operatorResolved: true } }));
        actions.push({ node, superstep: r.input?.superstep, evidence: "effect present", decision: "replay", action: "started -> succeeded (replay on continuation)" });
      } else {
        // The effect did not happen: close the record as failed (audited). NO prune: prune() has no per-step filter and
        // would also delete other steps' succeeded records (seen in the exploratory run), removing their replay protection.
        await js.save(recordInput(r, { status: "failed", error: "operator: verified effect not applied" }));
        actions.push({ node, superstep: r.input?.superstep, evidence: "effect absent", decision: "retry", action: "started -> failed (audited retry approval)" });
      }
    }
    for (const a of actions) appendJsonl(join(dir, "operator-audit.jsonl"), { at: new Date().toISOString(), operator: "m0c-test", ...a });
    out({ actions, journal: await journalView(), tally: tally(dir) });
  }
} catch (e) {
  out({ journalSource, error: errText(e), tally: tally(dir), journal: await journalView().catch(() => "n/a") });
}
