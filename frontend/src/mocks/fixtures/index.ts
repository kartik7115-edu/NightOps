import type { Batch, BatchRun, MorningReport, OperatorAction, ReportItem, ReviewItem, RunDetail, SourceInfo } from "@/lib/domain/types";
import { ISSUES, ISSUE_BY_KEY } from "./issues";
import { APPROVED_MODELS, REPO } from "./repo";
import { buildRun, ist } from "./runs/build";
import { RUN_A, RUN_B, RUN_C, RUN_D, RUN_E_MORNING, RUN_E_NIGHT, RUN_F_MORNING, RUN_F_NIGHT } from "./runs/specs";

/**
 * Mock scenarios: two snapshots of the same night.
 *   night   — Tue 22 Dec 03:12 IST: batch bat_w360_1222 running, run E waiting for an operator SonarQube scan
 *   morning — Tue 22 Dec 07:30 IST: batch paused (run F indeterminate), Morning Report generated
 * Derived views (batch detail, review queue, report) mirror the backend services' rules.
 */
export type ScenarioId = "night" | "morning";
export const SCENARIOS: { id: ScenarioId; label: string }[] = [
  { id: "night", label: "Night · 03:12" },
  { id: "morning", label: "Morning · 07:30" },
];

const SETTLED = new Set(["succeeded", "failed", "cancelled", "needs_review", "blocked"]);

/** Mirrors BatchService.operatorActions(). */
function operatorActions(d: RunDetail): OperatorAction[] {
  const r = d.run;
  const verify = d.stages.find((s) => s.kind === "verify");
  const req = d.evidence.filter((e) => e.payload.event === "reanalysis_requested").at(-1);
  const found = req && d.evidence.some((e) => e.payload.event === "reanalysis_found" && e.payload.projectVersion === req.payload.projectVersion);
  const out: OperatorAction[] = [];
  if (req && !found && verify && (verify.status === "running" || verify.status === "blocked")) {
    out.push({ kind: "sonar_scan", required: true, waiting: verify.status === "running", command: String(req.payload.operatorCommand), projectKey: String(req.payload.projectKey),
      projectVersion: String(req.payload.projectVersion), evidenceId: req.id, then: verify.status === "blocked" ? "record an 'unblock' decision, then host.js guarded" : "the host is waiting and will continue by itself" });
  }
  if (r.status === "indeterminate") out.push({ kind: "reconcile", required: true, command: `node src/workflow/host.js resolve --run ${r.id}`, then: "record a fresh retry/resume decision, then host.js guarded" });
  if (r.status === "running" && !out.length) out.push({ kind: "in_progress", required: false, note: "if no host is running, use host.js inspect then resolve" });
  if (r.status === "blocked" && !out.length) out.push({ kind: "decide", required: true, options: ["retry", "unblock", "reject", "cancel"], reason: r.statusReason });
  if (r.status === "needs_review") out.push({ kind: "review", required: true, options: ["approve", "reject", "request_changes", "hold"], reason: r.statusReason });
  return out;
}

function settled(d: RunDetail) {
  return SETTLED.has(d.run.status) && !d.attempts.some((a) => ["running", "indeterminate", "queued"].includes(a.status));
}

function batch(id: string, details: RunDetail[], meta: Omit<Batch, "runs" | "current" | "operatorActionRequired" | "issueKeys" | "runIds" | "reports"> & { reports?: Batch["reports"] }): Batch {
  const runs: BatchRun[] = details.map((d) => ({ runId: d.run.id, issueKey: d.run.issueKey, status: d.run.status, fixStatus: d.run.fixStatus, reason: d.run.statusReason, settled: settled(d), operatorActions: operatorActions(d) }));
  const current = runs.find((r) => !r.settled) ?? null;
  return {
    ...meta, id, issueKeys: details.map((d) => d.run.issueKey), runIds: details.map((d) => d.run.id), runs, current: current?.runId ?? null,
    operatorActionRequired: runs.some((r) => r.operatorActions.some((a) => a.required && a.kind !== "review")), reports: meta.reports ?? [],
  };
}

/** Mirrors BatchService.reportModel() (abridged risks). */
function report(b: Batch, details: RunDetail[], id: string, generatedAt: string): MorningReport {
  const items: ReportItem[] = details.map((d) => {
    const ev = d.evidence;
    const diff = ev.filter((e) => e.payload.event === "observed_diff").at(-1);
    const sv = ev.filter((e) => e.kind === "sonar_verification").at(-1);
    const scan = operatorActions(d).find((a) => a.kind === "sonar_scan");
    const pr = d.pullRequests.at(-1);
    const issue = d.issue!;
    const risks: string[] = [];
    if (d.run.origin === "fixture") risks.push("fixture data: nothing was executed for real");
    if (d.repository?.codeProvenance === "fixture-sample") risks.push("code is the labelled synthetic sample, not a customer repository");
    if (d.testResults.length && !d.testResults.at(-1)!.passedAll) risks.push("tests did not all pass in the container");
    if (sv && !sv.payload.issueResolved) risks.push("SonarQube did not confirm the fix");
    if (sv && Number(sv.payload.newIssues) > 0) risks.push(`${sv.payload.newIssues} new SonarQube issue(s) introduced`);
    if (ev.some((e) => e.kind === "ai_claim")) risks.push("model statements are claims only; rely on container and SonarQube evidence");
    if (!["succeeded", "failed", "cancelled", "needs_review"].includes(d.run.status)) risks.push(`run is ${d.run.status}`);
    return {
      runId: d.run.id, issueKey: issue.key, rule: issue.rule, location: `${issue.filePath}:${issue.line ?? "?"}`, severity: issue.severity, message: issue.message,
      status: d.run.status, fixStatus: d.run.fixStatus, reason: d.run.statusReason,
      investigation: d.investigations.at(-1) ? { summary: d.investigations.at(-1)!.summary, method: d.investigations.at(-1)!.method, evidenceId: d.investigations.at(-1)!.evidenceId } : null,
      fix: diff ? { changedFiles: diff.payload.changedFiles as string[], violations: [], patch: String(diff.payload.patch ?? ""), evidenceId: diff.id, at: diff.createdAt } : null,
      aiClaims: ev.filter((e) => e.kind === "ai_claim").map((e) => ({ trust: "claim (unverified model output)", summary: e.summary, text: String(e.payload.finalText ?? ""), evidenceId: e.id, at: e.createdAt })),
      containers: ev.filter((e) => e.kind === "container_execution").map((e) => ({ trust: "observed (hardened container)", container: String(e.payload.container), exitCode: (e.payload.exitCode as number) ?? null, hardened: e.payload.hardened === true, evidenceId: e.id, at: e.createdAt })),
      tests: d.testResults.map((t) => ({ trust: "observed (tests in container)", total: t.total, passed: t.passed, failed: t.failed, passedAll: t.passedAll, evidenceId: t.evidenceId, at: t.createdAt })),
      sonar: sv ? { status: sv.payload.issueResolved && Number(sv.payload.newIssues) === 0 ? "confirmed" : "not_confirmed", analysisId: String(sv.payload.analysisId), newIssues: Number(sv.payload.newIssues), evidenceId: sv.id, at: sv.createdAt }
        : scan && scan.kind === "sonar_scan" ? { status: "awaiting_operator_scan", command: scan.command, projectKey: scan.projectKey, projectVersion: scan.projectVersion, evidenceId: scan.evidenceId }
        : { status: "not_reached" },
      pullRequest: pr ? { id: pr.id, status: pr.status, title: pr.title, branch: pr.branch, dryRun: pr.githubNumber === null, createdAt: pr.createdAt } : null,
      attempts: d.attempts.map((a) => ({ id: a.id, executor: a.executor, attemptNo: a.attemptNo, status: a.status, retryDecisionId: a.retryDecisionId, startedAt: a.startedAt, endedAt: a.endedAt })),
      recovery: ev.filter((e) => e.kind === "reconciliation").map((e) => ({ summary: e.summary, evidenceId: e.id, at: e.createdAt })),
      decisions: d.decisions.map((x) => ({ id: x.id, decision: x.decision, actor: x.actor, reason: x.reason, at: x.createdAt, consumedAt: x.consumedAt, consumedBy: x.consumedBy })),
      review: { held: d.run.held, changesRequested: d.run.changesRequested, supersededByRunId: d.run.supersededByRunId, followUp: null },
      ladder: d.verificationLadder, risks, requiredActions: operatorActions(d),
    };
  });
  const count = (st: string) => items.filter((i) => i.status === st).length;
  const times = details.flatMap((d) => d.evidence.map((e) => e.createdAt)).sort();
  return {
    id, batchId: b.id, previousReportId: null, generatedAt, origin: "fixture", periodStart: b.startedAt ?? b.createdAt, periodEnd: b.endedAt ?? generatedAt,
    summary: {
      batchStatus: b.status, selected: b.issueKeys.length, processed: items.filter((i) => i.status !== "queued").length,
      completed: count("succeeded"), needsReview: count("needs_review"), failed: count("failed"), blocked: count("blocked"),
      other: items.filter((i) => !["succeeded", "needs_review", "failed", "blocked"].includes(i.status)).map((i) => `${i.issueKey}:${i.status}`),
      sonarConfirmed: items.filter((i) => i.sonar.status === "confirmed").length, prProposals: items.filter((i) => i.pullRequest).length,
      retries: items.reduce((n, i) => n + i.attempts.filter((a) => a.retryDecisionId).length, 0),
      firstEvidenceAt: times[0] ?? null, lastEvidenceAt: times.at(-1) ?? null,
    },
    items, markdown: null,
  };
}

/** Mirrors RunService.reviewQueue(). */
function reviewQueue(details: RunDetail[]): ReviewItem[] {
  const runs = details.filter((d) => ["needs_review", "indeterminate", "blocked"].includes(d.run.status)).map((d): ReviewItem => ({
    type: "run", runId: d.run.id, issueKey: d.run.issueKey, status: d.run.status, fixStatus: d.run.fixStatus, reason: d.run.statusReason, held: false, changesRequested: false,
    requiredDecision: d.run.status === "needs_review" ? ["approve", "reject", "request_changes", "hold"] : d.run.status === "indeterminate" ? ["retry", "resume", "cancel", "hold"] : ["unblock", "retry", "reject", "cancel", "hold"],
    since: d.run.updatedAt,
  }));
  const prs = details.flatMap((d) => d.pullRequests.filter((p) => p.status === "proposed").map((p): ReviewItem => ({
    type: "pull_request", runId: d.run.id, pullRequestId: p.id, status: p.status, title: p.title, requiredDecision: ["approve", "reject"], since: p.updatedAt,
  })));
  return [...runs, ...prs].sort((a, b) => a.since.localeCompare(b.since));
}

export interface ScenarioData {
  id: ScenarioId;
  asOf: string;
  runs: RunDetail[];
  batches: Batch[]; // newest first
  reports: MorningReport[]; // newest first
  reviewQueue: ReviewItem[];
  source: SourceInfo;
}

export function scenarioData(id: ScenarioId): ScenarioData {
  const night = id === "night";
  const asOf = night ? ist("2026-12-22", "03:12:07") : ist("2026-12-22", "07:30:00");

  // Batch of Mon 21 Dec. Its report was generated at 05:20 IST, before the human review decisions;
  // reports are snapshots, so the report keeps the state of that moment.
  const atReport = [RUN_A, RUN_B].map((s) => buildRun({ ...s, stages: { ...s.stages, review: ["needs_review", s.stages.review?.[1]] }, decisions: [], status: "needs_review", statusReason: "fix passed hardened tests and SonarQube re-analysis; awaiting human review", fixStatus: "sonar_verified", pr: s.pr ? { ...s.pr, status: "proposed" } : undefined }));
  const reportRunsMon = [...atReport, buildRun(RUN_C)];
  const mon = [buildRun(RUN_A), buildRun(RUN_B), buildRun(RUN_C)];
  const monMeta = {
    repositoryId: REPO.id, status: "completed" as const, origin: "fixture" as const, rationale: "three small, well-tested issues across api and web",
    createdBy: "night-desk (operator)", createdAt: ist("2026-12-21", "00:55:10"), startedAt: ist("2026-12-21", "01:00:05"), endedAt: ist("2026-12-21", "01:25:10"), statusReason: null,
    events: [
      { at: ist("2026-12-21", "00:55:10"), event: "batch_created" },
      { at: ist("2026-12-21", "01:00:05"), event: "batch_started" },
      { at: ist("2026-12-21", "01:00:06"), event: "run_started", runId: RUN_A.id },
      { at: ist("2026-12-21", "01:02:50"), event: "operator_action_required", runId: RUN_A.id, kind: "sonar_scan" },
      { at: ist("2026-12-21", "01:11:40"), event: "run_settled", runId: RUN_A.id, status: "needs_review" },
      { at: ist("2026-12-21", "01:11:41"), event: "run_started", runId: RUN_B.id },
      { at: ist("2026-12-21", "01:22:18"), event: "run_settled", runId: RUN_B.id, status: "needs_review" },
      { at: ist("2026-12-21", "01:22:19"), event: "run_started", runId: RUN_C.id },
      { at: ist("2026-12-21", "01:25:05"), event: "run_settled", runId: RUN_C.id, status: "failed" },
      { at: ist("2026-12-21", "01:25:10"), event: "batch_completed" },
    ],
  };
  const batchMon = batch("bat_w360_1221", mon, { id: "bat_w360_1221", ...monMeta, reports: [{ id: "rpt_w360_1221", generatedAt: ist("2026-12-21", "05:20:00") }] });
  const reportMon = report(batch("bat_w360_1221", reportRunsMon, { id: "bat_w360_1221", ...monMeta }), reportRunsMon, "rpt_w360_1221", ist("2026-12-21", "05:20:00"));

  const tue = [buildRun(RUN_D), buildRun(night ? RUN_E_NIGHT : RUN_E_MORNING), buildRun(night ? RUN_F_NIGHT : RUN_F_MORNING)];
  const tueEvents = [
    { at: ist("2026-12-22", "00:58:00"), event: "batch_created" },
    { at: ist("2026-12-22", "01:00:10"), event: "batch_started" },
    { at: ist("2026-12-22", "01:00:11"), event: "run_started", runId: RUN_D.id },
    { at: ist("2026-12-22", "01:04:52"), event: "operator_action_required", runId: RUN_D.id, kind: "sonar_scan" },
    { at: ist("2026-12-22", "01:18:20"), event: "run_settled", runId: RUN_D.id, status: "needs_review" },
    { at: ist("2026-12-22", "01:18:21"), event: "run_started", runId: RUN_E_NIGHT.id },
    { at: ist("2026-12-22", "01:22:07"), event: "operator_action_required", runId: RUN_E_NIGHT.id, kind: "sonar_scan" },
    ...(night ? [] : [
      { at: ist("2026-12-22", "03:31:40"), event: "run_settled", runId: RUN_E_NIGHT.id, status: "failed" },
      { at: ist("2026-12-22", "03:31:41"), event: "run_started", runId: RUN_F_NIGHT.id },
      { at: ist("2026-12-22", "03:36:00"), event: "batch_paused", runId: RUN_F_NIGHT.id, reason: "run is indeterminate and not settled" },
    ]),
  ];
  const tueMeta = {
    repositoryId: REPO.id, status: (night ? "running" : "paused") as Batch["status"], origin: "fixture" as const, rationale: "complexity, async misuse and a legacy JS widget",
    createdBy: "night-desk (operator)", createdAt: ist("2026-12-22", "00:58:00"), startedAt: ist("2026-12-22", "01:00:10"), endedAt: null,
    statusReason: night ? null : `run ${RUN_F_NIGHT.id} is indeterminate and not settled; reconcile/decide with host.js (inspect, resolve, guarded), then batch continue`,
    events: tueEvents,
  };
  const batchTue = batch("bat_w360_1222", tue, { id: "bat_w360_1222", ...tueMeta, reports: night ? [] : [{ id: "rpt_w360_1222", generatedAt: ist("2026-12-22", "07:25:00") }] });
  const reports = night ? [reportMon] : [report(batchTue, tue, "rpt_w360_1222", ist("2026-12-22", "07:25:00")), reportMon];

  const runs = [...tue, ...mon];
  return {
    id, asOf, runs, batches: [batchTue, batchMon], reports, reviewQueue: reviewQueue(runs),
    source: {
      mode: "fixture",
      integrations: [
        { id: "sonarqube", label: "SonarQube", state: "unknown", implementation: null, origin: "fixture", detail: "Mock data: reachability not checked" },
        { id: "github", label: "GitHub", state: "dry_run", implementation: "DryRunGitHubAdapter", origin: "fixture", detail: "Dry-run only: no pull request is ever created" },
        { id: "tirion", label: "Tirion", state: "unknown", implementation: null, origin: "fixture", detail: "Mock data: not reported" },
        { id: "docker", label: "Docker sandbox", state: "unknown", implementation: null, origin: "fixture", detail: "Mock data: not reported" },
      ],
      evidenceIntegrity: null,
      approvedModels: APPROVED_MODELS,
    },
  };
}

export { ISSUES, ISSUE_BY_KEY, REPO };
