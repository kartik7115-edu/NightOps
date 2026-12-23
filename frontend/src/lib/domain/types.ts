/**
 * NightOps frontend domain model, aligned with the backend (nightops/src/domain/models.js, states.js).
 *
 *   Batch          one overnight execution; orders 2–3 runs, processed one after another
 *   Run            the processing of ONE SonarQube issue
 *   SonarIssue     the original SonarQube finding
 *   Attempt        one Tirion launch or one hardened container job (non-idempotent)
 *   Evidence       append-only proof, with the backend's trust label
 *   MorningReport  batch-level report built from persisted records
 *
 * Optional/nullable fields mean "the backend did not provide this". UI code must show
 * such values as unavailable, never fill them in. Timestamps are ISO-8601 strings.
 */

// ── Backend lifecycle states (shared by Run, RunStage, ExecutionAttempt) ──────────────
export const LIFECYCLE = ["queued", "running", "succeeded", "failed", "blocked", "cancelled", "needs_review", "indeterminate"] as const;
export type Lifecycle = (typeof LIFECYCLE)[number];

export type Origin = "fixture" | "live";

// ── Fix verification ladder (backend FIX machine) ─────────────────────────────────────
export const FIX_STATUSES = ["none", "generated", "tests_passed", "sonar_verified", "human_approved", "rejected"] as const;
export type FixStatus = (typeof FIX_STATUSES)[number];

/** The five claims the backend allows a UI to make about a fix, each backed by evidence ids. */
export const LADDER_RUNGS = ["aiGenerated", "containerExecuted", "testsPassed", "sonarConfirmed", "humanApproved"] as const;
export type LadderRung = (typeof LADDER_RUNGS)[number];
export type VerificationLadder = Record<LadderRung, { value: boolean; evidenceIds: string[] }>;

// ── Evidence and trust ────────────────────────────────────────────────────────────────
export const EVIDENCE_KINDS = ["ai_claim", "container_execution", "test_result", "sonar_verification", "human_decision", "reconciliation", "system_observation"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export type EvidenceSubject = "run" | "stage" | "attempt" | "fix" | "pr" | "issue" | "repository";
/** How far a record can be relied on, derived from the backend trust label. */
export type TrustLevel = "claim" | "observed" | "derived" | "authoritative" | "unknown";

export interface Evidence {
  id: string;
  runId: string | null;
  subjectType: EvidenceSubject;
  subjectId: string;
  kind: EvidenceKind;
  origin: Origin;
  /** Adapter that produced it, e.g. "hardened-docker", "tirion/google/gemini-3.5-flash-lite". */
  source: string;
  summary: string;
  payload: Record<string, unknown>;
  sha256: string;
  recordedBy: string;
  createdAt: string;
  /** Backend trust label, verbatim, e.g. "claim (unverified model output)". Null if the backend sent none. */
  trust: string | null;
  trustLevel: TrustLevel;
}

// ── Repository and issues ─────────────────────────────────────────────────────────────
export type Language = "python" | "typescript" | "javascript" | "unknown";
export type Severity = "BLOCKER" | "CRITICAL" | "MAJOR" | "MINOR" | "INFO";
export type IssueType = "BUG" | "VULNERABILITY" | "CODE_SMELL" | "SECURITY_HOTSPOT";
export type SonarStatus = "OPEN" | "CONFIRMED" | "REOPENED" | "RESOLVED" | "CLOSED";

export interface Repository {
  id: string;
  name: string;
  provider: "local" | "github";
  defaultBranch: string;
  sonarProjectKey: string | null;
  language: string | null;
  origin: Origin;
  /** Where the CODE comes from: "fixture-sample" = synthetic sample code; null when the backend did not say. */
  codeProvenance: "fixture-sample" | "real" | null;
  createdAt: string;
  /** Present only from GET /api/repositories/:id. */
  issueCount?: number;
  issuesBySeverity?: Partial<Record<Severity, number>>;
}

export interface SonarIssue {
  key: string;
  repositoryId: string;
  /** Backend field `rule`, e.g. "javascript:S6679". */
  rule: string;
  severity: Severity;
  type: IssueType;
  message: string;
  /** SonarQube component key, e.g. "project:src/money.js". */
  component: string;
  filePath: string;
  line: number | null;
  effortMinutes: number | null;
  status: SonarStatus;
  tags: string[];
  origin: Origin;
  fetchedAt: string;
  /** Derived from the rule prefix; "unknown" when the prefix is not recognised. */
  language: Language;
}

// ── Run (one issue) and its records ───────────────────────────────────────────────────
export const STAGE_KINDS = ["investigate", "plan", "develop", "test", "verify", "pull_request", "review"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export interface RunStage {
  id: string;
  kind: StageKind;
  order: number;
  status: Lifecycle;
  startedAt: string | null;
  endedAt: string | null;
}

export interface Attempt {
  id: string;
  stageId: string;
  attemptNo: number;
  executor: "tirion" | "hardened_docker";
  status: Lifecycle;
  sessionId: string | null;
  containerNames: string[];
  previousAttemptId: string | null;
  retryDecisionId: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface Investigation {
  id: string;
  summary: string;
  rootCause: string | null;
  affectedFiles: string[];
  risk: "low" | "medium" | "high";
  /** "model" means the investigation is an AI claim. */
  method: "deterministic" | "model";
  evidenceId: string;
  createdAt: string;
}

export interface ExecutionPlan {
  id: string;
  steps: { order: number; description: string; stage: StageKind }[];
  allowedFiles: string[];
  createdAt: string;
}

export interface TestResult {
  id: string;
  attemptId: string;
  evidenceId: string;
  total: number;
  passed: number;
  failed: number;
  passedAll: boolean;
  createdAt: string;
}

export interface VerificationResult {
  id: string;
  issueResolved: boolean;
  newIssues: number;
  analysisId: string | null;
  evidenceId: string;
  createdAt: string;
}

export type PrStatus = "proposed" | "approved_for_creation" | "created" | "rejected" | "closed";
/**
 * A pull-request PROPOSAL. Unless `githubNumber` is set, nothing exists on GitHub:
 * `dryRun` is true and the UI must say so.
 */
export interface PullRequestProposal {
  id: string;
  status: PrStatus;
  title: string;
  body: string;
  branch: string;
  baseBranch: string;
  githubNumber: number | null;
  url: string | null;
  dryRun: boolean;
  createdAt: string;
  updatedAt: string;
}

export const DECISIONS = ["approve", "reject", "retry", "resume", "hold", "cancel", "unblock", "request_changes"] as const;
export type DecisionKind = (typeof DECISIONS)[number];

export interface HumanDecision {
  id: string;
  subjectType: "run" | "pr" | "attempt" | "fix" | "stage";
  subjectId: string;
  decision: DecisionKind;
  actor: string;
  reason: string;
  createdAt: string;
  consumedAt: string | null;
  consumedBy: string | null;
}

export interface Transition {
  id: string;
  machine: "run" | "stage" | "attempt" | "fix" | "pr";
  subjectId: string;
  from: string;
  to: string;
  evidenceIds: string[];
  actor: string;
  at: string;
}

export interface Run {
  id: string;
  repositoryId: string;
  issueKey: string;
  status: Lifecycle;
  statusReason: string | null;
  fixStatus: FixStatus;
  model: string;
  origin: Origin;
  createdAt: string;
  updatedAt: string;
  previousRunId: string | null;
  supersededByRunId: string | null;
  /** A human "hold" decision is in force: nothing continues until resume/retry/cancel. */
  held: boolean;
  /** A human requested changes: only an explicit retry (follow-up run), reject or cancel applies. */
  changesRequested: boolean;
}

/** GET /api/runs/:id — a run with every record the backend holds for it. */
export interface RunDetail {
  run: Run;
  repository: Repository | null;
  issue: SonarIssue | null;
  stages: RunStage[];
  attempts: Attempt[];
  investigations: Investigation[];
  plans: ExecutionPlan[];
  testResults: TestResult[];
  verifications: VerificationResult[];
  pullRequests: PullRequestProposal[];
  decisions: HumanDecision[];
  transitions: Transition[];
  evidence: Evidence[];
  verificationLadder: VerificationLadder;
}

// ── Batch (one overnight execution) ───────────────────────────────────────────────────
export type BatchStatus = "queued" | "running" | "paused" | "completed";

export type OperatorAction =
  | { kind: "sonar_scan"; required: true; waiting: boolean; command: string; projectKey: string; projectVersion: string; evidenceId: string; then: string }
  | { kind: "reconcile"; required: true; command: string; then: string }
  | { kind: "in_progress"; required: false; note: string }
  | { kind: "decide"; required: true; options: DecisionKind[]; reason: string | null }
  | { kind: "review"; required: true; options: DecisionKind[]; reason: string | null }
  | { kind: "held"; required: true; options: DecisionKind[]; decisionId: string | null }
  | { kind: "changes_requested"; required: true; options: DecisionKind[]; reason: string | null };

export interface BatchRun {
  runId: string;
  issueKey: string;
  status: Lifecycle;
  fixStatus: FixStatus;
  reason: string | null;
  settled: boolean;
  operatorActions: OperatorAction[];
}

export interface BatchEvent {
  at: string;
  event: string;
  runId?: string;
  [key: string]: unknown;
}

export interface BatchSummary {
  id: string;
  status: BatchStatus;
  origin: Origin;
  issueKeys: string[];
  runIds: string[];
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  statusReason: string | null;
}

export interface Batch extends BatchSummary {
  repositoryId: string;
  rationale: string;
  createdBy: string;
  events: BatchEvent[];
  runs: BatchRun[];
  current: string | null;
  operatorActionRequired: boolean;
  reports: { id: string; generatedAt: string }[];
}

// ── Review queue (GET /api/review-queue) ──────────────────────────────────────────────
export type ReviewItem =
  | {
      type: "run";
      runId: string;
      issueKey: string;
      status: Lifecycle;
      fixStatus: FixStatus;
      reason: string | null;
      held: boolean;
      changesRequested: boolean;
      requiredDecision: DecisionKind[];
      since: string;
    }
  | {
      type: "pull_request";
      runId: string;
      pullRequestId: string;
      status: PrStatus;
      title: string;
      requiredDecision: DecisionKind[];
      since: string;
    };

// ── Morning Report (batch-level; GET /api/batches/:id/report) ─────────────────────────
export interface ReportItem {
  runId: string;
  issueKey: string;
  rule: string;
  location: string;
  severity: Severity;
  message: string;
  status: Lifecycle;
  fixStatus: FixStatus;
  reason: string | null;
  investigation: { summary: string; method: "deterministic" | "model"; evidenceId: string } | null;
  fix: { changedFiles: string[]; violations: string[]; patch: string; evidenceId: string; at: string } | null;
  aiClaims: { trust: string; summary: string; text: string; evidenceId: string; at: string }[];
  containers: { trust: string; container: string; exitCode: number | null; hardened: boolean; evidenceId: string; at: string }[];
  tests: { trust: string; total: number; passed: number; failed: number; passedAll: boolean; evidenceId: string; at: string }[];
  sonar:
    | { status: "confirmed" | "not_confirmed"; analysisId: string | null; newIssues: number; evidenceId: string; at: string }
    | { status: "awaiting_operator_scan"; command: string; projectKey: string; projectVersion: string; evidenceId: string }
    | { status: "not_reached" };
  pullRequest: { id: string; status: PrStatus; title: string; branch: string; dryRun: boolean; createdAt: string } | null;
  attempts: { id: string; executor: Attempt["executor"]; attemptNo: number; status: Lifecycle; retryDecisionId: string | null; startedAt: string | null; endedAt: string | null }[];
  recovery: { summary: string; evidenceId: string; at: string }[];
  decisions: { id: string; decision: DecisionKind; actor: string; reason: string; at: string; consumedAt: string | null; consumedBy: string | null }[];
  /** M1-D review state; null when the backend report predates it. */
  review: { held: boolean; changesRequested: boolean; supersededByRunId: string | null; followUp: { id: string; status: Lifecycle; fixStatus: FixStatus } | null } | null;
  ladder: VerificationLadder;
  risks: string[];
  requiredActions: OperatorAction[];
}

export interface MorningReport {
  id: string;
  batchId: string;
  /** Reports are never rewritten: a regenerated report links to the one it supersedes. */
  previousReportId: string | null;
  generatedAt: string;
  origin: Origin | "mixed";
  periodStart: string;
  periodEnd: string;
  summary: {
    batchStatus: BatchStatus;
    selected: number;
    processed: number;
    completed: number;
    needsReview: number;
    failed: number;
    blocked: number;
    other: string[];
    sonarConfirmed: number;
    prProposals: number;
    retries: number;
    firstEvidenceAt: string | null;
    lastEvidenceAt: string | null;
  };
  items: ReportItem[];
  markdown: string | null;
}

// ── Workflow host (GET /api/runs/:id/workflow) ────────────────────────────────────────
export type HostPhase = "run" | "resolve" | "guarded";
export interface HostRunRecord {
  phase: string;
  at: string;
  omegaStatus: string | null;
  /** Guard refusal reason recorded by the host, when it refused to proceed. */
  guard: string | null;
  error: string | null;
}
export interface RunWorkflow {
  runId: string;
  hostRuns: HostRunRecord[];
  /** Unconsumed retry / resume / unblock decisions the guarded phase may use. */
  pendingDecisions: { id: string; decision: DecisionKind; createdAt: string }[];
  reanalysisRequested: boolean;
}

// ── Source and health (GET /api/source, GET /api/health) ─────────────────────────────
export type IntegrationState = "connected" | "unreachable" | "dry_run" | "unknown";
export interface Integration {
  id: "sonarqube" | "github" | "tirion" | "docker";
  label: string;
  state: IntegrationState;
  /** Implementation name reported by the backend, e.g. "SonarQubeHttpAdapter"; null when not reported. */
  implementation: string | null;
  origin: Origin | null;
  detail: string;
}

export interface SourceInfo {
  mode: Origin;
  integrations: Integration[];
  evidenceIntegrity: { ok: boolean; mismatched: number } | null;
  /** The backend API does not expose its approved-model list; null means "not reported". */
  approvedModels: { primary: string; manualFallback: string } | null;
}
