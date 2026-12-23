// Test helpers: fresh in-memory fixture app.
import { Store } from "../src/persistence/db.js";
import { NightOps } from "../src/services/app.js";
import { SonarFixtureAdapter, FakeTirionAdapter, FakeDockerAdapter, loadFixture } from "../src/adapters/fixtures/index.js";
import { DryRunGitHubAdapter } from "../src/adapters/github.js";
import { MarkdownReportRenderer } from "../src/adapters/report.js";
import { S } from "../src/domain/states.js";

export const ACTOR = "test-operator";

export async function fixtureApp(over = {}) {
  const store = new Store(":memory:");
  const adapters = { sonar: new SonarFixtureAdapter(), tirion: new FakeTirionAdapter(), docker: new FakeDockerAdapter(), github: new DryRunGitHubAdapter(),
    report: new MarkdownReportRenderer(), ...over };
  const app = new NightOps({ store, mode: "fixture", adapters });
  const fx = loadFixture();
  app.addRepository(fx.repository);
  await app.syncIssues(fx.repository.id);
  return { app, store, R: app.runs, repoId: fx.repository.id };
}

export const obs = (R, runId, subjectType, subjectId, summary = "observed", payload = {}) =>
  R.addEvidence(runId, { subjectType, subjectId, kind: "system_observation", source: "test", summary, payload, recordedBy: ACTOR }).id;

export const containerEv = (R, runId, attemptId, { exitCode = 0, hardened = true, counts = { total: 3, passed: 3, failed: 0 } } = {}) =>
  R.addEvidence(runId, { subjectType: "attempt", subjectId: attemptId, kind: "container_execution", source: "test-docker", summary: `exit ${exitCode}`,
    payload: { container: "c1", exitCode, hardened, counts }, recordedBy: ACTOR }).id;

/** Create a run and move it to running with a running develop attempt. */
export function runningRun(R, repoId, issueKey = "FX-0003") {
  const run = R.createRun({ repositoryId: repoId, issueKey, actor: ACTOR });
  R.transition("run", run.id, S.RUNNING, [obs(R, run.id, "run", run.id)], ACTOR);
  const stage = R.store.list("RunStage", { runId: run.id }).find((s) => s.kind === "develop");
  const att = R.createAttempt(run.id, stage.id, "tirion");
  R.transition("attempt", att.id, S.RUNNING, [obs(R, run.id, "attempt", att.id)], ACTOR);
  return { run, stage, att };
}
