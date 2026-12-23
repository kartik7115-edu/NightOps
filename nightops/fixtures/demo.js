// @ts-check
// FIXTURE demo seed (NIGHTOPS_DEMO=1, fixture mode only). Drives three runs through the REAL service rules using fake
// adapters, so the frontend has realistic shapes. Every record produced here has origin "fixture"; nothing was executed.
import { S, FIX } from "../src/domain/states.js";
import { containerEvidence } from "../src/adapters/docker.js";
import { tirionEvidence } from "../src/adapters/tirion.js";

const ACTOR = "nightops-demo-seed";

/** @param {import("../src/services/app.js").NightOps} app */
export async function seedDemo(app) {
  if (app.mode !== "fixture") throw new Error("demo seed is fixture-only");
  const R = app.runs, repoId = app.store.list("Repository")[0].id;
  const obs = (runId, subjectType, subjectId, summary, payload = {}) =>
    R.addEvidence(runId, { subjectType, subjectId, kind: "system_observation", source: "fixture-orchestrator", summary, payload: { fixture: true, ...payload }, recordedBy: ACTOR }).id;
  const stage = (runId, kind) => R.store.list("RunStage", { runId }).find((s) => s.kind === kind);

  // A: a fix that passed container tests and SonarQube verification, waiting for human review with a PR proposal.
  const a = R.createRun({ repositoryId: repoId, issueKey: "FX-0003", rationale: "small, well-tested change", actor: ACTOR });
  R.transition("run", a.id, S.RUNNING, [obs(a.id, "run", a.id, "run started")], ACTOR);
  const dev = stage(a.id, "develop");
  R.transition("stage", dev.id, S.RUNNING, [obs(a.id, "stage", dev.id, "develop stage started")], ACTOR);
  const att = R.createAttempt(a.id, dev.id, "tirion");
  R.transition("attempt", att.id, S.RUNNING, [obs(a.id, "attempt", att.id, "tirion attempt launched")], ACTOR);
  const t = await app.adapters.tirion.develop({ name: "demo", project: "-", prompt: "-", evDir: "-", sessionId: "-", model: a.model });
  tirionEvidence(t, { attemptId: att.id }).forEach((e) => R.addEvidence(a.id, { ...e, recordedBy: ACTOR }));
  R.advanceFix(a.id, FIX.GENERATED, [obs(a.id, "attempt", att.id, "observed working-copy change: 1 file(s)", { event: "observed_diff", changedFiles: ["src/money.js"] })], ACTOR);
  const c = await app.adapters.docker.runTests({ project: "-", runId: "demo", evDir: "." });
  const ce = R.addEvidence(a.id, { ...containerEvidence(c, { attemptId: att.id }), recordedBy: ACTOR });
  R.transition("attempt", att.id, S.SUCCEEDED, [ce.id], ACTOR);
  R.transition("stage", dev.id, S.SUCCEEDED, [ce.id], ACTOR);
  const { evidence: te } = R.recordTestResult(a.id, att.id, ce.id, c.counts, ACTOR);
  R.advanceFix(a.id, FIX.TESTS_PASSED, [te.id], ACTOR);
  const { evidence: se } = await app.verifyWithSonar(a.id, ACTOR, { runProjectKey: "fixture-sample-service-demo", version: "fixture-demo" });
  R.advanceFix(a.id, FIX.SONAR_VERIFIED, [se.id], ACTOR);
  R.transition("run", a.id, S.NEEDS_REVIEW, [te.id], ACTOR, "fix passed container tests and SonarQube verification");
  R.proposePullRequest(a.id, { title: "fix(money): use Number.isNaN (FX-0003)", body: "Fixture PR proposal.", branch: "nightops/fx-0003" });

  // B: interrupted — the supervisor lost contact while a container may still be running. Outcome unknown.
  const b = R.createRun({ repositoryId: repoId, issueKey: "FX-0004", rationale: "identical branches", actor: ACTOR });
  R.transition("run", b.id, S.RUNNING, [obs(b.id, "run", b.id, "run started")], ACTOR);
  const devB = stage(b.id, "develop");
  const attB = R.createAttempt(b.id, devB.id, "tirion");
  R.transition("attempt", attB.id, S.RUNNING, [obs(b.id, "attempt", attB.id, "tirion attempt launched")], ACTOR);
  const lost = obs(b.id, "attempt", attB.id, "supervisor restarted; attempt effect unknown", { event: "contact_lost" });
  R.transition("attempt", attB.id, S.INDETERMINATE, [lost], ACTOR);
  R.transition("run", b.id, S.INDETERMINATE, [obs(b.id, "run", b.id, "run interrupted", { event: "contact_lost" })], ACTOR, "supervisor restarted during develop");

  // C: blocked before starting (policy example).
  const cRun = R.createRun({ repositoryId: repoId, issueKey: "FX-0001", rationale: "out-of-scope example", actor: ACTOR });
  R.transition("run", cRun.id, S.BLOCKED, [obs(cRun.id, "run", cRun.id, "policy: secrets in config need a human-owned rotation", { policy: "secrets" })], ACTOR,
    "credential rotation must be done by a human");
}
