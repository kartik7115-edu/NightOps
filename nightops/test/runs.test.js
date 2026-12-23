import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureApp, obs, containerEv, runningRun, ACTOR } from "./helpers.js";
import { S, FIX, PR } from "../src/domain/states.js";

test("createRun: queued run with all stages; duplicate active run and unapproved models refused", async () => {
  const { R, repoId, store } = await fixtureApp();
  const run = R.createRun({ repositoryId: repoId, issueKey: "FX-0002", actor: ACTOR });
  assert.equal(run.status, S.QUEUED); assert.equal(run.fixStatus, FIX.NONE); assert.equal(run.model, "gemini-3.5-flash-lite");
  assert.deepEqual(store.list("RunStage", { runId: run.id }).map((s) => s.kind), ["investigate", "plan", "develop", "test", "verify", "pull_request", "review"]);
  assert.throws(() => R.createRun({ repositoryId: repoId, issueKey: "FX-0002", actor: ACTOR }), /already has an active run/);
  assert.throws(() => R.createRun({ repositoryId: repoId, issueKey: "FX-0003", model: "gemini-4-hydrogen", actor: ACTOR }), /not approved/);
  assert.equal(R.createRun({ repositoryId: repoId, issueKey: "FX-0003", model: "gemini-3.1-flash-lite", actor: ACTOR }).model, "gemini-3.1-flash-lite");
  assert.throws(() => R.createRun({ repositoryId: repoId, issueKey: "NOPE", actor: ACTOR }), /not found/);
});

test("provenance: origins cannot mix; human_decision evidence only via decide(); transitions reference this run's evidence only", async () => {
  const { R, repoId } = await fixtureApp();
  const run = R.createRun({ repositoryId: repoId, issueKey: "FX-0002", actor: ACTOR });
  const other = R.createRun({ repositoryId: repoId, issueKey: "FX-0005", actor: ACTOR });
  assert.throws(() => R.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "system_observation", origin: "live", source: "x", summary: "x", payload: {}, recordedBy: ACTOR }), /origin live does not match/);
  assert.throws(() => R.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "human_decision", source: "x", summary: "x", payload: { decision: "approve" }, recordedBy: ACTOR }), /only created by decide/);
  const foreign = obs(R, other.id, "run", other.id);
  assert.throws(() => R.transition("run", run.id, S.RUNNING, [foreign], ACTOR), /belongs to another run/);
  assert.throws(() => R.transition("run", run.id, S.RUNNING, ["ev_missing"], ACTOR), /not found/);
  assert.throws(() => R.decide(run.id, { subjectType: "run", subjectId: run.id, decision: "approve", actor: ACTOR, reason: "" }), /actor and a reason/);
});

test("test results only from hardened container evidence; model text never becomes a test result", async () => {
  const { R, repoId } = await fixtureApp();
  const { run, att } = runningRun(R, repoId);
  const claim = R.addEvidence(run.id, { subjectType: "attempt", subjectId: att.id, kind: "ai_claim", source: "tirion", summary: "says tests pass", payload: { finalText: "all 3 tests pass" }, recordedBy: ACTOR });
  assert.throws(() => R.recordTestResult(run.id, att.id, claim.id, { total: 3, passed: 3, failed: 0 }, ACTOR), /container_execution/);
  const soft = containerEv(R, run.id, att.id, { hardened: false });
  assert.throws(() => R.recordTestResult(run.id, att.id, soft, { total: 3, passed: 3, failed: 0 }, ACTOR), /hardening/);
  const failedExit = containerEv(R, run.id, att.id, { exitCode: 1 });
  assert.equal(R.recordTestResult(run.id, att.id, failedExit, { total: 3, passed: 3, failed: 0 }, ACTOR).testResult.passedAll, false, "non-zero container exit is never a pass");
});

test("attempts: no duplicates while unsettled, retry only with a single-use human retry decision, succeeded never re-executed", async () => {
  const { R, repoId } = await fixtureApp();
  const { run, stage, att } = runningRun(R, repoId);
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion"), /unsettled attempt/);
  R.transition("attempt", att.id, S.INDETERMINATE, [obs(R, run.id, "attempt", att.id, "contact lost")], ACTOR);
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion"), /unsettled attempt/, "indeterminate blocks a new attempt");
  const rec = R.reconcileAttempt(att.id, { effectLive: false, resultFile: { exitCode: 1, classification: "failure" }, containers: [] }, ACTOR);
  assert.equal(rec.decision.action, "hold"); assert.equal(rec.attempt.status, S.FAILED);
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion"), /human 'retry' decision/);
  const { decision: approve } = R.decide(run.id, { subjectType: "attempt", subjectId: att.id, decision: "approve", actor: ACTOR, reason: "x" });
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion", { retryDecisionId: approve.id }), /human 'retry' decision/);
  const { decision: retry } = R.decide(run.id, { subjectType: "attempt", subjectId: att.id, decision: "retry", actor: ACTOR, reason: "flaky" });
  const a2 = R.createAttempt(run.id, stage.id, "tirion", { retryDecisionId: retry.id });
  assert.equal(a2.attemptNo, 2); assert.equal(a2.previousAttemptId, att.id); assert.equal(a2.idempotent, false);
  R.transition("attempt", a2.id, S.RUNNING, [obs(R, run.id, "attempt", a2.id)], ACTOR);
  R.transition("attempt", a2.id, S.SUCCEEDED, [containerEv(R, run.id, a2.id)], ACTOR);
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion", { retryDecisionId: retry.id }), /already has a succeeded attempt/);
});

test("reconciliation: wait while live (no transition), replay on recorded success (no re-execution), hold settles as failed (outcome unknown)", async () => {
  const { R, repoId, store } = await fixtureApp();
  const { run, att } = runningRun(R, repoId);
  R.transition("attempt", att.id, S.INDETERMINATE, [obs(R, run.id, "attempt", att.id)], ACTOR);
  let r = R.reconcileAttempt(att.id, { effectLive: false, resultFile: null, containers: [{ state: "running", doneStatus: null }] }, ACTOR);
  assert.equal(r.decision.action, "wait"); assert.equal(store.get("ExecutionAttempt", att.id).status, S.INDETERMINATE);
  r = R.reconcileAttempt(att.id, { effectLive: false, resultFile: { exitCode: 0, classification: "success" }, containers: [{ state: "exited", doneStatus: 0 }] }, ACTOR);
  assert.equal(r.decision.action, "replay"); assert.equal(store.get("ExecutionAttempt", att.id).status, S.SUCCEEDED);
  assert.equal(store.list("ExecutionAttempt", { runId: run.id }).length, 1, "replay created no new attempt");
  assert.throws(() => R.reconcileAttempt(att.id, { effectLive: false, resultFile: null, containers: [] }, ACTOR), /nothing to reconcile/);
  // hold: a running attempt with no result (host died) -> indeterminate -> failed; a container that exited 0 is NOT trusted without a result
  const b = runningRun(R, repoId, "FX-0002");
  r = R.reconcileAttempt(b.att.id, { effectLive: false, resultFile: null, containers: [{ state: "exited", doneStatus: 0 }] }, ACTOR);
  assert.equal(r.decision.action, "hold"); assert.equal(r.attempt.status, S.FAILED);
  assert.deepEqual(store.transitionsFor(b.run.id).filter((t) => t.machine === "attempt").map((t) => t.to), ["running", "indeterminate", "failed"]);
  assert.equal(store.evidenceFor({ runId: run.id }).filter((e) => e.kind === "reconciliation").length, 2, "every reconciliation is recorded");
});

test("single-use decisions: a retry decision authorises exactly one new attempt", async () => {
  const { R, repoId, store } = await fixtureApp();
  const { run, stage, att } = runningRun(R, repoId);
  R.transition("attempt", att.id, S.FAILED, [obs(R, run.id, "attempt", att.id, "exit 1", { processExit: 1 })], ACTOR);
  const { decision: retry } = R.decide(run.id, { subjectType: "run", subjectId: run.id, decision: "retry", actor: ACTOR, reason: "transient" });
  assert.equal(R.pendingDecision(run.id, ["retry"]).id, retry.id);
  const a2 = R.createAttempt(run.id, stage.id, "tirion", { retryDecisionId: retry.id });
  assert.ok(store.get("HumanDecision", retry.id).consumedAt, "decision consumed");
  assert.equal(R.pendingDecision(run.id, ["retry"]), null);
  R.transition("attempt", a2.id, S.RUNNING, [obs(R, run.id, "attempt", a2.id)], ACTOR);
  R.transition("attempt", a2.id, S.FAILED, [obs(R, run.id, "attempt", a2.id, "exit 1", { processExit: 1 })], ACTOR);
  assert.throws(() => R.createAttempt(run.id, stage.id, "tirion", { retryDecisionId: retry.id }), /already used/);
  assert.throws(() => R.consumeDecision(retry.id, "again"), /already used/);
});

test("evidence never stores a credential: token-shaped values are redacted before the append-only write", async () => {
  const { R, repoId, store } = await fixtureApp();
  const run = R.createRun({ repositoryId: repoId, issueKey: "FX-0002", actor: ACTOR });
  const tok = "squ_" + "ab12".repeat(10);
  const ev = R.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "system_observation", source: "t", summary: `oops ${tok}`, payload: { header: `Bearer ${tok}` }, recordedBy: ACTOR });
  const stored = store.getEvidence(ev.id);
  assert.ok(!JSON.stringify(stored).includes(tok)); assert.equal(stored.payload.secretRedacted, true);
  assert.deepEqual(store.verifyEvidenceIntegrity(), [], "redacted evidence still hashes consistently");
});

test("run cancel refused while an attempt is unreconciled", async () => {
  const { R, repoId } = await fixtureApp();
  const { run, att } = runningRun(R, repoId);
  const { evidence: cancel } = R.decide(run.id, { subjectType: "run", subjectId: run.id, decision: "cancel", actor: ACTOR, reason: "stop" });
  const recon = R.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "reconciliation", source: "t", summary: "checked", payload: {}, recordedBy: ACTOR });
  assert.throws(() => R.transition("run", run.id, S.CANCELLED, [cancel.id, recon.id], ACTOR), /not reconciled/);
  R.transition("attempt", att.id, S.CANCELLED, [R.addEvidence(run.id, { subjectType: "attempt", subjectId: att.id, kind: "reconciliation", source: "t", summary: "container gone", payload: { containers: [] }, recordedBy: ACTOR }).id], ACTOR);
  assert.equal(R.transition("run", run.id, S.CANCELLED, [cancel.id, recon.id], ACTOR).status, S.CANCELLED);
});

test("full path: generated -> tests_passed -> needs_review -> sonar_verified -> PR approval -> human approval; nothing automatic", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const { run, att } = runningRun(R, repoId);
  const claim = R.addEvidence(run.id, { subjectType: "attempt", subjectId: att.id, kind: "ai_claim", source: "tirion", summary: "fixed", payload: { finalText: "fixed" }, recordedBy: ACTOR });
  assert.throws(() => R.proposePullRequest(run.id, { title: "t", body: "b", branch: "x" }), /only proposed after tests passed/);
  assert.throws(() => R.advanceFix(run.id, FIX.GENERATED, [claim.id], ACTOR), /requires system_observation/, "the model saying it fixed something is not a generated fix");
  R.advanceFix(run.id, FIX.GENERATED, [obs(R, run.id, "attempt", att.id, "diff", { changedFiles: ["src/money.js"] })], ACTOR);
  assert.throws(() => R.advanceFix(run.id, FIX.TESTS_PASSED, [claim.id], ACTOR), /requires test_result/);
  const ce = containerEv(R, run.id, att.id);
  R.transition("attempt", att.id, S.SUCCEEDED, [ce], ACTOR);
  const { evidence: te } = R.recordTestResult(run.id, att.id, ce, { total: 3, passed: 3, failed: 0 }, ACTOR);
  R.advanceFix(run.id, FIX.TESTS_PASSED, [te.id], ACTOR);
  R.transition("run", run.id, S.NEEDS_REVIEW, [te.id], ACTOR);
  assert.equal(store.get("Run", run.id).fixStatus, FIX.TESTS_PASSED, "tests passing does not verify the fix");
  const { evidence: se } = await app.verifyWithSonar(run.id, ACTOR, { runProjectKey: "p-run", version: "v1" }); // fixture: FX-0003 resolved
  R.advanceFix(run.id, FIX.SONAR_VERIFIED, [se.id], ACTOR);
  const pr = R.proposePullRequest(run.id, { title: "fix", body: "b", branch: "nightops/fx-0003" });
  await assert.rejects(app.createPullRequest(pr.id, ACTOR), /approve/);
  const { evidence: pa } = R.decide(run.id, { subjectType: "pr", subjectId: pr.id, decision: "approve", actor: ACTOR, reason: "ok" });
  R.transition("pr", pr.id, PR.APPROVED_FOR_CREATION, [pa.id], ACTOR);
  const created = await app.createPullRequest(pr.id, ACTOR);
  assert.equal(created.created, false); assert.equal(created.dryRun, true);
  assert.equal(store.get("PullRequest", pr.id).status, PR.APPROVED_FOR_CREATION, "dry-run never marks a PR created");
  const { evidence: ra } = R.decide(run.id, { subjectType: "run", subjectId: run.id, decision: "approve", actor: ACTOR, reason: "lgtm" });
  R.transition("run", run.id, S.SUCCEEDED, [ra.id], ACTOR);
  R.advanceFix(run.id, FIX.HUMAN_APPROVED, [ra.id], ACTOR);
  const d = R.runDetail(run.id);
  assert.equal(d.run.status, S.SUCCEEDED); assert.equal(d.run.fixStatus, FIX.HUMAN_APPROVED);
  assert.ok(d.transitions.every((t) => t.evidenceIds.length >= 1), "every transition cites evidence");
  assert.ok(d.evidence.find((e) => e.kind === "ai_claim").trust.startsWith("claim"));
});

test("sonar verification that does not resolve the issue cannot verify the fix", async () => {
  const { app, R, repoId, store } = await fixtureApp();
  const { run, att } = runningRun(R, repoId, "FX-0004"); // fixture: not resolved
  R.advanceFix(run.id, FIX.GENERATED, [obs(R, run.id, "attempt", att.id, "diff", { changedFiles: ["src/money.js"] })], ACTOR);
  const ce = containerEv(R, run.id, att.id);
  const { evidence: te } = R.recordTestResult(run.id, att.id, ce, { total: 3, passed: 3, failed: 0 }, ACTOR);
  R.advanceFix(run.id, FIX.TESTS_PASSED, [te.id], ACTOR);
  const { evidence: se } = await app.verifyWithSonar(run.id, ACTOR, { runProjectKey: "p-run", version: "v1" });
  assert.throws(() => R.advanceFix(run.id, FIX.SONAR_VERIFIED, [se.id], ACTOR), /requires sonar_verification/);
  assert.equal(store.get("Run", run.id).fixStatus, FIX.TESTS_PASSED);
});
