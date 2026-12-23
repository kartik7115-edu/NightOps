// M1-D: human review decisions through the API (server-side operator label), their safeguards, reports and Sonar error responses.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createApi, operatorLabelFrom } from "../src/api/server.js";
import { fixtureApp, obs, containerEv, runningRun, ACTOR } from "./helpers.js";
import { build } from "../src/main.js";
import { Store } from "../src/persistence/db.js";
import { NightOps } from "../src/services/app.js";
import { SonarQubeHttpAdapter } from "../src/adapters/sonarqube.js";
import { DryRunGitHubAdapter } from "../src/adapters/github.js";
import { MarkdownReportRenderer } from "../src/adapters/report.js";
import { FakeDockerAdapter, FakeTirionAdapter } from "../src/adapters/fixtures/index.js";
import { S, FIX, PR } from "../src/domain/states.js";

const ROOT = resolve(import.meta.dirname, "..");
const HOST = join(ROOT, "src", "workflow", "host.js"), BATCH = join(ROOT, "src", "workflow", "batch.js");
const BASE = join(ROOT, "data", `test-review-${process.pid}`);
const opened = [];
after(() => { for (const a of opened) { try { a.store.db.close(); } catch {} } rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const LABEL = "night-desk (operator)";
const TOKEN = "squ_" + "a1b2c3d4".repeat(5);

async function serve(app, o = {}) {
  const { server } = createApi(app, { operatorLabel: LABEL, ...o });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, headers: r.headers, body: await r.json() }; };
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
  return { server, post, get };
}
/** Drive a run to needs_review through the RunService (tests passed in a container, optional Sonar confirmation, dry-run PR). */
async function reviewable(app, R, repoId, issueKey, { verify = true } = {}) {
  const { run, stage, att } = runningRun(R, repoId, issueKey);
  R.advanceFix(run.id, FIX.GENERATED, [obs(R, run.id, "attempt", att.id, "diff", { changedFiles: ["src/money.js"] })], ACTOR);
  const ce = containerEv(R, run.id, att.id);
  R.transition("attempt", att.id, S.SUCCEEDED, [ce], ACTOR);
  R.transition("stage", stage.id, S.RUNNING, [obs(R, run.id, "stage", stage.id)], ACTOR); R.transition("stage", stage.id, S.SUCCEEDED, [ce], ACTOR);
  const { evidence: te } = R.recordTestResult(run.id, att.id, ce, { total: 3, passed: 3, failed: 0 }, ACTOR);
  R.advanceFix(run.id, FIX.TESTS_PASSED, [te.id], ACTOR);
  if (verify) { const { evidence: se } = await app.verifyWithSonar(run.id, ACTOR, { runProjectKey: "p-run", version: "v1" }); R.advanceFix(run.id, FIX.SONAR_VERIFIED, [se.id], ACTOR); }
  const pr = verify ? R.proposePullRequest(run.id, { title: "fix", body: "b", branch: `nightops/${issueKey}` }) : null;
  R.transition("run", run.id, S.NEEDS_REVIEW, [te.id], ACTOR);
  return { run, att, pr };
}
const node = (script, args, env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, NIGHTOPS_REANALYSIS_POLL_MS: "20", NIGHTOPS_REANALYSIS_WAIT_SEC: "5", ...env }, timeout: 300000 });
  return { code: r.status, out: r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).at(-1), stderr: r.stderr };
};
const execs = (db, runId) => { const f = join(db, "..", "runs", runId, "executions.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).step) : []; };

test("approve and reject: evidence-backed transitions, server-side actor (client actor ignored), PR stays dry-run", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const a = await reviewable(app, R, repoId, "FX-0003"), b = await reviewable(app, R, repoId, "FX-0001");
  const { server, post } = await serve(app);
  try {
    const ok = await post(`/api/runs/${a.run.id}/decisions`, { decision: "approve", reason: "lgtm", actor: "ceo@example.com" });
    assert.equal(ok.status, 200); assert.equal(ok.body.applied.status, S.SUCCEEDED); assert.equal(ok.body.run.fixStatus, FIX.HUMAN_APPROVED);
    assert.equal(ok.body.actor, LABEL); assert.equal(ok.body.authenticated, false); assert.equal(ok.body.clientActorIgnored, true);
    assert.equal(store.get("HumanDecision", ok.body.decision.id).actor, LABEL, "persisted actor is the configured label");
    assert.equal(store.getEvidence(ok.body.evidenceId).recordedBy, LABEL);
    assert.ok(!JSON.stringify(store.evidenceFor({ runId: a.run.id })).includes("ceo@example.com"), "client identity never persisted");
    // PR: approval for creation, then dry-run creation creates nothing
    const pa = await post(`/api/runs/${a.run.id}/decisions`, { subjectType: "pr", subjectId: a.pr.id, decision: "approve", reason: "ok" });
    assert.equal(pa.body.applied.status, PR.APPROVED_FOR_CREATION);
    const cr = await post(`/api/pull-requests/${a.pr.id}/create`, {});
    assert.equal(cr.body.created, false); assert.equal(cr.body.dryRun, true); assert.equal(store.get("PullRequest", a.pr.id).status, PR.APPROVED_FOR_CREATION);
    const no = await post(`/api/runs/${b.run.id}/decisions`, { decision: "reject", reason: "wrong approach" });
    assert.equal(no.body.run.status, S.FAILED); assert.equal(no.body.run.fixStatus, FIX.REJECTED);
    assert.equal(store.get("PullRequest", b.pr.id).status, PR.REJECTED, "open proposal closed with the rejection");
    assert.deepEqual(store.verifyEvidenceIntegrity(), []);
    assert.ok(R.runDetail(b.run.id).transitions.every((t) => t.evidenceIds.length));
  } finally { server.close(); }
});

test("request_changes: persisted, nothing executed, attempts/evidence kept; unblock refused; explicit retry creates a queued follow-up run", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const a = await reviewable(app, R, repoId, "FX-0003");
  const evBefore = store.evidenceFor({ runId: a.run.id }).map((e) => e.id), attBefore = store.list("ExecutionAttempt", { runId: a.run.id });
  const { server, post, get } = await serve(app);
  try {
    const rc = await post(`/api/runs/${a.run.id}/decisions`, { decision: "request_changes", reason: "use Number.isNaN and add a test" });
    assert.equal(rc.status, 200); assert.equal(rc.body.run.status, S.BLOCKED); assert.equal(rc.body.run.changesRequested, true); assert.equal(rc.body.pendingForHost, false);
    const d = store.get("HumanDecision", rc.body.decision.id);
    assert.equal(d.decision, "request_changes"); assert.equal(d.reason, "use Number.isNaN and add a test"); assert.match(d.createdAt, /^\d{4}-/);
    assert.deepEqual(store.list("ExecutionAttempt", { runId: a.run.id }), attBefore, "no attempt created or changed");
    assert.deepEqual(store.evidenceFor({ runId: a.run.id }).map((e) => e.id).slice(0, evBefore.length), evBefore, "evidence preserved");
    assert.equal(store.get("PullRequest", a.pr.id).status, PR.REJECTED); assert.equal(store.get("Run", a.run.id).fixStatus, FIX.SONAR_VERIFIED, "ladder evidence unchanged");
    assert.deepEqual((await get("/api/review-queue")).body.items.find((i) => i.runId === a.run.id).requiredDecision, ["retry", "reject", "cancel", "hold"]);
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { decision: "unblock", reason: "x" })).status, 409);
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { decision: "approve", reason: "x" })).status, 409);
    const rt = await post(`/api/runs/${a.run.id}/decisions`, { decision: "retry", reason: "apply the requested change" });
    assert.equal(rt.status, 200); assert.equal(rt.body.run.status, S.CANCELLED); assert.ok(rt.body.followUpRun);
    const f = store.get("Run", rt.body.followUpRun.id);
    assert.equal(f.status, S.QUEUED); assert.equal(f.previousRunId, a.run.id); assert.equal(f.retryDecisionId, rt.body.decision.id); assert.equal(f.issueKey, "FX-0003");
    assert.equal(store.list("ExecutionAttempt", { runId: f.id }).length, 0, "retry decision executes nothing by itself");
    assert.ok(store.get("HumanDecision", rt.body.decision.id).consumedAt, "single-use");
    assert.equal(store.get("Run", a.run.id).supersededByRunId, f.id);
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { decision: "retry", reason: "again" })).status, 409, "superseded run takes no more decisions");
  } finally { server.close(); }
});

test("real Omega host: request_changes blocks thread continuation; follow-up run executes only when explicitly started", async () => {
  const db = join(BASE, "rc", "nightops.db");
  const app = await build({ mode: "fixture", db }); opened.push(app);
  const run = app.runs.createRun({ repositoryId: "repo_fixture_sample", issueKey: "FX-0003", actor: ACTOR });
  assert.equal(node(HOST, ["run", "--run", run.id, "--db", db, "--mode", "fixture"]).code, 0);
  const { server, post } = await serve(app);
  try {
    assert.equal((await post(`/api/runs/${run.id}/decisions`, { decision: "request_changes", reason: "add a guard", expectedStatus: "needs_review" })).status, 200);
    const g = node(HOST, ["guarded", "--run", run.id, "--db", db, "--mode", "fixture"]);
    assert.equal(g.code, 5); assert.match(g.out.guard, /changes were requested/);
    assert.equal(execs(db, run.id).length, 7, "nothing re-executed on the reviewed run");
    const rt = await post(`/api/runs/${run.id}/decisions`, { decision: "retry", reason: "go" });
    const f = rt.body.followUpRun.id;
    assert.equal(execs(db, f).length, 0);
    const h = node(HOST, ["run", "--run", f, "--db", db, "--mode", "fixture"]);
    assert.equal(h.code, 0, h.stderr);
    const app2 = await build({ mode: "fixture", db }); opened.push(app2);
    assert.equal(app2.store.get("Run", f).status, S.NEEDS_REVIEW);
    assert.equal(execs(db, run.id).length, 7, "original run untouched");
    assert.equal(app2.store.list("ExecutionAttempt", { runId: f }).filter((a) => a.executor === "tirion").length, 1, "the retry is a separate attempt on the follow-up run");
  } finally { server.close(); }
});

test("hold: blocks host run, guarded and batch; voids pending decisions; resume releases without executing", async () => {
  const db = join(BASE, "hold", "nightops.db");
  const app = await build({ mode: "fixture", db }); opened.push(app);
  const b = app.batches.create({ repositoryId: "repo_fixture_sample", issueKeys: ["FX-0003", "FX-0004"], actor: ACTOR });
  const [r1] = b.runIds;
  const { server, post, get } = await serve(app);
  try {
    const h = await post(`/api/runs/${r1}/decisions`, { decision: "hold", reason: "wait for the release freeze" });
    assert.equal(h.body.run.held, true); assert.equal(h.body.applied, null, "no state transition");
    assert.equal((await post(`/api/runs/${r1}/decisions`, { decision: "hold", reason: "again" })).status, 409);
    assert.equal((await post(`/api/runs/${r1}/decisions`, { decision: "approve", reason: "x" })).status, 409, "only resume/retry/cancel while held");
    const hr = node(HOST, ["run", "--run", r1, "--db", db, "--mode", "fixture"]);
    assert.equal(hr.code, 4); assert.match(hr.out.guard, /on hold/); assert.equal(execs(db, r1).length, 0);
    const br = node(BATCH, ["start", "--batch", b.id, "--db", db, "--mode", "fixture"]);
    assert.equal(br.code, 10); assert.match(br.out.paused, /on hold/); assert.equal(execs(db, b.runIds[1]).length, 0, "batch did not skip ahead");
    assert.equal((await get(`/api/batches/${b.id}`)).body.runs[0].operatorActions[0].kind, "held");
    const rs = await post(`/api/runs/${r1}/decisions`, { decision: "resume", reason: "freeze over" });
    assert.equal(rs.body.run.held, false); assert.equal(rs.body.pendingForHost, false); assert.equal(execs(db, r1).length, 0, "resume executes nothing");
    const bc = node(BATCH, ["continue", "--batch", b.id, "--db", db, "--mode", "fixture"]);
    assert.equal(bc.code, 0, bc.stderr);
    assert.equal(execs(db, r1).length, 7);
  } finally { server.close(); }
});

test("hold on an interrupted run voids an earlier retry; a later resume is only made available to the guarded host, with no transition", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const { run, att } = runningRun(R, repoId, "FX-0002");
  const o = obs(R, run.id, "run", run.id, "interrupted");
  R.reconcileAttempt(att.id, { effectLive: false, resultFile: null, containers: [] }, ACTOR);
  R.transition("run", run.id, S.INDETERMINATE, [o, R.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "reconciliation", source: "t", summary: "reconciled", payload: {}, recordedBy: ACTOR }).id], ACTOR);
  const { server, post } = await serve(app);
  try {
    const rt = await post(`/api/runs/${run.id}/decisions`, { decision: "retry", reason: "flaky" });
    assert.equal(rt.body.pendingForHost, true); assert.match(rt.body.next, /guarded/);
    await post(`/api/runs/${run.id}/decisions`, { decision: "hold", reason: "investigate first" });
    const old = store.get("HumanDecision", rt.body.decision.id);
    assert.match(old.consumedBy, /voided by later hold/, "stale retry can never be used");
    assert.equal(R.pendingDecision(run.id, ["retry", "resume", "unblock"]), null);
    const rs = await post(`/api/runs/${run.id}/decisions`, { decision: "resume", reason: "checked" });
    assert.equal(rs.body.pendingForHost, true, "resume on an indeterminate run is only made available to the guarded host (replay-only)");
    assert.equal(store.get("Run", run.id).status, S.INDETERMINATE, "no transition by the API");
  } finally { server.close(); }
});

test("invalid and stale decisions are refused and leave no record", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const a = await reviewable(app, R, repoId, "FX-0003");
  const q = R.createRun({ repositoryId: repoId, issueKey: "FX-0002", actor: ACTOR });
  const { server, post } = await serve(app);
  const count = () => store.list("HumanDecision").length;
  try {
    const n0 = count();
    assert.equal((await post(`/api/runs/${q.id}/decisions`, { decision: "approve", reason: "x" })).status, 409);
    assert.equal((await post(`/api/runs/${q.id}/decisions`, { decision: "resume", reason: "x" })).status, 409, "resume needs an interrupted or held run");
    assert.equal((await post(`/api/runs/${q.id}/decisions`, { decision: "merge", reason: "x" })).status, 409);
    assert.equal((await post(`/api/runs/${q.id}/decisions`, { decision: "approve" })).status, 400, "reason required");
    const stale = await post(`/api/runs/${a.run.id}/decisions`, { decision: "approve", reason: "x", expectedStatus: "blocked" });
    assert.equal(stale.status, 409); assert.match(stale.body.error.message, /stale decision/);
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { subjectType: "pr", subjectId: a.pr.id, decision: "approve", reason: "x", expectedStatus: "rejected" })).status, 409);
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { subjectType: "pr", subjectId: a.pr.id, decision: "merge", reason: "x" })).status, 400);
    assert.equal(count(), n0, "no decision recorded for refused requests");
    await post(`/api/runs/${a.run.id}/decisions`, { decision: "approve", reason: "ok" });
    assert.equal((await post(`/api/runs/${a.run.id}/decisions`, { decision: "reject", reason: "late" })).status, 409, "terminal run");
  } finally { server.close(); }
});

test("operator label: configured server-side, validated, never taken from the client", async () => {
  assert.equal(operatorLabelFrom("night-desk (operator)"), "night-desk (operator)");
  assert.equal(operatorLabelFrom("<script>"), "local operator (unauthenticated)");
  assert.equal(operatorLabelFrom(undefined), "local operator (unauthenticated)");
  const { app, store } = await fixtureApp();
  const { server, post } = await serve(app, { operatorLabel: undefined });
  try {
    const r = await post("/api/runs", { repositoryId: "repo_fixture_sample", issueKey: "FX-0002", actor: "attacker" });
    assert.equal(r.status, 201);
    assert.ok(store.evidenceFor({ runId: r.body.id }).every((e) => e.recordedBy !== "attacker"));
  } finally { server.close(); }
});

test("Morning Report: decisions appear in a NEW report; the earlier report record is unchanged", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const a = await reviewable(app, R, repoId, "FX-0003"), b = await reviewable(app, R, repoId, "FX-0001", { verify: false });
  const batch = store.insert("Batch", { id: "bat_test0001", repositoryId: repoId, issueKeys: ["FX-0003", "FX-0001"], runIds: [a.run.id, b.run.id], status: "completed",
    origin: "fixture", rationale: "t", createdBy: ACTOR, createdAt: new Date().toISOString(), events: [] });
  const r1 = app.batches.generateReport(batch.id);
  const snapshot = JSON.stringify(store.get("MorningReport", r1.id));
  const { server, post, get } = await serve(app);
  try {
    await post(`/api/runs/${a.run.id}/decisions`, { decision: "approve", reason: "ship it" });
    await post(`/api/runs/${b.run.id}/decisions`, { decision: "request_changes", reason: "needs a test" });
    const r2 = (await post(`/api/batches/${batch.id}/report`, {})).body;
    assert.notEqual(r2.id, r1.id); assert.equal(r2.previousReportId, r1.id);
    assert.equal(JSON.stringify(store.get("MorningReport", r1.id)), snapshot, "historical report untouched");
    assert.equal(r1.items[0].status, S.NEEDS_REVIEW); assert.equal(r2.items[0].status, S.SUCCEEDED); assert.equal(r2.items[0].ladder.humanApproved.value, true);
    assert.equal(r2.items[1].review.changesRequested, true); assert.equal(r2.items[1].requiredActions[0].kind, "changes_requested");
    assert.ok(r2.items[0].decisions.some((d) => d.decision === "approve" && d.actor === LABEL));
    assert.match(r2.markdown, /\*human\* approve by night-desk \(operator\): ship it/); assert.match(r2.markdown, /Changes requested/); assert.match(r2.markdown, /supersedes/);
    assert.equal((await get(`/api/batches/${batch.id}/report`)).body.id, r2.id, "latest report served");
    assert.equal((await get(`/api/reports/${r1.id}`)).body.id, r1.id, "earlier report still retrievable");
  } finally { server.close(); }
});

test("SonarQube errors: 503/502 with stable codes, fixed messages, no token/URL leakage", async () => {
  const mk = (fetchImpl) => {
    const app = new NightOps({ store: new Store(":memory:"), mode: "fixture", adapters: { sonar: new SonarQubeHttpAdapter({ baseUrl: "http://127.0.0.1:9000", token: TOKEN, repositoryId: "repo_x", fetchImpl, maxRetries: 0, sleep: async () => {} }),
      tirion: new FakeTirionAdapter(), docker: new FakeDockerAdapter(), github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() } });
    app.addRepository({ id: "repo_x", name: "x", provider: "local", defaultBranch: "main", sonarProjectKey: "k", language: "javascript", origin: "fixture", createdAt: "2026-12-22T00:00:00.000Z" });
    return app;
  };
  const res = (status, body = "{}") => async () => new Response(body, { status, headers: { "Content-Type": "application/json" } });
  const cases = [
    [async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }, 503, "sonar_unavailable"],
    [res(429), 503, "sonar_rate_limited"], [res(503), 503, "sonar_unavailable"], [res(401), 502, "sonar_auth"], [res(403), 502, "sonar_forbidden"],
    [res(200, "<html>login</html>"), 502, "sonar_malformed"], [res(500), 502, "sonar_http"],
  ];
  for (const [f, status, code] of cases) {
    const { server, post, get } = await serve(mk(f));
    try {
      const r = await post("/api/repositories/repo_x/sync-issues", {});
      assert.equal(r.status, status, code); assert.equal(r.body.error.code, code); assert.equal(r.body.error.upstream, "sonarqube");
      const text = JSON.stringify(r.body);
      assert.ok(!text.includes(TOKEN) && !text.includes("127.0.0.1:9000") && !text.includes("/api/issues"), "no credential, URL or path in the response");
      if (status === 503) assert.equal(r.headers.get("retry-after"), "30");
      if (code === "sonar_unavailable") {
        const src = (await get("/api/source")).body.sonar;
        if (!src.reachable) { assert.equal(src.error.code, "sonar_unavailable"); assert.ok(!JSON.stringify(src).includes("127.0.0.1:9000/")); }
      }
    } finally { server.close(); }
  }
});
