// @ts-check
// NightOps domain models: JSDoc types for editors + runtime validators used at every persistence and API boundary.
import { schema } from "./schema.js";
import { LIFECYCLE_STATES, EVIDENCE_KINDS, FIX, PR } from "./states.js";

export const APPROVED_MODELS = Object.freeze(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]); // primary, manual fallback
export const PRIMARY_MODEL = APPROVED_MODELS[0];
const ORIGIN = ["enum", "fixture", "live"];
const LIFECYCLE = ["enum", ...LIFECYCLE_STATES];
const STAGE_KINDS = ["investigate", "plan", "develop", "test", "verify", "pull_request", "review"];
export const STAGE_ORDER = STAGE_KINDS;
export const DECISIONS = ["approve", "reject", "retry", "resume", "hold", "cancel", "unblock", "request_changes"];

/** @typedef {"fixture"|"live"} Origin */
/** @typedef {"queued"|"running"|"succeeded"|"failed"|"blocked"|"cancelled"|"needs_review"|"indeterminate"} Lifecycle */

/** @typedef {{id:string,name:string,provider:"local"|"github",defaultBranch:string,localPath?:string,remoteUrl?:string,sonarProjectKey?:string,language?:string,origin:Origin,createdAt:string}} Repository */
export const Repository = schema("Repository", {
  id: "string", name: "string", provider: ["enum", "local", "github"], defaultBranch: "string", localPath: "string?", remoteUrl: "string?",
  sonarProjectKey: "string?", language: "string?", origin: ORIGIN, createdAt: "iso",
  // where the CODE comes from (independent of whether issue data is live): fixture-sample = synthetic NightOps fixture code
  codeProvenance: ["enum", "fixture-sample", "real", undefined], sourcePath: "string?",
});

/** @typedef {{key:string,repositoryId:string,rule:string,severity:string,type:string,message:string,component:string,filePath:string,line?:number,effortMinutes?:number,status:string,tags:string[],origin:Origin,fetchedAt:string}} SonarIssue */
export const SonarIssue = schema("SonarIssue", {
  key: "string", repositoryId: "string", rule: "string", severity: ["enum", "BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"],
  type: ["enum", "BUG", "VULNERABILITY", "CODE_SMELL", "SECURITY_HOTSPOT"], message: "string", component: "string", filePath: "string",
  line: "integer?", effortMinutes: "integer?", status: ["enum", "OPEN", "CONFIRMED", "REOPENED", "RESOLVED", "CLOSED"], tags: { array: "string" },
  origin: ORIGIN, fetchedAt: "iso",
});

/** @typedef {{id:string,repositoryId:string,issueKeys:string[],rationale:string,selectedBy:"human"|"policy",createdAt:string}} IssueSelection */
export const IssueSelection = schema("IssueSelection", {
  id: "string", repositoryId: "string", issueKeys: { array: "string" }, rationale: "string", selectedBy: ["enum", "human", "policy"], createdAt: "iso",
});

/** An investigation cites its evidence; method says whether it was derived deterministically (SonarQube + source) or by a model (an AI claim). */
/** @typedef {{id:string,runId:string,issueKey:string,summary:string,rootCause?:string,affectedFiles:string[],risk:"low"|"medium"|"high",method:"deterministic"|"model",evidenceId:string,createdAt:string}} Investigation */
export const Investigation = schema("Investigation", {
  id: "string", runId: "string", issueKey: "string", summary: "string", rootCause: "string?", affectedFiles: { array: "string" },
  risk: ["enum", "low", "medium", "high"], method: ["enum", "deterministic", "model"], evidenceId: "string", createdAt: "iso",
});

/** Plans contain no free-form commands: test execution is the fixed `run_tests` tool of the hardened launcher. */
/** @typedef {{id:string,runId:string,investigationId:string,steps:{order:number,description:string,stage:string}[],allowedFiles:string[],testTool:"run_tests",createdAt:string,approvedByDecisionId?:string}} ExecutionPlan */
export const ExecutionPlan = schema("ExecutionPlan", {
  id: "string", runId: "string", investigationId: "string",
  steps: { array: { object: { order: "integer", description: "string", stage: ["enum", ...STAGE_KINDS] } } },
  allowedFiles: { array: "string" }, testTool: ["enum", "run_tests"], createdAt: "iso", approvedByDecisionId: "string?",
});

/** @typedef {{id:string,repositoryId:string,selectionId:string,issueKey:string,status:Lifecycle,statusReason?:string,fixStatus:string,model:string,origin:Origin,omegaRunId?:string,createdAt:string,updatedAt:string}} Run */
export const Run = schema("Run", {
  id: "string", repositoryId: "string", selectionId: "string", issueKey: "string", status: LIFECYCLE, statusReason: "string?",
  fixStatus: ["enum", ...Object.values(FIX)], model: ["enum", ...APPROVED_MODELS], origin: ORIGIN, omegaRunId: "string?", createdAt: "iso", updatedAt: "iso",
  // review bookkeeping (set only by RunService.applyRunDecision, always alongside human_decision evidence)
  heldByDecisionId: "string?", changesRequestedDecisionId: "string?", previousRunId: "string?", supersededByRunId: "string?", retryDecisionId: "string?",
});

/** @typedef {{id:string,runId:string,kind:string,order:number,status:Lifecycle,startedAt?:string,endedAt?:string}} RunStage */
export const RunStage = schema("RunStage", {
  id: "string", runId: "string", kind: ["enum", ...STAGE_KINDS], order: "integer", status: LIFECYCLE, startedAt: "iso?", endedAt: "iso?",
});

/** @typedef {{id:string,runId:string,stageId:string,attemptNo:number,executor:"tirion"|"hardened_docker",idempotent:false,status:Lifecycle,sessionId?:string,containerNames:string[],previousAttemptId?:string,retryDecisionId?:string,startedAt?:string,endedAt?:string}} ExecutionAttempt */
export const ExecutionAttempt = schema("ExecutionAttempt", {
  id: "string", runId: "string", stageId: "string", attemptNo: "integer", executor: ["enum", "tirion", "hardened_docker"],
  idempotent: ["enum", false], status: LIFECYCLE, sessionId: "string?", containerNames: { array: "string" },
  previousAttemptId: "string?", retryDecisionId: "string?", startedAt: "iso?", endedAt: "iso?",
});

/** Test results are parsed from a hardened container execution, never from model text. */
/** @typedef {{id:string,runId:string,attemptId:string,evidenceId:string,total:number,passed:number,failed:number,passedAll:boolean,createdAt:string}} TestResult */
export const TestResult = schema("TestResult", {
  id: "string", runId: "string", attemptId: "string", evidenceId: "string", total: "integer", passed: "integer", failed: "integer", passedAll: "boolean", createdAt: "iso",
});

/** @typedef {{id:string,runId:string,issueKey:string,method:"sonarqube",issueResolved:boolean,newIssues:number,analysisId?:string,evidenceId:string,createdAt:string}} VerificationResult */
export const VerificationResult = schema("VerificationResult", {
  id: "string", runId: "string", issueKey: "string", method: ["enum", "sonarqube"], issueResolved: "boolean", newIssues: "integer",
  analysisId: "string?", evidenceId: "string", createdAt: "iso",
});

/** @typedef {{id:string,runId:string,status:string,title:string,body:string,branch:string,baseBranch:string,githubNumber?:number,url?:string,approvalDecisionId?:string,createdAt:string,updatedAt:string}} PullRequest */
export const PullRequest = schema("PullRequest", {
  id: "string", runId: "string", status: ["enum", ...Object.values(PR)], title: "string", body: "string", branch: "string", baseBranch: "string",
  githubNumber: "integer?", url: "string?", approvalDecisionId: "string?", createdAt: "iso", updatedAt: "iso",
});

/** @typedef {{id:string,runId:string,subjectType:"run"|"pr"|"attempt"|"fix"|"stage",subjectId:string,decision:string,actor:string,reason:string,createdAt:string}} HumanDecision */
export const HumanDecision = schema("HumanDecision", {
  id: "string", runId: "string", subjectType: ["enum", "run", "pr", "attempt", "fix", "stage"], subjectId: "string",
  decision: ["enum", ...DECISIONS], actor: "string", reason: "string", createdAt: "iso",
  consumedAt: "iso?", consumedBy: "string?", // single-use: retry/resume decisions are consumed exactly by one action
});

/** @typedef {{id:string,generatedAt:string,periodStart:string,periodEnd:string,summary:object,items:object[],markdown:string,origin:Origin|"mixed"}} MorningReport */
export const MorningReport = schema("MorningReport", {
  id: "string", generatedAt: "iso", periodStart: "iso", periodEnd: "iso", summary: "json", items: { array: "json" }, markdown: "string",
  origin: ["enum", "fixture", "live", "mixed"], batchId: "string?", previousReportId: "string?",
});

/** A bounded overnight batch: 2–3 runs processed strictly one after another. Run state lives in the runs; the batch only orders them. */
export const BATCH_STATUS = ["queued", "running", "paused", "completed"];
export const Batch = schema("Batch", {
  id: "string", repositoryId: "string", issueKeys: { array: "string" }, runIds: { array: "string" }, status: ["enum", ...BATCH_STATUS],
  origin: ORIGIN, rationale: "string", createdBy: "string", createdAt: "iso", startedAt: "iso?", endedAt: "iso?", statusReason: "string?",
  runnerPid: "integer?", events: { array: "json" },
});

/** Evidence is append-only. `sha256` is computed over the canonical payload. `source` names the adapter that produced it. */
/** @typedef {{id:string,runId?:string,subjectType:string,subjectId:string,kind:string,origin:Origin,source:string,summary:string,payload:object,sha256:string,recordedBy:string,createdAt:string}} Evidence */
export const Evidence = schema("Evidence", {
  id: "string", runId: "string?", subjectType: ["enum", "run", "stage", "attempt", "fix", "pr", "issue", "repository"], subjectId: "string",
  kind: ["enum", ...EVIDENCE_KINDS], origin: ORIGIN, source: "string", summary: "string", payload: "json", sha256: "string", recordedBy: "string", createdAt: "iso",
});

/** @typedef {{id:string,machine:string,subjectId:string,runId?:string,from:string,to:string,evidenceIds:string[],actor:string,at:string}} Transition */
export const Transition = schema("Transition", {
  id: "string", machine: ["enum", "run", "stage", "attempt", "fix", "pr"], subjectId: "string", runId: "string?", from: "string", to: "string",
  evidenceIds: { array: "string" }, actor: "string", at: "iso",
});

export const MODELS = { Repository, SonarIssue, IssueSelection, Investigation, ExecutionPlan, Run, RunStage, ExecutionAttempt, TestResult,
  VerificationResult, PullRequest, HumanDecision, MorningReport, Evidence, Transition, Batch };
