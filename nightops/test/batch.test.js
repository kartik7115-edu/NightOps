// M1-C batch: real batch runner + real Omega host in child processes, fixture adapters (no model, no container).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "../src/main.js";
import { runPaths } from "../src/workflow/context.js";
import { processTable } from "../src/workflow/procs.js";
import { createApi } from "../src/api/server.js";
import { S, FIX } from "../src/domain/states.js";

const ROOT = resolve(import.meta.dirname, "..");
const HOST = join(ROOT, "src", "workflow", "host.js"), BATCH = join(ROOT, "src", "workflow", "batch.js");
const BASE = join(ROOT, "data", `test-batch-${process.pid}`);
const opened = [];
after(() => { for (const a of opened) { try { a.store.db.close(); } catch {} } rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const ACTOR = "test-operator";
const ENV = { NIGHTOPS_REANALYSIS_POLL_MS: "20", NIGHTOPS_REANALYSIS_WAIT_SEC: "5" };
let n = 0;

const open = async (db) => { const a = await build({ mode: "fixture", db }); opened.push(a); return a; };
async function setup(issueKeys) {
  const db = join(BASE, `b${++n}`, "nightops.db");
  const app = await open(db);
  const b = app.batches.create({ repositoryId: "repo_fixture_sample", issueKeys, actor: ACTOR, rationale: "test batch" });
  return { db, app, batchId: b.id, runIds: b.runIds };
}
const node = (script, args, env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...ENV, ...env }, timeout: 300000 });
  return { code: r.status, lines: r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)), stderr: r.stderr };
};
const batch = (phase, ctx, env) => node(BATCH, [phase, "--batch", ctx.batchId, "--db", ctx.db, "--mode", "fixture"], env);
const host = (phase, ctx, runId, env) => { const r = node(HOST, [phase, "--run", runId, "--db", ctx.db, "--mode", "fixture"], env); return { ...r, out: r.lines.at(-1) }; };
const execs = (ctx, runId) => { const f = join(ctx.db, "..", "runs", runId, "executions.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
const decide = (app, runId, decision) => app.runs.decide(runId, { subjectType: "run", subjectId: runId, decision, actor: ACTOR, reason: `test ${decision}` }).decision;
const waitFor = async (pred, ms = 60000) => { const t = Date.now(); while (!(await pred())) { if (Date.now() - t > ms) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 150)); } };

/** Every id the report cites must be real evidence of that run. */
function assertCitations(app, report) {
  for (const i of report.items) {
    const ids = new Set(app.store.evidenceFor({ runId: i.runId }).map((e) => e.id));
    const cited = [i.investigation?.evidenceId, i.fix?.evidenceId, i.sonar.evidenceId, ...i.aiClaims.map((x) => x.evidenceId), ...i.containers.map((x) => x.evidenceId),
      ...i.tests.map((x) => x.evidenceId), ...i.recovery.map((x) => x.evidenceId), ...Object.values(i.ladder).flatMap((r) => r.evidenceIds)].filter(Boolean);
    for (const id of cited) assert.ok(ids.has(id), `${i.runId} cites ${id}`);
  }
}

test("sequential batch with a partial failure: runs processed one at a time, completed runs untouched, accurate Morning Report", async () => {
  const ctx = await setup(["FX-0003", "FX-0005", "FX-0004"]);
  const r = batch("start", ctx);
  assert.equal(r.code, 0, r.stderr);
  const app = await open(ctx.db);
  const b = app.runs.must("Batch", ctx.batchId);
  assert.equal(b.status, "completed");
  // strictly sequential: every execution of run i precedes every execution of run i+1; each stage executed once
  const ex = ctx.runIds.map((id) => execs(ctx, id));
  for (let i = 0; i + 1 < ex.length; i++) assert.ok(ex[i].at(-1).at < ex[i + 1][0].at, "no overlap between runs");
  assert.deepEqual(ex[0].map((e) => e.step), ["investigate", "plan", "develop", "test", "reanalysis", "verify", "pull_request"]);
  assert.deepEqual(ex[1].map((e) => e.step), ["investigate", "plan", "develop"], "scope violation stops before tests");
  assert.equal(new Set(ex.flat().map((e) => e.pid)).size, 3, "one host process per run");
  const [a, f, c] = ctx.runIds.map((id) => app.runs.must("Run", id));
  assert.equal(a.status, S.NEEDS_REVIEW); assert.equal(a.fixStatus, FIX.SONAR_VERIFIED);
  assert.equal(f.status, S.FAILED); assert.equal(c.status, S.NEEDS_REVIEW); assert.equal(c.fixStatus, FIX.TESTS_PASSED);
  assert.deepEqual(app.store.verifyEvidenceIntegrity(), []);
  assert.deepEqual(b.events.map((e) => e.event).filter((e) => e.startsWith("run_")), ["run_started", "run_settled", "run_started", "run_settled", "run_started", "run_settled"]);
  // report generated automatically from records
  const rep = app.store.list("MorningReport").find((m) => m.batchId === ctx.batchId);
  assert.deepEqual({ ...rep.summary, batchEvents: undefined, firstEvidenceAt: undefined, lastEvidenceAt: undefined },
    { batchStatus: "completed", selected: 3, processed: 3, completed: 0, needsReview: 2, failed: 1, blocked: 0, other: [], sonarConfirmed: 1, prProposals: 1, retries: 0,
      batchEvents: undefined, firstEvidenceAt: undefined, lastEvidenceAt: undefined });
  const [ia, iff, ic] = rep.items;
  assert.equal(ia.sonar.status, "confirmed"); assert.equal(ia.pullRequest.dryRun, true); assert.equal(ia.tests[0].passedAll, true);
  assert.ok(ia.aiClaims.every((x) => x.trust.startsWith("claim")) && ia.containers.every((x) => x.trust.startsWith("observed")));
  assert.equal(ia.ladder.humanApproved.value, false);
  assert.ok(iff.fix.violations.some((v) => v.startsWith("test/"))); assert.equal(iff.sonar.status, "not_reached"); assert.equal(iff.tests.length, 0);
  assert.equal(ic.sonar.status, "not_confirmed"); assert.equal(ic.pullRequest, null); assert.ok(ic.risks.includes("SonarQube did not confirm the fix"));
  assertCitations(app, rep);
  assert.match(rep.markdown, /FIXTURE/); assert.match(rep.markdown, /\*claim\* \(unverified\)/); assert.match(rep.markdown, /dry-run, not created on GitHub/);
  // a completed batch never runs again; runs are not re-executed
  assert.equal(batch("start", ctx).code, 4); assert.equal(batch("continue", ctx).code, 4);
  assert.deepEqual(ctx.runIds.map((id) => execs(ctx, id).length), ex.map((e) => e.length));
});

test("operator-triggered scan: batch marks the action, never verifies on request; verification only after the scan exists", async () => {
  const ctx = await setup(["FX-0003", "FX-0001"]);
  const r = batch("start", ctx, { NIGHTOPS_FAKE_NO_ANALYSIS: "1", NIGHTOPS_REANALYSIS_WAIT_SEC: "0" });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.lines.some((l) => l.OPERATOR_ACTION_REQUIRED === "sonar_scan"));
  let app = await open(ctx.db);
  for (const id of ctx.runIds) { const run = app.runs.must("Run", id); assert.equal(run.status, S.BLOCKED); assert.equal(run.fixStatus, FIX.TESTS_PASSED, "requested scan never verifies"); }
  let rep = app.store.list("MorningReport").find((m) => m.batchId === ctx.batchId);
  assert.equal(rep.summary.sonarConfirmed, 0); assert.equal(rep.summary.blocked, 2);
  assert.ok(rep.items.every((i) => i.sonar.status === "awaiting_operator_scan" && /sonar-local\.mjs analyze/.test(i.sonar.command)));
  assert.ok(rep.items.every((i) => i.requiredActions.some((a) => a.kind === "sonar_scan" && a.required)));
  assert.equal(app.batches.detail(ctx.batchId).operatorActionRequired, true);
  // the operator scans (fixture: analysis now exists), records unblock, and continues the run through the guarded host
  decide(app, ctx.runIds[0], "unblock");
  const g = host("guarded", ctx, ctx.runIds[0]);
  assert.equal(g.code, 0, g.stderr);
  app = await open(ctx.db);
  assert.equal(app.runs.must("Run", ctx.runIds[0]).fixStatus, FIX.SONAR_VERIFIED);
  rep = app.batches.generateReport(ctx.batchId);
  assert.equal(rep.items[0].sonar.status, "confirmed"); assert.equal(rep.items[1].sonar.status, "awaiting_operator_scan");
  assertCitations(app, rep);
});

test("killed host inside a batch: batch pauses, next run never starts, stale decision refused, retry is a new attempt via the verified refusal pass", async () => {
  const ctx = await setup(["FX-0003", "FX-0001"]);
  const [r1, r2] = ctx.runIds;
  const app0 = ctx.app, repo = app0.store.get("Repository", "repo_fixture_sample");
  const p1 = runPaths(r1, { dataDir: join(ctx.db, ".."), repo, live: false });
  const runner = spawn(process.execPath, [BATCH, "start", "--batch", ctx.batchId, "--db", ctx.db, "--mode", "fixture"], { env: { ...process.env, ...ENV, NIGHTOPS_FAKE_TIRION_DELAY_MS: "60000" }, stdio: ["ignore", "pipe", "pipe"] });
  let runnerOut = ""; runner.stdout.on("data", (c) => (runnerOut += c));
  const runnerExit = new Promise((r) => runner.on("exit", (c) => r(c)));
  await waitFor(() => existsSync(join(p1.stateDir, "tirion-a1", "fake-started.json")));
  // no concurrency: a second batch cannot start while this one runs
  const other = await setup(["FX-0002", "FX-0004"]);
  assert.equal(batch("start", other).code, 4);
  // kill the workflow host abruptly (the batch runner survives and must notice)
  const h = processTable().find((p) => /host\.js"?\s+run\s/.test(p.CommandLine) && p.CommandLine.includes(r1));
  process.kill(h.ProcessId, "SIGKILL");
  assert.equal(await runnerExit, 10, runnerOut);
  let app = await open(ctx.db);
  assert.equal(app.runs.must("Batch", ctx.batchId).status, "paused");
  assert.equal(app.runs.must("Run", r2).status, S.QUEUED); assert.equal(execs(ctx, r2).length, 0, "next run never started");
  assert.equal(batch("continue", ctx).code, 10, "continue refuses to move on while run 1 is unreconciled");
  assert.equal(execs(ctx, r2).length, 0);
  const stale = decide(app, r1, "retry"); // taken before the reconciliation: must not count
  const res = host("resolve", ctx, r1);
  assert.equal(res.code, 0, res.stderr);
  const g0 = host("guarded", ctx, r1);
  assert.equal(g0.code, 5); assert.match(g0.out.guard, /predates the latest reconciliation/);
  app = await open(ctx.db);
  const a1Before = app.store.evidenceFor({ runId: r1 }).filter((e) => e.subjectId === app.store.list("ExecutionAttempt", { runId: r1 })[0].id).map((e) => e.id);
  const fresh = decide(app, r1, "retry");
  const g = host("guarded", ctx, r1);
  assert.equal(g.code, 0, g.stderr);
  assert.deepEqual(g.out.materialisedFailedCheckpoint ? true : false, true);
  app = await open(ctx.db);
  const atts = app.store.list("ExecutionAttempt", { runId: r1 }).filter((a) => a.executor === "tirion").sort((a, b) => a.attemptNo - b.attemptNo);
  assert.deepEqual(atts.map((a) => a.status), [S.FAILED, S.SUCCEEDED]); assert.equal(atts[1].retryDecisionId, fresh.id); assert.equal(atts[1].previousAttemptId, atts[0].id);
  assert.ok(!app.store.get("HumanDecision", stale.id).consumedAt || app.store.get("HumanDecision", stale.id).consumedBy !== `attempt 2 of stage ${atts[1].stageId}`);
  const a1After = app.store.evidenceFor({ runId: r1 }).filter((e) => e.subjectId === atts[0].id).map((e) => e.id);
  assert.deepEqual(a1After.slice(0, a1Before.length), a1Before, "original attempt evidence preserved");
  assert.equal(execs(ctx, r1).filter((e) => e.step === "develop").length, 2, "develop executed exactly twice: original + approved retry");
  // batch resumes with the next run only now
  const c = batch("continue", ctx);
  assert.equal(c.code, 0, c.stderr);
  app = await open(ctx.db);
  assert.equal(app.runs.must("Batch", ctx.batchId).status, "completed");
  assert.ok(execs(ctx, r2)[0].at > execs(ctx, r1).at(-1).at);
  const rep = app.store.list("MorningReport").find((m) => m.batchId === ctx.batchId);
  assert.equal(rep.summary.retries, 1); assert.equal(rep.summary.needsReview, 2);
  assert.ok(rep.items[0].recovery.length >= 2); assert.ok(rep.items[0].decisions.some((d) => d.id === fresh.id && d.consumedAt));
  assert.ok(rep.items[0].risks.some((x) => /interrupted/.test(x)));
  assertCitations(app, rep);
  assert.deepEqual(app.store.verifyEvidenceIntegrity(), []);
});

test("refusal pass is independently verified: the host reports every system of record unchanged", async () => {
  const ctx = await setup(["FX-0003", "FX-0004"]);
  const [r1] = ctx.runIds, repo = ctx.app.store.get("Repository", "repo_fixture_sample");
  const p1 = runPaths(r1, { dataDir: join(ctx.db, ".."), repo, live: false });
  const child = spawn(process.execPath, [HOST, "run", "--run", r1, "--db", ctx.db, "--mode", "fixture"], { env: { ...process.env, ...ENV, NIGHTOPS_FAKE_TIRION_DELAY_MS: "60000" }, stdio: "ignore" });
  await waitFor(() => existsSync(join(p1.stateDir, "tirion-a1", "fake-started.json")));
  const exited = new Promise((r) => child.on("exit", r)); child.kill("SIGKILL"); await exited;
  host("resolve", ctx, r1);
  decide(await open(ctx.db), r1, "retry");
  const g = host("guarded", ctx, r1);
  assert.equal(g.code, 0, g.stderr);
  const chk = g.out.materialisedFailedCheckpoint;
  assert.equal(chk.from.phase, "after_superstep");
  assert.ok(chk.steps.some((x) => x.id === "develop" && /will not execute it again/.test(x.error)), "journal refused the operator-failed node");
  assert.deepEqual(chk.refusalCheck, { unchanged: ["journal", "executions", "attempts", "evidence", "workTree", "liveProcesses", "liveContainers", "containers"], changed: [], refusedByJournal: true });
  assert.equal(g.out.resumedFrom.phase, "failed");
});

test("API: batch create/validate, detail with operator actions, start via runner launcher, report endpoints", async () => {
  const db = join(BASE, `api${++n}`, "nightops.db");
  const app = await open(db);
  const launched = [];
  const { server } = createApi(app, { launchBatch: (phase, id) => { launched.push([phase, id]); return { pid: 1 }; } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await post("/api/batches", { repositoryId: "repo_fixture_sample", issueKeys: ["FX-0003"], actor: ACTOR })).status, 409, "minimum 2");
    assert.equal((await post("/api/batches", { repositoryId: "repo_fixture_sample", issueKeys: ["FX-0001", "FX-0002", "FX-0003", "FX-0004"], actor: ACTOR })).status, 409, "maximum 3");
    const c = await post("/api/batches", { repositoryId: "repo_fixture_sample", issueKeys: ["FX-0003", "FX-0004"], actor: ACTOR, rationale: "night" });
    assert.equal(c.status, 201); assert.equal(c.body.runIds.length, 2);
    const d = await get(`/api/batches/${c.body.id}`);
    assert.equal(d.body.status, "queued"); assert.equal(d.body.current, d.body.runIds[0]); assert.equal(d.body.runs.length, 2);
    assert.equal((await get("/api/batches")).body.count, 1);
    const s = await post(`/api/batches/${c.body.id}/start`, {});
    assert.equal(s.body.phase, "start"); assert.deepEqual(launched, [["start", c.body.id]]);
    assert.equal((await get(`/api/batches/${c.body.id}/report`)).status, 404);
    const rep = await post(`/api/batches/${c.body.id}/report`, {});
    assert.equal(rep.body.batchId, c.body.id); assert.equal(rep.body.summary.processed, 0, "queued runs are not reported as processed");
    assert.equal((await get(`/api/batches/${c.body.id}/report`)).body.id, rep.body.id);
    assert.equal((await get("/api/reports")).body.count, 1, "batch reports appear in the existing reports list");
  } finally { server.close(); }
});
