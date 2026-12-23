/**
 * Backend JSON → frontend domain types. Pure functions; every required field is checked and a
 * missing or malformed one raises ContractError instead of being filled in. Optional backend
 * fields become null ("not provided"), never a default value.
 */
import type {
  Attempt, Batch, BatchEvent, BatchRun, BatchSummary, DecisionKind, Evidence, ExecutionPlan, FixStatus, HumanDecision, Integration,
  HostRunRecord, Investigation, IssueType, Lifecycle, MorningReport, OperatorAction, PullRequestProposal, Repository, ReportItem, ReviewItem, Run,
  RunDetail, RunStage, RunWorkflow, Severity, SonarIssue, SonarStatus, SourceInfo, TestResult, Transition, VerificationLadder, VerificationResult,
} from "@/lib/domain/types";
import { EVIDENCE_KINDS, FIX_STATUSES, LADDER_RUNGS, LIFECYCLE, STAGE_KINDS } from "@/lib/domain/types";
import { languageOf, trustLevel } from "@/lib/domain/trust";
import { ContractError } from "../errors";
import type { DecisionResult, LaunchResult } from "../contract";

type O = Record<string, unknown>;

const obj = (v: unknown, what: string): O => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ContractError(`${what}: expected an object`);
  return v as O;
};
const str = (o: O, k: string, what: string): string => {
  if (typeof o[k] !== "string") throw new ContractError(`${what}.${k}: expected a string`);
  return o[k] as string;
};
const optStr = (o: O, k: string): string | null => (typeof o[k] === "string" ? (o[k] as string) : null);
const num = (o: O, k: string, what: string): number => {
  if (typeof o[k] !== "number" || !Number.isFinite(o[k])) throw new ContractError(`${what}.${k}: expected a number`);
  return o[k] as number;
};
const optNum = (o: O, k: string): number | null => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : null);
const bool = (o: O, k: string, what: string): boolean => {
  if (typeof o[k] !== "boolean") throw new ContractError(`${what}.${k}: expected a boolean`);
  return o[k] as boolean;
};
const arr = (o: O, k: string, what: string): unknown[] => {
  if (!Array.isArray(o[k])) throw new ContractError(`${what}.${k}: expected an array`);
  return o[k] as unknown[];
};
const strArr = (o: O, k: string, what: string): string[] => arr(o, k, what).map((x, i) => {
  if (typeof x !== "string") throw new ContractError(`${what}.${k}[${i}]: expected a string`);
  return x;
});
function oneOf<T extends string>(o: O, k: string, allowed: readonly T[], what: string): T {
  const v = o[k];
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) throw new ContractError(`${what}.${k}: unexpected value ${JSON.stringify(v)}`);
  return v as T;
}

const SEVERITIES = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"] as const;
const TYPES = ["BUG", "VULNERABILITY", "CODE_SMELL", "SECURITY_HOTSPOT"] as const;
const SONAR_STATUSES = ["OPEN", "CONFIRMED", "REOPENED", "RESOLVED", "CLOSED"] as const;
const ORIGINS = ["fixture", "live"] as const;
const DECISIONS = ["approve", "reject", "retry", "resume", "hold", "cancel", "unblock", "request_changes"] as const;
const PR_STATUSES = ["proposed", "approved_for_creation", "created", "rejected", "closed"] as const;

/** `{ items, count }` list envelope. */
export function mapList<T>(raw: unknown, what: string, one: (x: unknown) => T): T[] {
  const o = obj(raw, what);
  return arr(o, "items", what).map(one);
}

export function mapRepository(raw: unknown): Repository {
  const o = obj(raw, "Repository");
  const prov = optStr(o, "codeProvenance");
  const bySev = o.issuesBySeverity && typeof o.issuesBySeverity === "object" ? (o.issuesBySeverity as Repository["issuesBySeverity"]) : undefined;
  return {
    id: str(o, "id", "Repository"), name: str(o, "name", "Repository"), provider: oneOf(o, "provider", ["local", "github"] as const, "Repository"),
    defaultBranch: str(o, "defaultBranch", "Repository"), sonarProjectKey: optStr(o, "sonarProjectKey"), language: optStr(o, "language"),
    origin: oneOf(o, "origin", ORIGINS, "Repository"), codeProvenance: prov === "fixture-sample" || prov === "real" ? prov : null,
    createdAt: str(o, "createdAt", "Repository"),
    ...(typeof o.issueCount === "number" ? { issueCount: o.issueCount } : {}),
    ...(bySev ? { issuesBySeverity: bySev } : {}),
  };
}

export function mapIssue(raw: unknown): SonarIssue {
  const o = obj(raw, "SonarIssue");
  const rule = str(o, "rule", "SonarIssue");
  return {
    key: str(o, "key", "SonarIssue"), repositoryId: str(o, "repositoryId", "SonarIssue"), rule,
    severity: oneOf<Severity>(o, "severity", SEVERITIES, "SonarIssue"), type: oneOf<IssueType>(o, "type", TYPES, "SonarIssue"),
    message: str(o, "message", "SonarIssue"), component: str(o, "component", "SonarIssue"), filePath: str(o, "filePath", "SonarIssue"),
    line: optNum(o, "line"), effortMinutes: optNum(o, "effortMinutes"), status: oneOf<SonarStatus>(o, "status", SONAR_STATUSES, "SonarIssue"),
    tags: Array.isArray(o.tags) ? (o.tags as unknown[]).filter((t): t is string => typeof t === "string") : [],
    origin: oneOf(o, "origin", ORIGINS, "SonarIssue"), fetchedAt: str(o, "fetchedAt", "SonarIssue"), language: languageOf(rule),
  };
}

export function mapRun(raw: unknown): Run {
  const o = obj(raw, "Run");
  return {
    id: str(o, "id", "Run"), repositoryId: str(o, "repositoryId", "Run"), issueKey: str(o, "issueKey", "Run"),
    status: oneOf<Lifecycle>(o, "status", LIFECYCLE, "Run"), statusReason: optStr(o, "statusReason"),
    fixStatus: oneOf<FixStatus>(o, "fixStatus", FIX_STATUSES, "Run"), model: str(o, "model", "Run"), origin: oneOf(o, "origin", ORIGINS, "Run"),
    createdAt: str(o, "createdAt", "Run"), updatedAt: str(o, "updatedAt", "Run"),
    previousRunId: optStr(o, "previousRunId"), supersededByRunId: optStr(o, "supersededByRunId"),
    held: typeof o.heldByDecisionId === "string", changesRequested: typeof o.changesRequestedDecisionId === "string",
  };
}

export function mapEvidence(raw: unknown): Evidence {
  const o = obj(raw, "Evidence");
  const trust = optStr(o, "trust");
  return {
    id: str(o, "id", "Evidence"), runId: optStr(o, "runId"),
    subjectType: oneOf(o, "subjectType", ["run", "stage", "attempt", "fix", "pr", "issue", "repository"] as const, "Evidence"),
    subjectId: str(o, "subjectId", "Evidence"), kind: oneOf(o, "kind", EVIDENCE_KINDS, "Evidence"), origin: oneOf(o, "origin", ORIGINS, "Evidence"),
    source: str(o, "source", "Evidence"), summary: str(o, "summary", "Evidence"),
    payload: o.payload && typeof o.payload === "object" ? (o.payload as Record<string, unknown>) : {},
    sha256: str(o, "sha256", "Evidence"), recordedBy: str(o, "recordedBy", "Evidence"), createdAt: str(o, "createdAt", "Evidence"),
    trust, trustLevel: trustLevel(trust),
  };
}

function mapLadder(raw: unknown): VerificationLadder {
  const o = obj(raw, "verificationLadder");
  return Object.fromEntries(LADDER_RUNGS.map((r) => {
    const x = obj(o[r], `verificationLadder.${r}`);
    return [r, { value: bool(x, "value", `verificationLadder.${r}`), evidenceIds: strArr(x, "evidenceIds", `verificationLadder.${r}`) }];
  })) as VerificationLadder;
}

function mapStage(raw: unknown): RunStage {
  const o = obj(raw, "RunStage");
  return { id: str(o, "id", "RunStage"), kind: oneOf(o, "kind", STAGE_KINDS, "RunStage"), order: num(o, "order", "RunStage"),
    status: oneOf<Lifecycle>(o, "status", LIFECYCLE, "RunStage"), startedAt: optStr(o, "startedAt"), endedAt: optStr(o, "endedAt") };
}

function mapAttempt(raw: unknown): Attempt {
  const o = obj(raw, "ExecutionAttempt");
  return {
    id: str(o, "id", "ExecutionAttempt"), stageId: str(o, "stageId", "ExecutionAttempt"), attemptNo: num(o, "attemptNo", "ExecutionAttempt"),
    executor: oneOf(o, "executor", ["tirion", "hardened_docker"] as const, "ExecutionAttempt"), status: oneOf<Lifecycle>(o, "status", LIFECYCLE, "ExecutionAttempt"),
    sessionId: optStr(o, "sessionId"), containerNames: Array.isArray(o.containerNames) ? strArr(o, "containerNames", "ExecutionAttempt") : [],
    previousAttemptId: optStr(o, "previousAttemptId"), retryDecisionId: optStr(o, "retryDecisionId"), startedAt: optStr(o, "startedAt"), endedAt: optStr(o, "endedAt"),
  };
}

function mapPr(raw: unknown): PullRequestProposal {
  const o = obj(raw, "PullRequest");
  const githubNumber = optNum(o, "githubNumber");
  return {
    id: str(o, "id", "PullRequest"), status: oneOf(o, "status", PR_STATUSES, "PullRequest"), title: str(o, "title", "PullRequest"),
    body: optStr(o, "body") ?? "", branch: str(o, "branch", "PullRequest"), baseBranch: str(o, "baseBranch", "PullRequest"),
    githubNumber, url: optStr(o, "url"), dryRun: githubNumber === null,
    createdAt: str(o, "createdAt", "PullRequest"), updatedAt: str(o, "updatedAt", "PullRequest"),
  };
}

function mapDecision(raw: unknown): HumanDecision {
  const o = obj(raw, "HumanDecision");
  return {
    id: str(o, "id", "HumanDecision"), subjectType: oneOf(o, "subjectType", ["run", "pr", "attempt", "fix", "stage"] as const, "HumanDecision"),
    subjectId: str(o, "subjectId", "HumanDecision"), decision: oneOf<DecisionKind>(o, "decision", DECISIONS, "HumanDecision"),
    actor: str(o, "actor", "HumanDecision"), reason: str(o, "reason", "HumanDecision"), createdAt: str(o, "createdAt", "HumanDecision"),
    consumedAt: optStr(o, "consumedAt"), consumedBy: optStr(o, "consumedBy"),
  };
}

/** GET /api/runs/:id */
export function mapRunDetail(raw: unknown): RunDetail {
  const o = obj(raw, "RunDetail");
  const list = <T>(k: string, f: (x: unknown) => T) => arr(o, k, "RunDetail").map(f);
  return {
    run: mapRun(o.run),
    repository: o.repository ? mapRepository(o.repository) : null,
    issue: o.issue ? mapIssue(o.issue) : null,
    stages: list("stages", mapStage).sort((a, b) => a.order - b.order),
    attempts: list("attempts", mapAttempt),
    investigations: list("investigations", (x): Investigation => {
      const i = obj(x, "Investigation");
      return { id: str(i, "id", "Investigation"), summary: str(i, "summary", "Investigation"), rootCause: optStr(i, "rootCause"),
        affectedFiles: Array.isArray(i.affectedFiles) ? strArr(i, "affectedFiles", "Investigation") : [],
        risk: oneOf(i, "risk", ["low", "medium", "high"] as const, "Investigation"), method: oneOf(i, "method", ["deterministic", "model"] as const, "Investigation"),
        evidenceId: str(i, "evidenceId", "Investigation"), createdAt: str(i, "createdAt", "Investigation") };
    }),
    plans: list("plans", (x): ExecutionPlan => {
      const p = obj(x, "ExecutionPlan");
      return { id: str(p, "id", "ExecutionPlan"), allowedFiles: strArr(p, "allowedFiles", "ExecutionPlan"), createdAt: str(p, "createdAt", "ExecutionPlan"),
        steps: arr(p, "steps", "ExecutionPlan").map((s) => { const q = obj(s, "ExecutionPlan.step"); return { order: num(q, "order", "step"), description: str(q, "description", "step"), stage: oneOf(q, "stage", STAGE_KINDS, "step") }; }) };
    }),
    testResults: list("testResults", (x): TestResult => {
      const t = obj(x, "TestResult");
      return { id: str(t, "id", "TestResult"), attemptId: str(t, "attemptId", "TestResult"), evidenceId: str(t, "evidenceId", "TestResult"),
        total: num(t, "total", "TestResult"), passed: num(t, "passed", "TestResult"), failed: num(t, "failed", "TestResult"),
        passedAll: bool(t, "passedAll", "TestResult"), createdAt: str(t, "createdAt", "TestResult") };
    }),
    verifications: list("verifications", (x): VerificationResult => {
      const v = obj(x, "VerificationResult");
      return { id: str(v, "id", "VerificationResult"), issueResolved: bool(v, "issueResolved", "VerificationResult"), newIssues: num(v, "newIssues", "VerificationResult"),
        analysisId: optStr(v, "analysisId"), evidenceId: str(v, "evidenceId", "VerificationResult"), createdAt: str(v, "createdAt", "VerificationResult") };
    }),
    pullRequests: list("pullRequests", mapPr),
    decisions: list("decisions", mapDecision),
    transitions: list("transitions", (x): Transition => {
      const t = obj(x, "Transition");
      return { id: str(t, "id", "Transition"), machine: oneOf(t, "machine", ["run", "stage", "attempt", "fix", "pr"] as const, "Transition"),
        subjectId: str(t, "subjectId", "Transition"), from: str(t, "from", "Transition"), to: str(t, "to", "Transition"),
        evidenceIds: strArr(t, "evidenceIds", "Transition"), actor: str(t, "actor", "Transition"), at: str(t, "at", "Transition") };
    }),
    evidence: list("evidence", mapEvidence),
    verificationLadder: mapLadder(o.verificationLadder),
  };
}

function mapOperatorAction(raw: unknown): OperatorAction {
  const o = obj(raw, "OperatorAction");
  const kind = oneOf(o, "kind", ["sonar_scan", "reconcile", "in_progress", "decide", "review", "held", "changes_requested"] as const, "OperatorAction");
  const options = () => (Array.isArray(o.options) ? (o.options as unknown[]).filter((d): d is DecisionKind => typeof d === "string" && (DECISIONS as readonly string[]).includes(d)) : []);
  switch (kind) {
    case "sonar_scan": return { kind, required: true, waiting: o.waiting === true, command: str(o, "command", "sonar_scan"), projectKey: str(o, "projectKey", "sonar_scan"),
      projectVersion: str(o, "projectVersion", "sonar_scan"), evidenceId: str(o, "evidenceId", "sonar_scan"), then: optStr(o, "then") ?? "" };
    case "reconcile": return { kind, required: true, command: str(o, "command", "reconcile"), then: optStr(o, "then") ?? "" };
    case "in_progress": return { kind, required: false, note: optStr(o, "note") ?? "" };
    case "decide": return { kind, required: true, options: options(), reason: optStr(o, "reason") };
    case "review": return { kind, required: true, options: options(), reason: optStr(o, "reason") };
    case "held": return { kind, required: true, options: options(), decisionId: optStr(o, "decisionId") };
    case "changes_requested": return { kind, required: true, options: options(), reason: optStr(o, "reason") };
  }
}

export function mapBatchSummary(raw: unknown): BatchSummary {
  const o = obj(raw, "Batch");
  return {
    id: str(o, "id", "Batch"), status: oneOf(o, "status", ["queued", "running", "paused", "completed"] as const, "Batch"), origin: oneOf(o, "origin", ORIGINS, "Batch"),
    issueKeys: strArr(o, "issueKeys", "Batch"), runIds: strArr(o, "runIds", "Batch"), createdAt: str(o, "createdAt", "Batch"),
    startedAt: optStr(o, "startedAt"), endedAt: optStr(o, "endedAt"), statusReason: optStr(o, "statusReason"),
  };
}

/** GET /api/batches/:id */
export function mapBatch(raw: unknown): Batch {
  const o = obj(raw, "Batch");
  return {
    ...mapBatchSummary(o),
    repositoryId: str(o, "repositoryId", "Batch"), rationale: optStr(o, "rationale") ?? "", createdBy: str(o, "createdBy", "Batch"),
    events: arr(o, "events", "Batch").map((e) => { const x = obj(e, "Batch.event"); return { ...x, at: str(x, "at", "event"), event: str(x, "event", "event") } as BatchEvent; }),
    runs: arr(o, "runs", "Batch").map((r): BatchRun => {
      const x = obj(r, "Batch.run");
      return { runId: str(x, "runId", "Batch.run"), issueKey: str(x, "issueKey", "Batch.run"), status: oneOf<Lifecycle>(x, "status", LIFECYCLE, "Batch.run"),
        fixStatus: oneOf<FixStatus>(x, "fixStatus", FIX_STATUSES, "Batch.run"), reason: optStr(x, "reason"), settled: bool(x, "settled", "Batch.run"),
        operatorActions: arr(x, "operatorActions", "Batch.run").map(mapOperatorAction) };
    }),
    current: optStr(o, "current"), operatorActionRequired: o.operatorActionRequired === true,
    reports: Array.isArray(o.reports) ? (o.reports as unknown[]).map((r) => { const x = obj(r, "Batch.report"); return { id: str(x, "id", "report"), generatedAt: str(x, "generatedAt", "report") }; }) : [],
  };
}

export function mapReviewItem(raw: unknown): ReviewItem {
  const o = obj(raw, "ReviewItem");
  const requiredDecision = strArr(o, "requiredDecision", "ReviewItem").filter((d): d is DecisionKind => (DECISIONS as readonly string[]).includes(d));
  const type = oneOf(o, "type", ["run", "pull_request"] as const, "ReviewItem");
  if (type === "pull_request") {
    return { type, runId: str(o, "runId", "ReviewItem"), pullRequestId: str(o, "pullRequestId", "ReviewItem"), status: oneOf(o, "status", PR_STATUSES, "ReviewItem"),
      title: str(o, "title", "ReviewItem"), requiredDecision, since: str(o, "since", "ReviewItem") };
  }
  return { type, runId: str(o, "runId", "ReviewItem"), issueKey: str(o, "issueKey", "ReviewItem"), status: oneOf<Lifecycle>(o, "status", LIFECYCLE, "ReviewItem"),
    fixStatus: oneOf<FixStatus>(o, "fixStatus", FIX_STATUSES, "ReviewItem"), reason: optStr(o, "reason"), held: o.held === true, changesRequested: o.changesRequested === true,
    requiredDecision, since: str(o, "since", "ReviewItem") };
}

/** GET /api/batches/:id/report */
export function mapReport(raw: unknown): MorningReport {
  const o = obj(raw, "MorningReport");
  const s = obj(o.summary, "MorningReport.summary");
  const ev = (x: O) => ({ evidenceId: str(x, "evidenceId", "report item"), at: str(x, "at", "report item") });
  return {
    id: str(o, "id", "MorningReport"), batchId: str(o, "batchId", "MorningReport"), previousReportId: optStr(o, "previousReportId"), generatedAt: str(o, "generatedAt", "MorningReport"),
    origin: oneOf(o, "origin", ["fixture", "live", "mixed"] as const, "MorningReport"), periodStart: str(o, "periodStart", "MorningReport"), periodEnd: str(o, "periodEnd", "MorningReport"),
    summary: {
      batchStatus: oneOf(s, "batchStatus", ["queued", "running", "paused", "completed"] as const, "summary"), selected: num(s, "selected", "summary"), processed: num(s, "processed", "summary"),
      completed: num(s, "completed", "summary"), needsReview: num(s, "needsReview", "summary"), failed: num(s, "failed", "summary"), blocked: num(s, "blocked", "summary"),
      other: Array.isArray(s.other) ? strArr(s, "other", "summary") : [], sonarConfirmed: num(s, "sonarConfirmed", "summary"), prProposals: num(s, "prProposals", "summary"),
      retries: num(s, "retries", "summary"), firstEvidenceAt: optStr(s, "firstEvidenceAt"), lastEvidenceAt: optStr(s, "lastEvidenceAt"),
    },
    items: arr(o, "items", "MorningReport").map((r): ReportItem => {
      const x = obj(r, "ReportItem");
      const sonar = obj(x.sonar, "ReportItem.sonar");
      const sonarStatus = oneOf(sonar, "status", ["confirmed", "not_confirmed", "awaiting_operator_scan", "not_reached"] as const, "ReportItem.sonar");
      const inv = x.investigation ? obj(x.investigation, "investigation") : null;
      const fix = x.fix ? obj(x.fix, "fix") : null;
      const pr = x.pullRequest ? obj(x.pullRequest, "pullRequest") : null;
      return {
        runId: str(x, "runId", "ReportItem"), issueKey: str(x, "issueKey", "ReportItem"), rule: str(x, "rule", "ReportItem"), location: str(x, "location", "ReportItem"),
        severity: oneOf<Severity>(x, "severity", SEVERITIES, "ReportItem"), message: str(x, "message", "ReportItem"),
        status: oneOf<Lifecycle>(x, "status", LIFECYCLE, "ReportItem"), fixStatus: oneOf<FixStatus>(x, "fixStatus", FIX_STATUSES, "ReportItem"), reason: optStr(x, "reason"),
        investigation: inv ? { summary: str(inv, "summary", "investigation"), method: oneOf(inv, "method", ["deterministic", "model"] as const, "investigation"), evidenceId: str(inv, "evidenceId", "investigation") } : null,
        fix: fix ? { changedFiles: strArr(fix, "changedFiles", "fix"), violations: Array.isArray(fix.violations) ? strArr(fix, "violations", "fix") : [], patch: optStr(fix, "patch") ?? "", ...ev(fix) } : null,
        aiClaims: arr(x, "aiClaims", "ReportItem").map((c) => { const y = obj(c, "aiClaim"); return { trust: str(y, "trust", "aiClaim"), summary: str(y, "summary", "aiClaim"), text: optStr(y, "text") ?? "", ...ev(y) }; }),
        containers: arr(x, "containers", "ReportItem").map((c) => { const y = obj(c, "container"); return { trust: str(y, "trust", "container"), container: str(y, "container", "container"), exitCode: optNum(y, "exitCode"), hardened: y.hardened === true, ...ev(y) }; }),
        tests: arr(x, "tests", "ReportItem").map((c) => { const y = obj(c, "test"); return { trust: str(y, "trust", "test"), total: num(y, "total", "test"), passed: num(y, "passed", "test"), failed: num(y, "failed", "test"), passedAll: bool(y, "passedAll", "test"), ...ev(y) }; }),
        sonar: sonarStatus === "confirmed" || sonarStatus === "not_confirmed"
          ? { status: sonarStatus, analysisId: optStr(sonar, "analysisId"), newIssues: num(sonar, "newIssues", "sonar"), ...ev(sonar) }
          : sonarStatus === "awaiting_operator_scan"
            ? { status: sonarStatus, command: str(sonar, "command", "sonar"), projectKey: str(sonar, "projectKey", "sonar"), projectVersion: str(sonar, "projectVersion", "sonar"), evidenceId: str(sonar, "evidenceId", "sonar") }
            : { status: "not_reached" },
        pullRequest: pr ? { id: str(pr, "id", "pullRequest"), status: oneOf(pr, "status", PR_STATUSES, "pullRequest"), title: str(pr, "title", "pullRequest"), branch: str(pr, "branch", "pullRequest"),
          dryRun: pr.dryRun !== false, createdAt: str(pr, "createdAt", "pullRequest") } : null,
        attempts: arr(x, "attempts", "ReportItem").map((a) => { const y = obj(a, "attempt"); return { id: str(y, "id", "attempt"), executor: oneOf(y, "executor", ["tirion", "hardened_docker"] as const, "attempt"),
          attemptNo: num(y, "attemptNo", "attempt"), status: oneOf<Lifecycle>(y, "status", LIFECYCLE, "attempt"), retryDecisionId: optStr(y, "retryDecisionId"), startedAt: optStr(y, "startedAt"), endedAt: optStr(y, "endedAt") }; }),
        recovery: arr(x, "recovery", "ReportItem").map((c) => { const y = obj(c, "recovery"); return { summary: str(y, "summary", "recovery"), ...ev(y) }; }),
        decisions: arr(x, "decisions", "ReportItem").map((c) => { const y = obj(c, "decision"); return { id: str(y, "id", "decision"), decision: oneOf<DecisionKind>(y, "decision", DECISIONS, "decision"),
          actor: str(y, "actor", "decision"), reason: str(y, "reason", "decision"), at: str(y, "at", "decision"), consumedAt: optStr(y, "consumedAt"), consumedBy: optStr(y, "consumedBy") }; }),
        review: x.review ? mapReview(obj(x.review, "ReportItem.review")) : null,
        ladder: mapLadder(x.ladder), risks: Array.isArray(x.risks) ? strArr(x, "risks", "ReportItem") : [],
        requiredActions: arr(x, "requiredActions", "ReportItem").map(mapOperatorAction),
      };
    }),
    markdown: optStr(o, "markdown"),
  };
}

/** GET /api/source + GET /api/health → integrations. States the backend does not report stay "unknown". */
export function mapSource(sourceRaw: unknown, healthRaw: unknown | null): SourceInfo {
  const src = obj(sourceRaw, "Source");
  const mode = oneOf(src, "mode", ORIGINS, "Source");
  const sonar = src.sonar && typeof src.sonar === "object" ? (src.sonar as O) : {};
  const gh = src.github && typeof src.github === "object" ? (src.github as O) : {};
  const health = healthRaw && typeof healthRaw === "object" ? (healthRaw as O) : null;
  const adapters = health?.adapters && typeof health.adapters === "object" ? (health.adapters as Record<string, O>) : {};
  const adapter = (k: string) => adapters[k] ?? null;
  const originOf = (x: O | null): Integration["origin"] => (x?.origin === "fixture" || x?.origin === "live" ? x.origin : null);
  const integrity = health?.evidenceIntegrity && typeof health.evidenceIntegrity === "object" ? (health.evidenceIntegrity as O) : null;
  const sonarErr = sonar.error && typeof sonar.error === "object" ? (sonar.error as O) : null;
  return {
    mode,
    integrations: [
      { id: "sonarqube", label: "SonarQube", state: sonar.reachable === true ? "connected" : sonar.reachable === false ? "unreachable" : "unknown",
        implementation: optStr(sonar, "implementation"), origin: originOf(sonar),
        detail: sonar.reachable === false ? `Unreachable: ${optStr(sonarErr ?? {}, "code") ?? "error"}` : sonar.reachable === true ? "Reachable (read-only)" : "Not reported" },
      { id: "github", label: "GitHub", state: gh.dryRun === true ? "dry_run" : "unknown", implementation: optStr(gh, "implementation"), origin: null,
        detail: gh.dryRun === true ? "Dry-run only: no pull request is ever created" : "Not reported as dry-run; no live adapter is known" },
      { id: "tirion", label: "Tirion", state: "unknown", implementation: optStr(adapter("tirion") ?? {}, "implementation"), origin: originOf(adapter("tirion")), detail: "Backend reports the adapter, not its reachability" },
      { id: "docker", label: "Docker sandbox", state: "unknown", implementation: optStr(adapter("docker") ?? {}, "implementation"), origin: originOf(adapter("docker")), detail: "Backend reports the adapter, not its reachability" },
    ],
    evidenceIntegrity: integrity ? { ok: integrity.ok === true, mismatched: Array.isArray(integrity.mismatched) ? integrity.mismatched.length : 0 } : null,
    approvedModels: null,
  };
}

function mapReview(o: O): NonNullable<ReportItem["review"]> {
  const f = o.followUp ? obj(o.followUp, "review.followUp") : null;
  return {
    held: o.held === true, changesRequested: o.changesRequested === true, supersededByRunId: optStr(o, "supersededByRunId"),
    followUp: f ? { id: str(f, "id", "followUp"), status: oneOf<Lifecycle>(f, "status", LIFECYCLE, "followUp"), fixStatus: oneOf<FixStatus>(f, "fixStatus", FIX_STATUSES, "followUp") } : null,
  };
}

/** POST /api/runs/:id/decisions response (run and PR decisions). */
export function mapDecisionResult(raw: unknown): DecisionResult {
  const o = obj(raw, "DecisionResult");
  const d = obj(o.decision, "DecisionResult.decision");
  const applied = o.applied ? obj(o.applied, "DecisionResult.applied") : null;
  const run = o.run ? obj(o.run, "DecisionResult.run") : null;
  const follow = o.followUpRun ? obj(o.followUpRun, "DecisionResult.followUpRun") : null;
  return {
    decisionId: str(d, "id", "decision"), evidenceId: str(o, "evidenceId", "DecisionResult"),
    actor: optStr(o, "actor") ?? optStr(d, "actor"),
    applied: applied ? { subjectType: oneOf(applied, "subjectType", ["run", "pr"] as const, "applied"), subjectId: str(applied, "subjectId", "applied"), status: str(applied, "status", "applied") } : null,
    run: run ? { status: oneOf<Lifecycle>(run, "status", LIFECYCLE, "run"), fixStatus: oneOf<FixStatus>(run, "fixStatus", FIX_STATUSES, "run"), held: run.held === true,
      changesRequested: run.changesRequested === true, supersededByRunId: optStr(run, "supersededByRunId") } : null,
    followUpRun: follow ? { id: str(follow, "id", "followUpRun"), status: oneOf<Lifecycle>(follow, "status", LIFECYCLE, "followUpRun") } : null,
    pendingForHost: o.pendingForHost === true, note: optStr(o, "note"),
  };
}

/** GET /api/runs/:id/workflow. Host step details and lineage are not surfaced. */
export function mapWorkflow(raw: unknown): RunWorkflow {
  const o = obj(raw, "RunWorkflow");
  return {
    runId: str(o, "runId", "RunWorkflow"),
    hostRuns: arr(o, "hostRuns", "RunWorkflow").map((h): HostRunRecord => {
      const x = obj(h, "hostRun");
      return { phase: str(x, "phase", "hostRun"), at: str(x, "at", "hostRun"), omegaStatus: optStr(x, "omegaStatus"), guard: optStr(x, "guard"), error: optStr(x, "error") };
    }),
    pendingDecisions: arr(o, "pendingDecisions", "RunWorkflow").map((p) => {
      const x = obj(p, "pendingDecision");
      return { id: str(x, "id", "pendingDecision"), decision: oneOf<DecisionKind>(x, "decision", DECISIONS, "pendingDecision"), createdAt: optStr(x, "createdAt") ?? "" };
    }),
    reanalysisRequested: o.reanalysisRequest !== null && o.reanalysisRequest !== undefined,
  };
}

/** Launch acknowledgement. The pid is deliberately dropped. */
export function mapLaunch(raw: unknown): LaunchResult {
  const o = obj(raw, "LaunchResult");
  return { accepted: bool(o, "accepted", "LaunchResult"), phase: str(o, "phase", "LaunchResult") };
}
