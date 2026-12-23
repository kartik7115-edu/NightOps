// @ts-check
// Batches: a bounded, ordered group of 2–3 runs. The batch never changes run state itself (that is the RunService's job via the
// Omega host); it only records which run is processed when, and builds the Morning Report from persisted records.
import { ConflictError } from "./runs.js";
import { S, TERMINAL } from "../domain/states.js";
import { newId, now } from "../persistence/db.js";

export const BATCH_MIN = 2, BATCH_MAX = 3;
/** States in which nothing of a run is executing and a human (or nobody) acts next. */
export const SETTLED = new Set([S.SUCCEEDED, S.FAILED, S.CANCELLED, S.NEEDS_REVIEW, S.BLOCKED]);

export class BatchService {
  /** @param {import("./app.js").NightOps} app */
  constructor(app) { this.app = app; this.store = app.store; this.runs = app.runs; }

  create({ repositoryId, issueKeys, actor, rationale = "" }) {
    if (!actor) throw new ConflictError("a batch needs an actor");
    if (!Array.isArray(issueKeys) || issueKeys.length < BATCH_MIN || issueKeys.length > BATCH_MAX) throw new ConflictError(`a batch has ${BATCH_MIN}–${BATCH_MAX} issues`);
    if (new Set(issueKeys).size !== issueKeys.length) throw new ConflictError("duplicate issue in batch");
    const repo = this.runs.must("Repository", repositoryId);
    return this.store.tx(() => {
      const runIds = issueKeys.map((k) => this.runs.createRun({ repositoryId, issueKey: k, rationale: `batch: ${rationale}`.trim(), selectedBy: "human", actor }).id);
      return this.store.insert("Batch", { id: newId("bat"), repositoryId, issueKeys, runIds, status: "queued", origin: repo.origin, rationale, createdBy: actor,
        createdAt: now(), events: [{ at: now(), event: "batch_created", actor, runIds }] });
    });
  }

  /** Append a batch event (bookkeeping only; run evidence lives with the runs). */
  event(batchId, event, patch = {}) {
    const b = this.runs.must("Batch", batchId);
    return this.store.update("Batch", { ...b, ...patch, events: [...b.events, { at: now(), ...event }] });
  }

  isSettled(runId) {
    const r = this.runs.must("Run", runId);
    return SETTLED.has(r.status) && !this.store.list("ExecutionAttempt", { runId }).some((a) => a.status === S.RUNNING || a.status === S.INDETERMINATE || a.status === S.QUEUED);
  }

  /** Operator actions derived from records (never from model text). */
  operatorActions(runId) {
    const r = this.runs.must("Run", runId), ev = this.store.evidenceFor({ runId });
    const verify = this.store.list("RunStage", { runId }).find((s) => s.kind === "verify");
    const req = ev.filter((e) => e.payload?.event === "reanalysis_requested").at(-1);
    const found = req && ev.some((e) => e.payload?.event === "reanalysis_found" && e.payload?.projectVersion === req.payload.projectVersion);
    const out = [];
    if (req && !found && (verify.status === S.RUNNING || verify.status === S.BLOCKED))
      out.push({ kind: "sonar_scan", required: true, waiting: verify.status === S.RUNNING, command: req.payload.operatorCommand, projectKey: req.payload.projectKey,
        projectVersion: req.payload.projectVersion, evidenceId: req.id, then: verify.status === S.BLOCKED ? "record an 'unblock' decision, then host.js guarded" : "the host is waiting and will continue by itself" });
    if (r.status === S.INDETERMINATE)
      out.push({ kind: "reconcile", required: true, command: `node src/workflow/host.js resolve --run ${runId}`, then: "record a fresh retry/resume decision, then host.js guarded" });
    // a run left "running" with no live host is found by the batch runner / host.js inspect (process checks are not done here)
    if (r.status === S.RUNNING && !out.length) out.push({ kind: "in_progress", required: false, note: "if no host is running, use host.js inspect then resolve" });
    if (r.status === S.BLOCKED && !out.length) out.push({ kind: "decide", required: true, options: ["retry", "unblock", "reject", "cancel"], reason: r.statusReason ?? null });
    if (r.heldByDecisionId) return [{ kind: "held", required: true, options: ["resume", "retry", "cancel"], decisionId: r.heldByDecisionId }];
    if (r.status === S.NEEDS_REVIEW) out.push({ kind: "review", required: true, options: ["approve", "reject", "request_changes", "hold"], reason: r.statusReason ?? null });
    if (r.changesRequestedDecisionId && r.status === S.BLOCKED) return [{ kind: "changes_requested", required: true, options: ["retry", "reject", "cancel"], reason: r.statusReason ?? null }];
    return out;
  }

  detail(batchId) {
    const b = this.runs.must("Batch", batchId);
    const runs = b.runIds.map((id) => { const r = this.runs.must("Run", id);
      return { runId: id, issueKey: r.issueKey, status: r.status, fixStatus: r.fixStatus, reason: r.statusReason ?? null, settled: this.isSettled(id), operatorActions: this.operatorActions(id) }; });
    const current = runs.find((r) => !r.settled) ?? null;
    return { ...b, runs, current: current?.runId ?? null, operatorActionRequired: runs.some((r) => r.operatorActions.some((a) => a.required && a.kind !== "review")),
      reports: this.store.list("MorningReport").filter((m) => m.batchId === batchId).map((m) => ({ id: m.id, generatedAt: m.generatedAt })) };
  }

  /** Morning Report model for a batch — every statement carries the evidence ids and timestamps it was derived from. */
  reportModel(batchId) {
    const b = this.runs.must("Batch", batchId), s = this.store;
    const items = b.runIds.map((runId) => {
      const d = this.runs.runDetail(runId), ev = d.evidence;
      const diff = ev.filter((e) => e.payload?.event === "observed_diff").at(-1);
      const sv = ev.filter((e) => e.kind === "sonar_verification").at(-1);
      const scan = this.operatorActions(runId).find((a) => a.kind === "sonar_scan");
      const pr = d.pullRequests.at(-1);
      return {
        runId, issueKey: d.issue.key, rule: d.issue.rule, location: `${d.issue.filePath}:${d.issue.line ?? "?"}`, severity: d.issue.severity, message: d.issue.message,
        issueOrigin: d.issue.origin, status: d.run.status, fixStatus: d.run.fixStatus, reason: d.run.statusReason ?? null, createdAt: d.run.createdAt, updatedAt: d.run.updatedAt,
        investigation: d.investigations.at(-1) ? { summary: d.investigations.at(-1).summary, method: d.investigations.at(-1).method, evidenceId: d.investigations.at(-1).evidenceId } : null,
        fix: diff ? { changedFiles: diff.payload.changedFiles, violations: diff.payload.violations, patch: String(diff.payload.patch ?? "").slice(0, 3000), evidenceId: diff.id, at: diff.createdAt } : null,
        aiClaims: ev.filter((e) => e.kind === "ai_claim").map((e) => ({ trust: "claim (unverified model output)", summary: e.summary, text: String(e.payload?.finalText ?? "").slice(0, 400), evidenceId: e.id, at: e.createdAt })),
        containers: ev.filter((e) => e.kind === "container_execution").map((e) => ({ trust: "observed (hardened container)", container: e.payload.container, exitCode: e.payload.exitCode,
          hardened: e.payload.hardened, counts: e.payload.counts ?? null, evidenceId: e.id, at: e.createdAt })),
        tests: d.testResults.map((t) => ({ trust: "observed (tests in container)", total: t.total, passed: t.passed, failed: t.failed, passedAll: t.passedAll, evidenceId: t.evidenceId, at: t.createdAt })),
        sonar: sv ? { status: sv.payload.issueResolved ? "confirmed" : "not_confirmed", analysisId: sv.payload.analysisId, newIssues: sv.payload.newIssues, evidenceId: sv.id, at: sv.createdAt }
          : scan ? { status: "awaiting_operator_scan", command: scan.command, projectKey: scan.projectKey, projectVersion: scan.projectVersion, evidenceId: scan.evidenceId }
          : { status: "not_reached" },
        pullRequest: pr ? { id: pr.id, status: pr.status, title: pr.title, branch: pr.branch, dryRun: !pr.githubNumber, createdAt: pr.createdAt } : null,
        attempts: d.attempts.sort((x, y) => (x.stageId === y.stageId ? x.attemptNo - y.attemptNo : 0)).map((a) => ({ id: a.id, executor: a.executor, attemptNo: a.attemptNo, status: a.status,
          previousAttemptId: a.previousAttemptId ?? null, retryDecisionId: a.retryDecisionId ?? null, startedAt: a.startedAt ?? null, endedAt: a.endedAt ?? null })),
        recovery: ev.filter((e) => e.kind === "reconciliation").map((e) => ({ summary: e.summary, evidenceId: e.id, at: e.createdAt })),
        decisions: d.decisions.map((x) => ({ id: x.id, subjectType: x.subjectType, decision: x.decision, actor: x.actor, reason: x.reason, at: x.createdAt, consumedAt: x.consumedAt ?? null, consumedBy: x.consumedBy ?? null })),
        review: { held: !!d.run.heldByDecisionId, changesRequested: !!d.run.changesRequestedDecisionId, supersededByRunId: d.run.supersededByRunId ?? null,
          followUp: d.run.supersededByRunId ? (({ id, status, fixStatus }) => ({ id, status, fixStatus }))(this.runs.must("Run", d.run.supersededByRunId)) : null },
        ladder: d.verificationLadder,
        risks: risks(d, sv, diff),
        requiredActions: this.operatorActions(runId),
      };
    });
    const count = (st) => items.filter((i) => i.status === st).length;
    const evTimes = b.runIds.flatMap((id) => s.evidenceFor({ runId: id }).map((e) => e.createdAt)).sort();
    return {
      id: newId("rpt"), generatedAt: now(), batchId: b.id, origin: b.origin,
      periodStart: b.startedAt ?? b.createdAt, periodEnd: b.endedAt ?? now(),
      summary: { batchStatus: b.status, selected: b.issueKeys.length, processed: items.filter((i) => i.status !== S.QUEUED).length,
        completed: count(S.SUCCEEDED), needsReview: count(S.NEEDS_REVIEW), failed: count(S.FAILED), blocked: count(S.BLOCKED),
        other: items.filter((i) => ![S.SUCCEEDED, S.NEEDS_REVIEW, S.FAILED, S.BLOCKED].includes(i.status)).map((i) => `${i.issueKey}:${i.status}`),
        sonarConfirmed: items.filter((i) => i.sonar.status === "confirmed").length, prProposals: items.filter((i) => i.pullRequest).length,
        retries: items.reduce((n, i) => n + i.attempts.filter((a) => a.retryDecisionId).length, 0),
        firstEvidenceAt: evTimes[0] ?? null, lastEvidenceAt: evTimes.at(-1) ?? null,
        batchEvents: b.events },
      items,
    };
  }

  /** Always a NEW report record; earlier reports stay unchanged and are linked via previousReportId. */
  generateReport(batchId) {
    const prev = this.store.list("MorningReport").filter((r) => r.batchId === batchId).at(-1);
    const m = { ...this.reportModel(batchId), ...(prev ? { previousReportId: prev.id } : {}) };
    return this.store.insert("MorningReport", { ...m, markdown: this.app.adapters.report.render(m) });
  }
}

function risks(d, sv, diff) {
  const r = [];
  if (d.run.origin === "fixture") r.push("fixture data: nothing was executed for real");
  if (d.repository.codeProvenance === "fixture-sample") r.push("code is the labelled synthetic sample, not a customer repository");
  if (diff?.payload?.violations?.length) r.push(`developer changed files outside the plan: ${diff.payload.violations.join(", ")}`);
  if (d.testResults.length && !d.testResults.at(-1).passedAll) r.push("tests did not all pass in the container");
  if (sv && !sv.payload.issueResolved) r.push("SonarQube did not confirm the fix");
  if (sv && sv.payload.newIssues > 0) r.push(`${sv.payload.newIssues} new SonarQube issue(s) introduced`);
  if (d.attempts.some((a) => a.status === S.FAILED) && d.evidence.some((e) => e.kind === "reconciliation")) r.push("an attempt was interrupted; its outcome was reconciled, not observed");
  if (d.evidence.some((e) => e.kind === "ai_claim")) r.push("model statements are claims only; rely on container and SonarQube evidence");
  if (!TERMINAL.has(d.run.status) && d.run.status !== S.NEEDS_REVIEW) r.push(`run is ${d.run.status}`);
  return r;
}
