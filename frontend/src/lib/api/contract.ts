import type {
  Batch, BatchSummary, DecisionKind, FixStatus, HostPhase, Lifecycle, MorningReport, PrStatus, Repository, ReviewItem, Run, RunDetail,
  RunWorkflow, SonarIssue, SourceInfo,
} from "@/lib/domain/types";

/** Shell-level context for every page. */
export interface AppContext {
  dataSource: "mock" | "http";
  /** Mock scenario id and options, only in mock mode. */
  scenario?: string;
  scenarios?: { id: string; label: string }[];
  /** Mock: the snapshot time. HTTP: the time the request was served. */
  asOf: string;
  source: SourceInfo;
  repositories: Repository[];
  reviewCount: number;
  /** Latest batch that is running or paused. */
  activeBatch: { id: string; status: "running" | "paused" } | null;
}

export interface IssueDetail {
  issue: SonarIssue;
  /** GET /api/issues/:key `runs`: id, status and fix status of every run for this issue. */
  runs: Pick<Run, "id" | "status" | "fixStatus">[];
}

export interface ReportListing {
  id: string;
  batchId: string | null;
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  origin: MorningReport["origin"];
  itemCount: number;
}

/**
 * POST /api/runs/:id/decisions body. There is no actor field: the backend records its own
 * server-side operator label (NIGHTOPS_OPERATOR_LABEL) and ignores any client-supplied actor.
 */
export interface DecisionInput {
  decision: DecisionKind;
  reason: string;
  subjectType?: "run" | "pr";
  subjectId?: string;
  /** Status the decider was looking at; the backend refuses with 409 if it has changed. */
  expectedStatus?: Lifecycle | PrStatus;
}

/** What the backend says happened. A recorded decision is not necessarily an applied state change. */
export interface DecisionResult {
  decisionId: string;
  evidenceId: string;
  /** Label the backend recorded as the actor (not authentication). */
  actor: string | null;
  /** The transition the backend applied, or null when nothing transitioned. */
  applied: { subjectType: "run" | "pr"; subjectId: string; status: string } | null;
  /** Run state after the decision, as returned by the backend (run decisions only). */
  run: { status: Lifecycle; fixStatus: FixStatus; held: boolean; changesRequested: boolean; supersededByRunId: string | null } | null;
  followUpRun: { id: string; status: Lifecycle } | null;
  /** Recorded for the workflow host: takes effect only when the guarded phase runs. */
  pendingForHost: boolean;
  note: string | null;
}

/** POST /api/runs/:id/workflow and POST /api/batches/:id/start: a host process was launched, nothing more. */
export interface LaunchResult {
  accepted: boolean;
  phase: string;
}

/**
 * The only data surface pages use. Each method maps to an existing backend endpoint
 * (nightops/src/api/server.js); nothing here assumes an endpoint that does not exist.
 * get* methods return null on 404; other backend errors throw ApiError.
 */
export interface NightOpsApi {
  getContext(): Promise<AppContext>;
  getSource(): Promise<SourceInfo>; //                     GET /api/source + GET /api/health
  getRepository(id: string): Promise<Repository | null>; // GET /api/repositories/:id
  listIssues(): Promise<SonarIssue[]>; //                  GET /api/issues
  getIssue(key: string): Promise<IssueDetail | null>; //   GET /api/issues/:key
  listRuns(): Promise<Run[]>; //                           GET /api/runs
  getRun(id: string): Promise<RunDetail | null>; //        GET /api/runs/:id
  listBatches(): Promise<BatchSummary[]>; //               GET /api/batches
  getBatch(id: string): Promise<Batch | null>; //          GET /api/batches/:id
  listReviewItems(): Promise<ReviewItem[]>; //             GET /api/review-queue
  listReports(): Promise<ReportListing[]>; //              GET /api/reports
  getBatchReport(batchId: string): Promise<MorningReport | null>; // GET /api/batches/:id/report (latest version)
  getReport(id: string): Promise<MorningReport | null>; //  GET /api/reports/:id (any version)
  getRunWorkflow(runId: string): Promise<RunWorkflow | null>; // GET /api/runs/:id/workflow
  // Writes. Server-side only (called from server actions); the browser never reaches the backend.
  recordDecision(runId: string, input: DecisionInput): Promise<DecisionResult>; // POST /api/runs/:id/decisions
  startRunPhase(runId: string, phase: HostPhase): Promise<LaunchResult>; //       POST /api/runs/:id/workflow
  startBatch(batchId: string): Promise<LaunchResult>; //                          POST /api/batches/:id/start
  generateBatchReport(batchId: string): Promise<MorningReport>; //                POST /api/batches/:id/report (always a new version)
}
