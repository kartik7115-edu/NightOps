// Workflow integration: the REAL Omega host (src/workflow/host.js) in child processes, with fixture adapters
// (no model, no container). Covers the D5 guarded-recovery rules end to end through the RunService.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "../src/main.js";
import { runPaths } from "../src/workflow/context.js";
import { S, FIX, PR } from "../src/domain/states.js";

const ROOT = resolve(import.meta.dirname, "..");
const HOST = join(ROOT, "src", "workflow", "host.js");
const BASE = join(ROOT, "data", `test-workflow-${process.pid}`);
const opened = [];
after(() => { for (const a of opened) { try { a.store.db.close(); } catch {} } rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const ACTOR = "test-operator";
let n = 0;

async function setup(issueKey) {
  const db = join(BASE, `w${++n}`, "nightops.db");
  const app = await build({ mode: "fixture", db }); opened.push(app);
  const run = app.runs.createRun({ repositoryId: "repo_fixture_sample", issueKey, actor: ACTOR });
  const repo = app.store.get("Repository", run.repositoryId);
  return { app, db, runId: run.id, paths: runPaths(run.id, { dataDir: join(BASE, `w${n}`), repo, live: false }) };
}
const ENV_CLEAN = { NIGHTOPS_REANALYSIS_POLL_MS: "20", NIGHTOPS_REANALYSIS_WAIT_SEC: "5" };
function host(phase, { db, runId }, env = {}) {
  const r = spawnSync(process.execPath, [HOST, phase, "--run", runId, "--db", db, "--mode", "fixture"], { encoding: "utf8", env: { ...process.env, ...ENV_CLEAN, ...env }, timeout: 120000 });
  const last = r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).at(-1);
  return { code: r.status, out: last ? JSON.parse(last) : null, stderr: r.stderr };
}
const fresh = async (db) => { const a = await build({ mode: "fixture", db }); opened.push(a); return a; }; // a new reader sees the host's committed writes
const decide = (app, runId, decision) => app.runs.decide(runId, { subjectType: "run", subjectId: runId, decision, actor: ACTOR, reason: `test ${decision}` }).decision;
const executions = (db, runId) => { const f = join(db, "..", "runs", runId, "executions.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).step) : []; };
async function waitFor(f, ms = 30000) { const t = Date.now(); while (!existsSync(f)) { if (Date.now() - t > ms) throw new Error(`timeout waiting for ${f}`); await new Promise((r) => setTimeout(r, 100)); } }
async function startAndKill(ctx) {
  const child = spawn(process.execPath, [HOST, "run", "--run", ctx.runId, "--db", ctx.db, "--mode", "fixture"], { env: { ...process.env, ...ENV_CLEAN, NIGHTOPS_FAKE_TIRION_DELAY_MS: "60000" }, stdio: "ignore" });
  await waitFor(join(ctx.paths.stateDir, "tirion-a1", "fake-started.json"));
  const exited = new Promise((r) => child.on("exit", r));
  child.kill("SIGKILL"); await exited; // abrupt: no cleanup code runs in the host
  return child;
}

test("happy path: Omega executes every stage once; tested + SonarQube-confirmed fix -> dry-run PR proposal -> needs_review", async () => {
  const ctx = await setup("FX-0003");
  const r = host("run", ctx);
  assert.equal(r.code, 0, r.stderr); assert.equal(r.out.status, "succeeded"); assert.equal(r.out.journalSource, "default");
  assert.deepEqual(executions(ctx.db, ctx.runId), ["investigate", "plan", "develop", "test", "reanalysis", "verify", "pull_request"]);
  const app = await fresh(ctx.db), d = app.runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.NEEDS_REVIEW); assert.equal(d.run.fixStatus, FIX.SONAR_VERIFIED);
  assert.deepEqual(Object.fromEntries(Object.entries(d.verificationLadder).map(([k, v]) => [k, v.value])),
    { aiGenerated: true, containerExecuted: true, testsPassed: true, sonarConfirmed: true, humanApproved: false });
  assert.equal(d.investigations[0].method, "deterministic"); assert.deepEqual(d.plans[0].allowedFiles, ["src/money.js"]);
  const diff = d.evidence.find((e) => e.payload?.event === "observed_diff");
  assert.deepEqual(diff.payload.changedFiles, ["src/money.js"]); assert.match(diff.payload.patch, /Number\.isNaN/);
  assert.equal(d.pullRequests.length, 1); assert.equal(d.pullRequests[0].status, PR.PROPOSED); assert.match(d.pullRequests[0].body, /7\/7 passed/);
  assert.ok(d.evidence.every((e) => e.origin === "fixture"), "fixture run evidence is labelled fixture");
  assert.ok(d.transitions.every((t) => t.evidenceIds.length >= 1), "every transition cites evidence");
  assert.deepEqual(app.store.verifyEvidenceIntegrity(), []);
  // the source tree is never modified; the working copy is a separate copy
  assert.match(readFileSync(join(ROOT, "fixtures", "repos", "sample-service", "src", "money.js"), "utf8"), /percent !== percent/);
  // the dry-run adapter never creates a PR, even after approval
  const { evidence: pa } = app.runs.decide(ctx.runId, { subjectType: "pr", subjectId: d.pullRequests[0].id, decision: "approve", actor: ACTOR, reason: "ok" });
  app.runs.transition("pr", d.pullRequests[0].id, PR.APPROVED_FOR_CREATION, [pa.id], ACTOR);
  const c = await app.createPullRequest(d.pullRequests[0].id, ACTOR);
  assert.equal(c.created, false); assert.equal(c.dryRun, true);
  // the same thread is never started twice
  const again = host("run", ctx);
  assert.equal(again.code, 4); assert.match(again.out.guard, /REFUSED/);
  const j = host("journal", ctx);
  assert.equal(j.out.uniqueKeys, true); assert.equal(j.out.records, 7); assert.equal(j.out.durableRecords, 1);
});

test("SonarQube does not confirm the fix: tests pass but no PR is proposed; fix stays tests_passed", async () => {
  const ctx = await setup("FX-0004");
  assert.equal(host("run", ctx).code, 0);
  const d = (await fresh(ctx.db)).runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.NEEDS_REVIEW); assert.equal(d.run.fixStatus, FIX.TESTS_PASSED);
  assert.equal(d.pullRequests.length, 0); assert.equal(d.verificationLadder.sonarConfirmed.value, false);
  assert.equal(d.verifications[0].issueResolved, false);
});

test("developer failure -> blocked; continuation only with a single-use human retry decision", async () => {
  const ctx = await setup("FX-0001");
  const r = host("run", ctx, { NIGHTOPS_FAKE_TIRION_EXIT: "1" });
  assert.equal(r.out.status, "failed");
  let app = await fresh(ctx.db);
  assert.equal(app.store.get("Run", ctx.runId).status, S.BLOCKED);
  assert.equal(app.store.list("ExecutionAttempt", { runId: ctx.runId })[0].status, S.FAILED);
  const refused = host("guarded", ctx);
  assert.equal(refused.code, 5); assert.match(refused.out.guard, /no unconsumed human decision/);
  const dec = decide(app, ctx.runId, "retry");
  const g = host("guarded", ctx);
  assert.equal(g.code, 0, g.stderr); assert.equal(g.out.decision, "retry"); assert.equal(g.out.resumedFrom.phase, "failed");
  app = await fresh(ctx.db);
  const d = app.runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.NEEDS_REVIEW); assert.equal(d.run.fixStatus, FIX.SONAR_VERIFIED);
  const dev = d.attempts.filter((a) => a.executor === "tirion").sort((a, b) => a.attemptNo - b.attemptNo);
  assert.deepEqual(dev.map((a) => a.status), [S.FAILED, S.SUCCEEDED]); assert.equal(dev[1].retryDecisionId, dec.id);
  assert.ok(app.store.get("HumanDecision", dec.id).consumedAt, "decision consumed");
  assert.equal(host("guarded", ctx).code, 5, "finished run is never continued");
});

test("tests fail in the (fake) hardened container -> run failed, fix stays generated, no continuation", async () => {
  const ctx = await setup("FX-0003");
  host("run", ctx, { NIGHTOPS_FAKE_TEST_FAIL: "1" });
  const app = await fresh(ctx.db), run = app.store.get("Run", ctx.runId);
  assert.equal(run.status, S.FAILED); assert.equal(run.fixStatus, FIX.GENERATED);
  assert.equal(app.store.list("TestResult", { runId: ctx.runId })[0].passedAll, false);
  assert.equal(app.store.list("PullRequest", { runId: ctx.runId }).length, 0);
  decide(app, ctx.runId, "retry");
  assert.equal(host("guarded", ctx).code, 5);
});

test("developer edits outside the plan (a test file) -> run failed with the violation recorded; never tested", async () => {
  const ctx = await setup("FX-0005");
  host("run", ctx);
  const d = (await fresh(ctx.db)).runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.FAILED); assert.match(d.run.statusReason, /outside the plan/);
  const diff = d.evidence.find((e) => e.payload?.event === "observed_diff");
  assert.ok(diff.payload.violations.some((f) => f.startsWith("test/")));
  assert.equal(d.testResults.length, 0); assert.equal(d.run.fixStatus, FIX.NONE);
});

test("interrupted host (killed mid-develop): guarded refused until resolve; resolve holds (no result) -> retry runs a NEW attempt", async () => {
  const ctx = await setup("FX-0003");
  await startAndKill(ctx);
  let g = host("guarded", ctx);
  assert.equal(g.code, 5); assert.match(g.out.guard, /started \(indeterminate\) records/);
  const res = host("resolve", ctx);
  assert.equal(res.code, 0, res.stderr);
  assert.ok(res.out.actions.some((a) => a.decision === "hold" && a.attempt === S.FAILED));
  assert.ok(res.out.actions.some((a) => a.journal === "develop" && /failed/.test(a.action)));
  let app = await fresh(ctx.db);
  assert.equal(app.store.get("Run", ctx.runId).status, S.INDETERMINATE);
  assert.equal(host("guarded", ctx).code, 5, "no decision yet");
  decide(app, ctx.runId, "resume");
  g = host("guarded", ctx);
  assert.notEqual(g.code, 0, "resume cannot re-run an attempt whose outcome is unknown");
  app = await fresh(ctx.db);
  assert.notEqual(app.store.get("Run", ctx.runId).status, S.NEEDS_REVIEW);
});

test("interrupted host, then retry: Omega refuses the failed node without executing it; continuation from the failed checkpoint", async () => {
  const ctx = await setup("FX-0003");
  await startAndKill(ctx);
  host("resolve", ctx);
  const app = await fresh(ctx.db);
  decide(app, ctx.runId, "retry");
  const before = executions(ctx.db, ctx.runId);
  const g = host("guarded", ctx);
  assert.equal(g.code, 0, g.stderr);
  assert.equal(g.out.materialisedFailedCheckpoint.from.phase, "after_superstep");
  assert.ok(g.out.materialisedFailedCheckpoint.steps.some((s) => s.id === "develop" && /will not execute it again/.test(s.error)));
  assert.equal(g.out.resumedFrom.phase, "failed");
  assert.deepEqual(executions(ctx.db, ctx.runId).slice(before.length), ["develop", "test", "reanalysis", "verify", "pull_request"], "develop executed exactly once more");
  const d = (await fresh(ctx.db)).runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.NEEDS_REVIEW);
  const dev = d.attempts.filter((a) => a.executor === "tirion").sort((a, b) => a.attemptNo - b.attemptNo);
  assert.deepEqual(dev.map((a) => a.status), [S.FAILED, S.SUCCEEDED]);
  assert.ok(d.evidence.some((e) => e.payload?.event === "reset_before_retry"), "attempt 2 started from the pristine base, not attempt 1's leftovers");
  assert.ok(d.transitions.some((t) => t.machine === "run" && t.from === S.INDETERMINATE && t.to === S.RUNNING));
});

test("orphan completed (result.json success): resolve replays (records, never re-runs); resume continues without a second developer run", async () => {
  const ctx = await setup("FX-0003");
  await startAndKill(ctx);
  // simulate the D5 orphan case: the developer process finished its edit and recorded success after the host died
  const f = join(ctx.paths.workDir, "src", "money.js");
  writeFileSync(f, readFileSync(f, "utf8").replace("percent !== percent", "Number.isNaN(percent)"));
  writeFileSync(join(ctx.paths.stateDir, "tirion-a1", "result.json"), JSON.stringify({ exit_code: 0, exit_classification: "success", fixture: true }));
  const res = host("resolve", ctx);
  assert.ok(res.out.actions.some((a) => a.decision === "replay" && a.attempt === S.SUCCEEDED));
  assert.ok(res.out.actions.some((a) => a.journal === "develop" && /succeeded \(replay\)/.test(a.action)));
  const app = await fresh(ctx.db);
  decide(app, ctx.runId, "resume");
  const before = executions(ctx.db, ctx.runId);
  const g = host("guarded", ctx);
  assert.equal(g.code, 0, g.stderr); assert.equal(g.out.resumedFrom.phase, "after_superstep");
  assert.ok(g.out.steps.some((s) => s.id === "develop" && s.replayed), "Omega replayed the journaled result");
  assert.ok(!executions(ctx.db, ctx.runId).slice(before.length).includes("develop"), "developer step not executed again");
  const d = (await fresh(ctx.db)).runs.runDetail(ctx.runId);
  assert.equal(d.run.status, S.NEEDS_REVIEW); assert.equal(d.run.fixStatus, FIX.SONAR_VERIFIED);
  assert.equal(d.attempts.filter((a) => a.executor === "tirion").length, 1);
});

test("resolve refuses while the host is still live", async () => {
  const ctx = await setup("FX-0003");
  const child = spawn(process.execPath, [HOST, "run", "--run", ctx.runId, "--db", ctx.db, "--mode", "fixture"], { env: { ...process.env, ...ENV_CLEAN, NIGHTOPS_FAKE_TIRION_DELAY_MS: "60000" }, stdio: "ignore" });
  try {
    await waitFor(join(ctx.paths.stateDir, "tirion-a1", "fake-started.json"));
    const r = host("resolve", ctx);
    assert.equal(r.code, 7); assert.match(r.out.resolve, /still live/); assert.ok(r.out.procs.some((p) => p.kind === "host"));
  } finally { child.kill("SIGKILL"); }
});

test("no matching SonarQube analysis -> verify blocked (fix not verified); unblock decision continues once an analysis exists", async () => {
  const ctx = await setup("FX-0003");
  host("run", ctx, { NIGHTOPS_FAKE_NO_ANALYSIS: "1", NIGHTOPS_REANALYSIS_WAIT_SEC: "0" });
  let app = await fresh(ctx.db);
  let run = app.store.get("Run", ctx.runId);
  assert.equal(run.status, S.BLOCKED); assert.equal(run.fixStatus, FIX.TESTS_PASSED); assert.match(run.statusReason, /re-analysis/);
  assert.equal(app.store.list("RunStage", { runId: ctx.runId }).find((s) => s.kind === "verify").status, S.BLOCKED);
  const req = JSON.parse(readFileSync(join(ctx.db, "..", "runs", ctx.runId, "reanalysis-request.json"), "utf8"));
  assert.equal(req.projectKey, ctx.paths.runProjectKey); assert.match(req.projectVersion, /^[0-9a-f]{64}$/);
  decide(app, ctx.runId, "unblock");
  const g = host("guarded", ctx);
  assert.equal(g.code, 0, g.stderr);
  app = await fresh(ctx.db); run = app.store.get("Run", ctx.runId);
  assert.equal(run.status, S.NEEDS_REVIEW); assert.equal(run.fixStatus, FIX.SONAR_VERIFIED);
  assert.equal(app.store.list("TestResult", { runId: ctx.runId }).length, 1, "tests were not re-run");
});
