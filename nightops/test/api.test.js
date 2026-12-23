import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api/server.js";
import { fixtureApp, ACTOR } from "./helpers.js";
import { seedDemo } from "../fixtures/demo.js";

let base, server, app;
before(async () => {
  ({ app } = await fixtureApp());
  await seedDemo(app);
  ({ server } = createApi(app, { allowedOrigins: ["http://localhost:5173"] }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (p, h = {}) => { const r = await fetch(base + p, { headers: h }); return { status: r.status, headers: r.headers, body: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() }; };
const post = async (p, body, h = {}) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test("health, repositories, issues", async () => {
  const h = await get("/api/health");
  assert.equal(h.status, 200); assert.equal(h.body.mode, "fixture"); assert.equal(h.body.evidenceIntegrity.ok, true);
  const repos = await get("/api/repositories");
  assert.equal(repos.body.count, 1);
  const repo = await get(`/api/repositories/${repos.body.items[0].id}`);
  assert.equal(repo.body.issueCount, 5); assert.equal(repo.body.issuesBySeverity.MAJOR, 5);
  assert.equal((await get("/api/issues?severity=MAJOR")).body.count, 5);
  assert.equal((await get("/api/issues?type=BUG")).body.count, 3);
  const issue = await get("/api/issues/FX-0003");
  assert.equal(issue.body.rule, "javascript:S6679"); assert.equal(issue.body.origin, "fixture"); assert.equal(issue.body.runs.length, 1);
  assert.equal((await get("/api/issues/NOPE")).status, 404);
});

test("runs: list, create, detail with provenance; invalid input -> 400, conflicts -> 409", async () => {
  const list = await get("/api/runs");
  assert.equal(list.body.count, 3);
  const created = await post("/api/runs", { repositoryId: "repo_fixture_sample", issueKey: "FX-0002", actor: ACTOR, rationale: "complexity" });
  assert.equal(created.status, 201); assert.equal(created.body.status, "queued");
  assert.equal((await post("/api/runs", { repositoryId: "repo_fixture_sample", issueKey: "FX-0002", actor: ACTOR })).status, 409);
  assert.equal((await post("/api/runs", { repositoryId: "repo_fixture_sample", issueKey: "FX-0005", actor: ACTOR, model: "gemini-4-hydrogen" })).status, 409);
  assert.equal((await post("/api/runs", { repositoryId: "repo_fixture_sample" })).status, 400);
  const d = await get(`/api/runs/${list.body.items.find((r) => r.issueKey === "FX-0003").id}`);
  assert.equal(d.body.run.status, "needs_review"); assert.equal(d.body.stages.length, 7);
  assert.ok(d.body.evidence.some((e) => e.kind === "ai_claim" && e.trust.startsWith("claim")));
  assert.ok(d.body.evidence.every((e) => e.origin === "fixture"));
  assert.ok(d.body.transitions.length >= 5);
});

test("review queue and human decisions: decisions apply only valid transitions, atomically", async () => {
  const q = await get("/api/review-queue");
  assert.deepEqual(q.body.items.map((i) => i.type + ":" + i.status).sort(), ["pull_request:proposed", "run:blocked", "run:indeterminate", "run:needs_review"]);
  const ind = q.body.items.find((i) => i.status === "indeterminate");
  // approving an indeterminate run is not a valid transition: nothing (not even the decision) is recorded
  const before = (await get(`/api/runs/${ind.runId}`)).body.decisions.length;
  const bad = await post(`/api/runs/${ind.runId}/decisions`, { decision: "approve", actor: ACTOR, reason: "looks fine" });
  assert.equal(bad.status, 409);
  assert.equal((await get(`/api/runs/${ind.runId}`)).body.decisions.length, before, "rolled back");
  // retry is recorded but never acted on automatically
  const retry = await post(`/api/runs/${ind.runId}/decisions`, { decision: "retry", actor: ACTOR, reason: "reconcile then retry" });
  assert.equal(retry.status, 200); assert.equal(retry.body.applied, null);
  assert.equal((await get(`/api/runs/${ind.runId}`)).body.run.status, "indeterminate");
  // PR approval then dry-run creation
  const prItem = q.body.items.find((i) => i.type === "pull_request");
  assert.equal((await post(`/api/pull-requests/${prItem.pullRequestId}/create`, { actor: ACTOR })).status, 403, "no approval yet");
  const ap = await post(`/api/runs/${prItem.runId}/decisions`, { subjectType: "pr", subjectId: prItem.pullRequestId, decision: "approve", actor: ACTOR, reason: "ok" });
  assert.equal(ap.body.applied.status, "approved_for_creation");
  const cr = await post(`/api/pull-requests/${prItem.pullRequestId}/create`, { actor: ACTOR });
  assert.equal(cr.status, 200); assert.equal(cr.body.created, false); assert.equal(cr.body.dryRun, true);
  // human approval of the run completes it and the verified fix becomes human-approved
  const ok = await post(`/api/runs/${prItem.runId}/decisions`, { decision: "approve", actor: ACTOR, reason: "lgtm" });
  assert.equal(ok.body.applied.status, "succeeded");
  assert.equal((await get(`/api/runs/${prItem.runId}`)).body.run.fixStatus, "human_approved");
});

test("reports: generate, list, fetch JSON and Markdown", async () => {
  const r = await post("/api/reports", { periodStart: "2026-01-01T00:00:00.000Z", periodEnd: "2099-01-01T00:00:00.000Z" });
  assert.equal(r.status, 201); assert.equal(r.body.origin, "fixture"); assert.ok(r.body.summary.total >= 3);
  assert.equal((await get("/api/reports")).body.count, 1);
  const md = await get(`/api/reports/${r.body.id}?format=markdown`);
  assert.match(md.headers.get("content-type"), /text\/markdown/); assert.match(md.body, /contains fixture data/); assert.match(md.body, /Model claim \(unverified\)/);
});

test("request hygiene: CORS allow-list, cross-origin POST blocked, JSON required, unknown routes", async () => {
  assert.equal((await get("/api/health", { Origin: "http://localhost:5173" })).headers.get("access-control-allow-origin"), "http://localhost:5173");
  assert.equal((await get("/api/health", { Origin: "http://evil.example" })).headers.get("access-control-allow-origin"), null);
  assert.equal((await post("/api/reports", {}, { Origin: "http://evil.example" })).status, 403);
  const form = await fetch(base + "/api/reports", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 415);
  assert.equal((await fetch(base + "/api/runs", { method: "OPTIONS", headers: { Origin: "http://evil.example" } })).status, 403);
  assert.equal((await fetch(base + "/api/runs", { method: "OPTIONS", headers: { Origin: "http://localhost:5173" } })).status, 204);
  assert.equal((await get("/api/nope")).status, 404);
  assert.equal((await fetch(base + "/api/health", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 405);
  const big = await fetch(base + "/api/reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ x: "a".repeat(70000) }) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
});

test("M1-B endpoints: source/provenance, verification ladder, workflow view and host launch (guards enforced, nothing spawned here)", async () => {
  const { app: a2 } = await fixtureApp();
  const launched = [];
  const { server: srv2 } = createApi(a2, { launchHost: (phase, runId) => { launched.push([phase, runId]); return { pid: 4242 }; } });
  await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
  const b2 = `http://127.0.0.1:${srv2.address().port}`;
  const g = async (p) => (await fetch(b2 + p)).json();
  const p2 = async (p, body) => { const r = await fetch(b2 + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const src = await g("/api/source");
    assert.equal(src.mode, "fixture"); assert.equal(src.sonar.origin, "fixture"); assert.equal(src.sonar.reachable, true); assert.equal(src.github.dryRun, true);
    assert.deepEqual(src.repositories.map((r) => [r.origin, r.codeProvenance, r.issueCount]), [["fixture", "fixture-sample", 5]]);
    const run = (await p2("/api/runs", { repositoryId: "repo_fixture_sample", issueKey: "FX-0003", actor: ACTOR })).body;
    const detail = await g(`/api/runs/${run.id}`);
    assert.deepEqual(Object.values(detail.verificationLadder).map((v) => v.value), [false, false, false, false, false]);
    assert.equal((await p2(`/api/runs/${run.id}/workflow`, { phase: "rm -rf /" })).status, 400);
    const ok = await p2(`/api/runs/${run.id}/workflow`, { phase: "run" });
    assert.equal(ok.body.accepted, true); assert.deepEqual(launched, [["run", run.id]]);
    const wf = await g(`/api/runs/${run.id}/workflow`);
    assert.deepEqual(wf.hostRuns, []); assert.equal(wf.reanalysisRequest, null);
    assert.equal((await p2(`/api/runs/${run.id}/decisions`, { decision: "retry", reason: "flaky" })).status, 409, "nothing to retry on a queued run");
    a2.runs.transition("run", run.id, "blocked", [a2.runs.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "system_observation", source: "t", summary: "x", payload: {}, recordedBy: ACTOR }).id], ACTOR);
    await p2(`/api/runs/${run.id}/decisions`, { decision: "retry", reason: "flaky" });
    assert.equal((await g(`/api/runs/${run.id}/workflow`)).pendingDecisions[0].decision, "retry");
    assert.equal((await p2(`/api/runs/${run.id}/workflow`, { phase: "run" })).status, 409, "only queued runs are started");
    assert.equal((await p2("/api/runs/run_nope/workflow", { phase: "run" })).status, 404);
  } finally { srv2.close(); }
});
