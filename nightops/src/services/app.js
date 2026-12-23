// @ts-check
// Application composition: store + run service + adapters. Adapters are injected so each integration is replaceable.
import { RunService, ConflictError, NotFoundError } from "./runs.js";
import { BatchService } from "./batches.js";
import { assertPort } from "../adapters/ports.js";
import { S, FIX, PR } from "../domain/states.js";
import { newId, now } from "../persistence/db.js";

export class NightOps {
  /**
   * @param {{ store: import("../persistence/db.js").Store, mode: "fixture"|"live",
   *   adapters: { sonar:any, tirion:any, docker:any, github:any, report:any } }} o
   */
  constructor({ store, mode, adapters }) {
    if (mode !== "fixture" && mode !== "live") throw new Error("mode must be fixture or live");
    for (const [port, impl] of Object.entries(adapters)) {
      assertPort(port, impl);
      // live mode never silently uses a fixture adapter for data that becomes evidence
      if (mode === "live" && impl.origin === "fixture" && port !== "github") throw new Error(`live mode cannot use a fixture ${port} adapter`);
    }
    this.store = store; this.mode = mode; this.adapters = adapters; this.runs = new RunService(store); this.batches = new BatchService(this);
  }

  health() {
    const integrity = this.store.verifyEvidenceIntegrity();
    return { status: integrity.length ? "degraded" : "ok", mode: this.mode, time: now(),
      adapters: Object.fromEntries(Object.entries(this.adapters).map(([k, v]) => [k, { implementation: v.constructor.name, origin: v.origin }])),
      evidenceIntegrity: integrity.length ? { ok: false, mismatched: integrity } : { ok: true } };
  }

  /** Register a repository (validated). */
  addRepository(repo) {
    if (repo.origin !== this.mode) throw new ConflictError(`repository origin ${repo.origin} does not match server mode ${this.mode}`);
    return this.store.upsert("Repository", repo);
  }

  /** Pull current open issues from SonarQube (or fixture) into the store. Read-only towards SonarQube. */
  async syncIssues(repositoryId) {
    const repo = this.store.get("Repository", repositoryId);
    if (!repo) throw new NotFoundError(`repository ${repositoryId} not found`);
    if (!repo.sonarProjectKey) throw new ConflictError("repository has no sonarProjectKey");
    const issues = await this.adapters.sonar.listIssues(repo.sonarProjectKey);
    return this.store.tx(() => issues.map((i) => {
      if (i.origin !== repo.origin) throw new ConflictError(`issue origin ${i.origin} does not match repository origin ${repo.origin}`);
      return this.store.upsert("SonarIssue", { ...i, repositoryId });
    }));
  }

  /** Run SonarQube verification for a run's issue and record it as evidence (does not advance anything by itself). */
  async verifyWithSonar(runId, actor, { runProjectKey, version }) {
    const run = this.runs.must("Run", runId);
    const repo = this.runs.must("Repository", run.repositoryId);
    const v = await this.adapters.sonar.verifyIssue(repo.sonarProjectKey, run.issueKey, { runProjectKey, version });
    return this.runs.recordVerification(runId, { issueKey: run.issueKey, issueResolved: v.issueResolved, newIssues: v.newIssues, analysisId: v.analysisId,
      source: `sonarqube/${this.adapters.sonar.constructor.name}`, raw: { ...v.raw, projectVersion: v.projectVersion, runProjectKey } }, actor);
  }

  /** Create a PR through the GitHub adapter. Only after a human approved this exact PR. Dry-run adapters create nothing. */
  async createPullRequest(prId, actor) {
    const pr = this.runs.must("PullRequest", prId);
    const approval = this.store.list("HumanDecision", { runId: pr.runId }).filter((d) => d.subjectType === "pr" && d.subjectId === pr.id).at(-1);
    const res = await this.adapters.github.createPullRequest(pr, approval);
    const ev = this.runs.addEvidence(pr.runId, { subjectType: "pr", subjectId: pr.id, kind: "system_observation", source: `github/${this.adapters.github.constructor.name}`,
      summary: res.created ? `PR #${res.number} created` : "dry-run: PR NOT created", payload: { ...res, githubPrNumber: res.created ? res.number : null }, recordedBy: actor,
      origin: this.runs.must("Run", pr.runId).origin });
    if (!res.created) return { pullRequest: pr, created: false, dryRun: !!res.dryRun, request: res.request, evidenceId: ev.id };
    const next = this.runs.transition("pr", pr.id, PR.CREATED, [ev.id], actor);
    return { pullRequest: this.store.update("PullRequest", { ...next, githubNumber: res.number, url: res.url }), created: true, evidenceId: ev.id };
  }

  /** Build, render and store a morning report for a period. */
  generateMorningReport({ periodStart, periodEnd }) {
    const s = this.store;
    const runs = s.list("Run").filter((r) => r.updatedAt >= periodStart && r.updatedAt <= periodEnd);
    const byStatus = runs.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
    const rung = (f) => runs.filter((r) => [FIX.TESTS_PASSED, FIX.SONAR_VERIFIED, FIX.HUMAN_APPROVED].slice([FIX.TESTS_PASSED, FIX.SONAR_VERIFIED, FIX.HUMAN_APPROVED].indexOf(f)).includes(r.fixStatus)).length;
    const items = runs.map((r) => {
      const issue = s.get("SonarIssue", r.issueKey);
      const tr = s.list("TestResult", { runId: r.id }).at(-1);
      const vr = s.list("VerificationResult", { runId: r.id }).at(-1);
      const claim = s.evidenceFor({ runId: r.id }).filter((e) => e.kind === "ai_claim").at(-1);
      const pr = s.list("PullRequest", { runId: r.id }).at(-1);
      const attention = r.status === S.NEEDS_REVIEW ? "fix ready for your review" : r.status === S.INDETERMINATE ? "interrupted; outcome unknown — reconcile, then decide retry or cancel"
        : r.status === S.BLOCKED ? `blocked${r.statusReason ? `: ${r.statusReason}` : ""}` : pr?.status === PR.PROPOSED ? "PR proposal awaiting approval" : null;
      return { runId: r.id, issueKey: r.issueKey, issueMessage: issue?.message ?? null, severity: issue?.severity ?? null, status: r.status, fixStatus: r.fixStatus, origin: r.origin,
        testResult: tr ? { total: tr.total, passed: tr.passed, failed: tr.failed, passedAll: tr.passedAll } : null,
        verification: vr ? { issueResolved: vr.issueResolved, newIssues: vr.newIssues } : null,
        aiClaim: claim?.payload?.finalText ?? null, pullRequest: pr ? { status: pr.status, url: pr.url ?? null } : null,
        decisions: s.list("HumanDecision", { runId: r.id }).map((d) => ({ decision: d.decision, actor: d.actor, reason: d.reason })), attention };
    });
    const origins = new Set(runs.map((r) => r.origin));
    const origin = origins.size === 0 ? this.mode : origins.size === 1 ? [...origins][0] : "mixed";
    const summary = { total: runs.length, byStatus, fix: { generated: runs.filter((r) => r.fixStatus === FIX.GENERATED).length, tests_passed: rung(FIX.TESTS_PASSED),
      sonar_verified: rung(FIX.SONAR_VERIFIED), human_approved: rung(FIX.HUMAN_APPROVED) }, reviewQueue: this.runs.reviewQueue().length };
    const model = { id: newId("rpt"), generatedAt: now(), periodStart, periodEnd, summary, items, origin };
    return this.store.insert("MorningReport", { ...model, markdown: this.adapters.report.render(model) });
  }
}
