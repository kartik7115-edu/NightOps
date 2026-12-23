import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTransition, recoveryDecision, MACHINES, LIFECYCLE_STATES, TERMINAL, S, FIX, PR, allowedNext } from "../src/domain/states.js";

const ev = (kind, payload = {}) => ({ kind, payload });
const ok = (m, f, t, e) => assert.doesNotThrow(() => assertTransition(m, f, t, e));
const bad = (m, f, t, e, re) => assert.throws(() => assertTransition(m, f, t, e), re);

test("every lifecycle state exists in run, stage and attempt machines; terminal states have no exits (a failed stage re-runs only on a human retry)", () => {
  for (const m of ["run", "stage"]) for (const s of LIFECYCLE_STATES) assert.ok(s in MACHINES[m], `${m}.${s}`);
  for (const m of ["run", "attempt"]) for (const s of TERMINAL) assert.deepEqual(allowedNext(m, s), []);
  for (const s of [S.SUCCEEDED, S.CANCELLED]) assert.deepEqual(allowedNext("stage", s), []);
  assert.deepEqual(allowedNext("stage", S.FAILED), [S.RUNNING]);
  bad("stage", S.FAILED, S.RUNNING, [ev("human_decision", { decision: "resume" })], /requires human_decision/);
  bad("stage", S.FAILED, S.RUNNING, [ev("system_observation")], /requires human_decision/);
  assertTransition("stage", S.FAILED, S.RUNNING, [ev("human_decision", { decision: "retry" })]);
  bad("run", S.INDETERMINATE, S.RUNNING, [ev("human_decision", { decision: "retry" })], /requires reconciliation/);
  bad("run", S.INDETERMINATE, S.RUNNING, [ev("reconciliation")], /requires human_decision/);
  assertTransition("run", S.INDETERMINATE, S.RUNNING, [ev("reconciliation"), ev("human_decision", { decision: "resume" })]);
});

test("fix ladder: a generated fix needs an OBSERVED working-copy change, not the model's word", () => {
  bad("fix", "none", "generated", [ev("ai_claim", { finalText: "fixed" })], /requires system_observation/);
  bad("fix", "none", "generated", [ev("system_observation", { changedFiles: [] })], /requires system_observation/);
  assertTransition("fix", "none", "generated", [ev("system_observation", { changedFiles: ["src/a.js"] })]);
  bad("attempt", S.RUNNING, S.SUCCEEDED, [ev("system_observation", { processExit: 1 })], /requires/);
  assertTransition("attempt", S.RUNNING, S.SUCCEEDED, [ev("system_observation", { processExit: 0 })]);
});

test("undefined edges are rejected", () => {
  bad("run", S.QUEUED, S.SUCCEEDED, [ev("human_decision", { decision: "approve" })], /not a valid transition/);
  bad("run", S.SUCCEEDED, S.RUNNING, [ev("system_observation")], /not a valid transition/);
  bad("run", S.FAILED, S.QUEUED, [ev("human_decision", { decision: "unblock" })], /not a valid transition/);
});

test("an AI claim alone never justifies progress", () => {
  bad("run", S.RUNNING, S.NEEDS_REVIEW, [ev("ai_claim", { finalText: "all tests pass" })], /requires test_result/);
  bad("stage", S.RUNNING, S.SUCCEEDED, [ev("ai_claim")], /AI claim alone/);
  bad("attempt", S.RUNNING, S.SUCCEEDED, [ev("ai_claim")], /requires/);
  bad("fix", FIX.GENERATED, FIX.TESTS_PASSED, [ev("ai_claim", { passedAll: true })], /requires test_result/);
});

test("needs_review requires PASSING container tests", () => {
  bad("run", S.RUNNING, S.NEEDS_REVIEW, [ev("test_result", { passedAll: false })], /requires test_result/);
  ok("run", S.RUNNING, S.NEEDS_REVIEW, [ev("test_result", { passedAll: true })]);
});

test("fix ladder: generated never jumps to verified; each rung needs its own evidence", () => {
  bad("fix", FIX.GENERATED, FIX.SONAR_VERIFIED, [ev("sonar_verification", { issueResolved: true })], /not a valid transition/);
  bad("fix", FIX.GENERATED, FIX.HUMAN_APPROVED, [ev("human_decision", { decision: "approve" })], /not a valid transition/);
  bad("fix", FIX.TESTS_PASSED, FIX.SONAR_VERIFIED, [ev("sonar_verification", { issueResolved: false })], /requires sonar_verification/);
  ok("fix", FIX.TESTS_PASSED, FIX.SONAR_VERIFIED, [ev("sonar_verification", { issueResolved: true })]);
  bad("fix", FIX.SONAR_VERIFIED, FIX.HUMAN_APPROVED, [ev("test_result", { passedAll: true })], /human_decision/);
  ok("fix", FIX.SONAR_VERIFIED, FIX.HUMAN_APPROVED, [ev("human_decision", { decision: "approve" })]);
});

test("only a human approves a run; indeterminate never returns to running automatically", () => {
  bad("run", S.NEEDS_REVIEW, S.SUCCEEDED, [ev("test_result", { passedAll: true }), ev("sonar_verification", { issueResolved: true })], /human_decision/);
  ok("run", S.NEEDS_REVIEW, S.SUCCEEDED, [ev("human_decision", { decision: "approve" })]);
  bad("run", S.INDETERMINATE, S.RUNNING, [ev("system_observation")], /reconciliation/);
  bad("run", S.INDETERMINATE, S.RUNNING, [ev("reconciliation")], /human_decision/);
  bad("run", S.INDETERMINATE, S.RUNNING, [ev("human_decision", { decision: "retry" })], /reconciliation/);
  ok("run", S.INDETERMINATE, S.RUNNING, [ev("reconciliation"), ev("human_decision", { decision: "retry" })]);
});

test("cancellation needs reconciliation: supervisor cancel is not container termination", () => {
  bad("run", S.RUNNING, S.CANCELLED, [ev("human_decision", { decision: "cancel" })], /reconciliation/);
  ok("run", S.RUNNING, S.CANCELLED, [ev("human_decision", { decision: "cancel" }), ev("reconciliation")]);
  bad("attempt", S.RUNNING, S.CANCELLED, [ev("system_observation")], /reconciliation/);
  bad("attempt", S.INDETERMINATE, S.SUCCEEDED, [ev("container_execution")], /reconciliation/);
});

test("PR creation needs a human approval first", () => {
  bad("pr", PR.PROPOSED, PR.CREATED, [ev("system_observation", { githubPrNumber: 1 })], /not a valid transition/);
  bad("pr", PR.PROPOSED, PR.APPROVED_FOR_CREATION, [ev("system_observation")], /human_decision/);
  ok("pr", PR.PROPOSED, PR.APPROVED_FOR_CREATION, [ev("human_decision", { decision: "approve" })]);
  bad("pr", PR.APPROVED_FOR_CREATION, PR.CREATED, [ev("system_observation", { githubPrNumber: null })], /system_observation/);
});

test("recovery policy: wait while live, replay only on recorded success, otherwise hold (never auto-retry)", () => {
  assert.equal(recoveryDecision({ effectLive: true, resultFile: null, containers: [] }).action, "wait");
  assert.equal(recoveryDecision({ effectLive: false, resultFile: { exitCode: 0, classification: "success" }, containers: [{ state: "running", doneStatus: null }] }).action, "wait");
  assert.equal(recoveryDecision({ effectLive: false, resultFile: { exitCode: 0, classification: "success" }, containers: [{ state: "exited", doneStatus: 0 }] }).action, "replay");
  assert.equal(recoveryDecision({ effectLive: false, resultFile: { exitCode: 130, classification: "cancelled" }, containers: [] }).action, "hold");
  assert.equal(recoveryDecision({ effectLive: false, resultFile: null, containers: [{ state: "exited", doneStatus: 0 }] }).action, "hold");
  for (const r of [{ effectLive: false, resultFile: null, containers: [] }, { effectLive: false, resultFile: { exitCode: 1, classification: "failure" }, containers: [] }])
    assert.notEqual(recoveryDecision(r).action, "retry");
});
