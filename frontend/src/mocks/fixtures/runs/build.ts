import type {
  Attempt, Evidence, EvidenceKind, EvidenceSubject, FixStatus, HumanDecision, Lifecycle, PullRequestProposal,
  RunDetail, RunStage, StageKind, TestResult, Transition, VerificationLadder, VerificationResult,
} from "@/lib/domain/types";
import { STAGE_KINDS } from "@/lib/domain/types";
import { BACKEND_TRUST, trustLevel } from "@/lib/domain/trust";
import { ISSUE_BY_KEY } from "../issues";
import { REPO } from "../repo";

/** IST wall-clock → backend-style UTC ISO string. */
export function ist(date: string, time: string): string {
  return new Date(`${date}T${time.length === 5 ? `${time}:00` : time}+05:30`).toISOString();
}

type Span = [status: Lifecycle, start?: string, end?: string];

export interface RunSpec {
  id: string;
  issueKey: string;
  date: string; // IST date of the night's events
  created: string;
  stages: Partial<Record<StageKind, Span>>;
  develop?: {
    start: string; end?: string; status: Lifecycle;
    providerRequests?: number; claim?: string; changedFiles?: string[]; patch?: string; lostAt?: string;
  };
  test?: { start: string; end: string; total: number; passed: number };
  scan?: { requestedAt: string; projectVersion: string; foundAt?: string; analysisId?: string; resolved?: boolean; newIssues?: number };
  pr?: { at: string; title: string; branch: string; status: PullRequestProposal["status"] };
  decisions?: { decision: HumanDecision["decision"]; at: string; actor: string; reason: string; subjectType?: HumanDecision["subjectType"] }[];
  reconcile?: { at: string; summary: string };
  status: Lifecycle;
  statusReason: string | null;
  fixStatus: FixStatus;
}

const SECURITY = {
  image: "sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f",
  user: "1000:1000", networkMode: "none", privileged: false, readonlyRootfs: true, capDrop: ["ALL"],
  securityOpt: ["no-new-privileges:true"], pidsLimit: 64, memory: 268435456, nanoCpus: 1000000000,
};

/** Builds a RunDetail the way the backend records one, evidence in time order. Only events that happened are recorded. */
export function buildRun(spec: RunSpec): RunDetail {
  const t = (time: string) => ist(spec.date, time);
  const short = spec.id.slice(4, 12);
  const issue = ISSUE_BY_KEY[spec.issueKey] ?? null;
  const evidence: Evidence[] = [];
  let n = 0;
  const ev = (kind: EvidenceKind, subjectType: EvidenceSubject, subjectId: string, at: string, source: string, summary: string, payload: Record<string, unknown>): string => {
    const id = `ev_${short}${String(++n).padStart(2, "0")}`;
    evidence.push({
      id, runId: spec.id, subjectType, subjectId, kind, origin: "fixture", source, summary, payload,
      sha256: `${short}${n}`.padEnd(64, "0"), recordedBy: kind === "human_decision" ? "operator" : "nightops-host", createdAt: at,
      trust: BACKEND_TRUST[kind], trustLevel: trustLevel(BACKEND_TRUST[kind]),
    });
    return id;
  };

  const stages: RunStage[] = STAGE_KINDS.map((kind, i) => {
    const s = spec.stages[kind];
    return { id: `stg_${short}_${kind}`, kind, order: i + 1, status: s?.[0] ?? "queued", startedAt: s?.[1] ? t(s[1]) : null, endedAt: s?.[2] ? t(s[2]) : null };
  });
  const stageId = (k: StageKind) => `stg_${short}_${k}`;
  const attempts: Attempt[] = [];
  const testResults: TestResult[] = [];
  const verifications: VerificationResult[] = [];
  const pullRequests: PullRequestProposal[] = [];
  const decisions: HumanDecision[] = [];
  const transitions: Transition[] = [];
  const created = t(spec.created);

  ev("system_observation", "run", spec.id, created, "nightops.runs", "run created (queued)", { event: "run_created", issueKey: spec.issueKey, model: "gemini-3.5-flash-lite" });
  const inv = spec.stages.investigate;
  if (inv?.[1]) {
    ev("system_observation", "run", spec.id, t(inv[1]), "nightops.workflow", "workflow started", {});
    if (inv[2]) ev("system_observation", "stage", stageId("investigate"), t(inv[2]), "nightops.workflow", `investigated ${spec.issueKey} (${issue?.rule}) from SonarQube data and source`, { issue: spec.issueKey, rule: issue?.rule });
  }
  const pl = spec.stages.plan;
  if (pl?.[2]) ev("system_observation", "stage", stageId("plan"), t(pl[2]), "nightops.workflow", "execution plan created", { allowedFiles: issue ? [issue.filePath] : [] });

  const d = spec.develop;
  if (d) {
    const attId = `att_${short}_d1`;
    const container = `nsd-${short}-a1-001`;
    attempts.push({ id: attId, stageId: stageId("develop"), attemptNo: 1, executor: "tirion", status: d.status, sessionId: `ns-${short}-a1`, containerNames: [container], previousAttemptId: null, retryDecisionId: null, startedAt: t(d.start), endedAt: d.end ? t(d.end) : null });
    ev("system_observation", "attempt", attId, t(d.start), "nightops.workflow", "Tirion developer run launched", { sessionId: `ns-${short}-a1`, model: "gemini-3.5-flash-lite" });
    if (d.lostAt) {
      ev("system_observation", "attempt", attId, t(d.lostAt), "nightops.workflow", "supervisor lost contact with the developer run; effect unknown", { event: "contact_lost" });
    }
    if (d.end && d.status !== "indeterminate") {
      ev("ai_claim", "attempt", attId, t(d.end), "tirion/google/gemini-3.5-flash-lite", `developer run ${d.status === "succeeded" ? "success" : "failure"} (exit ${d.status === "succeeded" ? 0 : 1}); model statement attached, unverified`, { finalText: d.claim ?? "", providerRequests: d.providerRequests ?? null, model: "gemini-3.5-flash-lite", exitCode: d.status === "succeeded" ? 0 : 1 });
      ev("container_execution", "attempt", attId, t(d.end), "hardened-docker (via tirion launcher)", `${container}: exit 0`, { container, exitCode: 0, hardened: true, security: SECURITY });
      ev("system_observation", "attempt", attId, t(d.end), "nightops.workflow", `Tirion process exited ${d.status === "succeeded" ? 0 : 1}`, { processExit: d.status === "succeeded" ? 0 : 1, providerRequests: d.providerRequests ?? null, model: "gemini-3.5-flash-lite" });
      if (d.changedFiles?.length) {
        ev("system_observation", "attempt", attId, t(d.end), "nightops.workflow", `observed working-copy change: ${d.changedFiles.length} file(s)`, { event: "observed_diff", changedFiles: d.changedFiles, violations: [], patch: d.patch ?? "" });
      }
    }
  }

  const tt = spec.test;
  if (tt) {
    const attId = `att_${short}_t1`;
    const container = `nsd-${short}-t1-001`;
    const passedAll = tt.passed === tt.total;
    attempts.push({ id: attId, stageId: stageId("test"), attemptNo: 1, executor: "hardened_docker", status: passedAll ? "succeeded" : "failed", sessionId: null, containerNames: [container], previousAttemptId: null, retryDecisionId: null, startedAt: t(tt.start), endedAt: t(tt.end) });
    ev("system_observation", "attempt", attId, t(tt.start), "nightops.workflow", "hardened test container requested", {});
    const cId = ev("container_execution", "attempt", attId, t(tt.end), "hardened-docker", `${container}: exit ${passedAll ? 0 : 1}`, { container, exitCode: passedAll ? 0 : 1, timedOut: false, hardened: true, security: SECURITY, counts: { total: tt.total, passed: tt.passed, failed: tt.total - tt.passed } });
    const trId = ev("test_result", "attempt", attId, t(tt.end), "hardened-docker", `${tt.passed}/${tt.total} passed`, { total: tt.total, passed: tt.passed, failed: tt.total - tt.passed, passedAll, containerEvidenceId: cId, container });
    testResults.push({ id: `tst_${short}`, attemptId: attId, evidenceId: trId, total: tt.total, passed: tt.passed, failed: tt.total - tt.passed, passedAll, createdAt: t(tt.end) });
  }

  const sc = spec.scan;
  if (sc) {
    ev("system_observation", "stage", stageId("verify"), t(sc.requestedAt), "nightops.workflow", "SonarQube re-analysis of the tested working copy requested", {
      event: "reanalysis_requested", projectKey: `workshop360-sanitized-${short}`, projectVersion: sc.projectVersion,
      operatorCommand: `node nightops/scripts/sonar-local.mjs analyze <tested-tree> workshop360-sanitized-${short}`,
    });
    if (sc.foundAt && sc.analysisId) {
      ev("system_observation", "stage", stageId("verify"), t(sc.foundAt), "nightops.workflow", `SonarQube analysis ${sc.analysisId} found for the tested tree`, { event: "reanalysis_found", analysisId: sc.analysisId, projectVersion: sc.projectVersion });
      const svId = ev("sonar_verification", "fix", spec.id, t(sc.foundAt), "sonarqube/SonarQubeHttpAdapter", `issue ${spec.issueKey} ${sc.resolved ? "resolved" : "still open"}; ${sc.newIssues ?? 0} new issue(s)`, { issueKey: spec.issueKey, issueResolved: !!sc.resolved, newIssues: sc.newIssues ?? 0, analysisId: sc.analysisId });
      verifications.push({ id: `ver_${short}`, issueResolved: !!sc.resolved && (sc.newIssues ?? 0) === 0, newIssues: sc.newIssues ?? 0, analysisId: sc.analysisId, evidenceId: svId, createdAt: t(sc.foundAt) });
    }
  }

  const pr = spec.pr;
  const prId = `pr_${short}`;
  if (pr) {
    pullRequests.push({
      id: prId, status: pr.status, title: pr.title, branch: pr.branch, baseBranch: "main", githubNumber: null, url: null, dryRun: true,
      body: `Automated NightOps proposal for SonarQube issue ${spec.issueKey} (${issue?.rule}).`, createdAt: t(pr.at), updatedAt: t(pr.at),
    });
    ev("system_observation", "stage", stageId("pull_request"), t(pr.at), "nightops.workflow", `dry-run PR proposal ${prId} prepared (nothing sent to GitHub)`, { pullRequestId: prId, dryRun: true });
  }

  for (const [i, dec] of (spec.decisions ?? []).entries()) {
    const subjectType = dec.subjectType ?? "run";
    const id = `dec_${short}_${i + 1}`;
    decisions.push({ id, subjectType, subjectId: subjectType === "pr" ? prId : spec.id, decision: dec.decision, actor: dec.actor, reason: dec.reason, createdAt: t(dec.at), consumedAt: null, consumedBy: null });
    ev("human_decision", subjectType, subjectType === "pr" ? prId : spec.id, t(dec.at), "operator", `${dec.decision} by ${dec.actor}`, { decision: dec.decision, actor: dec.actor, reason: dec.reason });
  }

  if (spec.reconcile) ev("reconciliation", "run", spec.id, t(spec.reconcile.at), "nightops.workflow resolve", spec.reconcile.summary, {});

  // run-machine transitions (abridged: lifecycle edges only)
  const firstStart = inv?.[1] ? t(inv[1]) : null;
  if (firstStart) transitions.push({ id: `tr_${short}_1`, machine: "run", subjectId: spec.id, from: "queued", to: "running", evidenceIds: [evidence[1]?.id].filter(Boolean) as string[], actor: "nightops-host", at: firstStart });
  if (spec.status !== "running" && spec.status !== "queued") {
    const last = evidence[evidence.length - 1];
    transitions.push({ id: `tr_${short}_2`, machine: "run", subjectId: spec.id, from: "running", to: spec.status, evidenceIds: [last.id], actor: last.recordedBy, at: last.createdAt });
  }

  evidence.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const updated = evidence[evidence.length - 1].createdAt;
  return {
    run: { id: spec.id, repositoryId: REPO.id, issueKey: spec.issueKey, status: spec.status, statusReason: spec.statusReason, fixStatus: spec.fixStatus, model: "gemini-3.5-flash-lite", origin: "fixture", createdAt: created, updatedAt: updated, previousRunId: null, supersededByRunId: null, held: false, changesRequested: false },
    repository: REPO,
    issue,
    stages, attempts,
    investigations: inv?.[2] ? [{ id: `inv_${short}`, summary: `${issue?.message} (${issue?.filePath}:${issue?.line})`, rootCause: null, affectedFiles: issue ? [issue.filePath] : [], risk: "low", method: "deterministic", evidenceId: evidence.find((e) => e.subjectId === stageId("investigate"))?.id ?? "", createdAt: t(inv[2]) }] : [],
    plans: pl?.[2] ? [{ id: `pln_${short}`, allowedFiles: issue ? [issue.filePath] : [], createdAt: t(pl[2]), steps: [
      { order: 1, description: `Edit only ${issue?.filePath} to resolve ${spec.issueKey}`, stage: "develop" },
      { order: 2, description: "Run the project's tests in the hardened container (run_tests, no arguments)", stage: "test" },
      { order: 3, description: "Request a SonarQube re-analysis of the tested tree and verify the issue", stage: "verify" },
    ] }] : [],
    testResults, verifications, pullRequests, decisions, transitions, evidence,
    verificationLadder: ladder(spec.fixStatus, evidence),
  };
}

const ORDER: FixStatus[] = ["none", "generated", "tests_passed", "sonar_verified", "human_approved"];

/** Same rule as the backend's verificationLadder(): fix status AND supporting evidence. */
export function ladder(fix: FixStatus, evidence: Evidence[]): VerificationLadder {
  // as in the backend, "rejected" is not on the ordered ladder, so no fix rung holds for a rejected fix
  const at = (r: FixStatus) => ORDER.indexOf(fix) >= ORDER.indexOf(r) && ORDER.indexOf(fix) >= 0;
  const ids = (pred: (e: Evidence) => boolean) => evidence.filter(pred).map((e) => e.id);
  const rung = (ok: boolean, list: string[]) => ({ value: ok, evidenceIds: ok ? list : [] });
  const diff = ids((e) => e.kind === "system_observation" && Array.isArray(e.payload.changedFiles) && (e.payload.changedFiles as unknown[]).length > 0);
  const hardened = ids((e) => e.kind === "container_execution" && e.payload.hardened === true);
  const passed = ids((e) => e.kind === "test_result" && e.payload.passedAll === true);
  const sonar = ids((e) => e.kind === "sonar_verification" && e.payload.issueResolved === true);
  const approved = ids((e) => e.kind === "human_decision" && e.payload.decision === "approve");
  return {
    aiGenerated: rung(at("generated"), diff),
    containerExecuted: rung(hardened.length > 0, hardened),
    testsPassed: rung(at("tests_passed"), passed),
    sonarConfirmed: rung(at("sonar_verified"), sonar),
    humanApproved: rung(at("human_approved"), approved),
  };
}
