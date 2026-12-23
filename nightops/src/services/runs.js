// @ts-check
// RunService: the ONLY write path for runs, stages, attempts, fixes, PRs and decisions. Every state change goes through
// assertTransition() with the evidence that justifies it, and is recorded as an append-only transition.
// This service does not execute anything; execution is done by Omega + adapters and reported back here as evidence.
import { assertTransition, recoveryDecision, S, FIX, PR, TERMINAL, TransitionError } from "../domain/states.js";
import { STAGE_ORDER, APPROVED_MODELS, PRIMARY_MODEL } from "../domain/models.js";
import { newId, now } from "../persistence/db.js";
import { containsSecret, redact } from "../config/secrets.js";

export class ConflictError extends Error { constructor(m, details = {}) { super(m); this.name = "ConflictError"; this.code = "conflict"; this.details = details; } }
export class NotFoundError extends Error { constructor(m) { super(m); this.name = "NotFoundError"; this.code = "not_found"; } }

const MACHINE_TYPE = { run: "Run", stage: "RunStage", attempt: "ExecutionAttempt", pr: "PullRequest" };
const FIX_ORDER = [FIX.NONE, FIX.GENERATED, FIX.TESTS_PASSED, FIX.SONAR_VERIFIED, FIX.HUMAN_APPROVED];

export class RunService {
  /** @param {import("../persistence/db.js").Store} store */
  constructor(store) { this.store = store; }

  must(type, id) { const d = this.store.get(type, id); if (!d) throw new NotFoundError(`${type} ${id} not found`); return d; }

  /** Create a queued run for one issue. Nothing is executed. */
  createRun({ repositoryId, issueKey, rationale = "", selectedBy = "human", model = PRIMARY_MODEL, actor }) {
    if (!APPROVED_MODELS.includes(model)) throw new ConflictError(`model ${model} is not approved (allowed: ${APPROVED_MODELS.join(", ")}); fallback is manual only`);
    const repo = this.must("Repository", repositoryId);
    const issue = this.must("SonarIssue", issueKey);
    if (issue.repositoryId !== repositoryId) throw new ConflictError(`issue ${issueKey} does not belong to repository ${repositoryId}`);
    const open = this.store.list("Run").filter((r) => r.issueKey === issueKey && !TERMINAL.has(r.status));
    if (open.length) throw new ConflictError(`issue ${issueKey} already has an active run ${open[0].id}`, { runId: open[0].id });
    return this.store.tx(() => {
      const t = now();
      const selection = this.store.insert("IssueSelection", { id: newId("sel"), repositoryId, issueKeys: [issueKey], rationale, selectedBy, createdAt: t });
      const run = this.store.insert("Run", { id: newId("run"), repositoryId, selectionId: selection.id, issueKey, status: S.QUEUED, fixStatus: FIX.NONE,
        model, origin: repo.origin, createdAt: t, updatedAt: t });
      STAGE_ORDER.forEach((kind, i) => this.store.insert("RunStage", { id: newId("stg"), runId: run.id, kind, order: i + 1, status: S.QUEUED }));
      this.addEvidence(run.id, { subjectType: "run", subjectId: run.id, kind: "system_observation", source: "nightops.runs", summary: "run created (queued)",
        payload: { event: "run_created", issueKey, selectionId: selection.id, model }, recordedBy: actor });
      return run;
    });
  }

  /** Append evidence to a run. Fixture evidence can never be attached to a live run (and vice versa). Decisions go through decide(). */
  addEvidence(runId, e) {
    const run = this.must("Run", runId);
    if (e.kind === "human_decision" && !e._viaDecide) throw new ConflictError("human_decision evidence is only created by decide()");
    const origin = e.origin ?? run.origin;
    if (origin !== run.origin) throw new ConflictError(`evidence origin ${origin} does not match run origin ${run.origin}`);
    const { _viaDecide, ...rest } = e;
    // evidence is append-only and served to the UI: a credential must never be written into it
    if (containsSecret(rest.summary) || containsSecret(rest.payload ?? {})) {
      rest.summary = redact(rest.summary);
      rest.payload = { ...JSON.parse(redact(JSON.stringify(rest.payload ?? {}))), secretRedacted: true };
    }
    return this.store.appendEvidence({ ...rest, origin, runId });
  }

  /** Record a human decision (HumanDecision doc + human_decision evidence). */
  decide(runId, { subjectType, subjectId, decision, actor, reason }) {
    if (!actor || !reason) throw new ConflictError("a human decision needs an actor and a reason");
    return this.store.tx(() => {
      const d = this.store.insert("HumanDecision", { id: newId("dec"), runId, subjectType, subjectId, decision, actor, reason, createdAt: now() });
      const ev = this.addEvidence(runId, { subjectType, subjectId, kind: "human_decision", source: "nightops.human", summary: `${actor}: ${decision}`,
        payload: { decision, decisionId: d.id, reason }, recordedBy: actor, _viaDecide: true });
      return { decision: d, evidence: ev };
    });
  }

  /**
   * Move a run / stage / attempt / pr to a new state. Evidence must already be recorded for this run.
   * @param {"run"|"stage"|"attempt"|"pr"} machine
   */
  transition(machine, subjectId, to, evidenceIds, actor, reason) {
    return this.store.tx(() => {
      const type = MACHINE_TYPE[machine];
      const doc = this.must(type, subjectId);
      const runId = machine === "run" ? doc.id : doc.runId;
      const evidence = this.loadEvidence(runId, evidenceIds);
      const from = doc.status;
      assertTransition(machine, from, to, evidence);
      if (machine === "run" && to === S.CANCELLED) this.assertNoLiveAttempts(runId);
      const t = now();
      const next = { ...doc, status: to };
      if (machine === "run") { next.updatedAt = t; if (reason) next.statusReason = reason; }
      if ((machine === "stage" || machine === "attempt") && to === S.RUNNING && !doc.startedAt) next.startedAt = t;
      if ((machine === "stage" || machine === "attempt") && TERMINAL.has(to)) next.endedAt = t;
      if (machine === "pr") next.updatedAt = t;
      this.store.update(type, next);
      this.store.appendTransition({ id: newId("tr"), machine, subjectId, runId, from, to, evidenceIds, actor, at: t });
      return next;
    });
  }

  /** Advance the fix verification ladder one rung at a time. A generated fix never becomes verified without test + Sonar evidence. */
  advanceFix(runId, to, evidenceIds, actor) {
    return this.store.tx(() => {
      const run = this.must("Run", runId);
      const evidence = this.loadEvidence(runId, evidenceIds);
      assertTransition("fix", run.fixStatus, to, evidence);
      const next = { ...run, fixStatus: to, updatedAt: now() };
      this.store.update("Run", next);
      this.store.appendTransition({ id: newId("tr"), machine: "fix", subjectId: runId, runId, from: run.fixStatus, to, evidenceIds, actor, at: next.updatedAt });
      return next;
    });
  }

  loadEvidence(runId, ids) {
    if (!Array.isArray(ids)) throw new TransitionError("evidenceIds must be an array");
    return ids.map((id) => {
      const e = this.store.getEvidence(id);
      if (!e) throw new TransitionError(`evidence ${id} not found`);
      if (e.runId !== runId) throw new TransitionError(`evidence ${id} belongs to another run`);
      return e;
    });
  }

  assertNoLiveAttempts(runId) {
    const live = this.store.list("ExecutionAttempt", { runId }).filter((a) => a.status === S.RUNNING || a.status === S.INDETERMINATE || a.status === S.QUEUED);
    if (live.length) throw new ConflictError("run has attempts that are not reconciled; cancelling the supervisor does not stop a container — reconcile first",
      { attempts: live.map((a) => ({ id: a.id, status: a.status })) });
  }

  /**
   * Create an execution attempt for a stage. Attempts are non-idempotent: a new attempt is allowed only if every previous
   * attempt of the stage is settled, and (for any attempt after the first) a human "retry" decision authorises it.
   */
  createAttempt(runId, stageId, executor, { retryDecisionId } = {}) {
    return this.store.tx(() => {
      const stage = this.must("RunStage", stageId);
      if (stage.runId !== runId) throw new ConflictError("stage belongs to another run");
      const prior = this.store.list("ExecutionAttempt", { runId }).filter((a) => a.stageId === stageId).sort((a, b) => a.attemptNo - b.attemptNo);
      const unsettled = prior.filter((a) => !TERMINAL.has(a.status));
      if (unsettled.length) throw new ConflictError(`stage has an unsettled attempt (${unsettled.map((a) => `${a.id}:${a.status}`).join(", ")}); never start a duplicate`);
      const last = prior.at(-1);
      if (last) {
        if (last.status === S.SUCCEEDED) throw new ConflictError("stage already has a succeeded attempt; it is not re-executed");
        const d = retryDecisionId && this.store.get("HumanDecision", retryDecisionId);
        if (!d || d.runId !== runId || d.decision !== "retry" || !(d.subjectId === last.id || d.subjectId === stageId || d.subjectId === runId))
          throw new ConflictError("a further attempt requires a human 'retry' decision for this run, stage or previous attempt");
        if (prior.some((a) => a.retryDecisionId === retryDecisionId)) throw new ConflictError("this retry decision was already used");
      }
      if (last) this.consumeDecision(retryDecisionId, `attempt ${(last?.attemptNo ?? 0) + 1} of stage ${stageId}`);
      return this.store.insert("ExecutionAttempt", { id: newId("att"), runId, stageId, attemptNo: (last?.attemptNo ?? 0) + 1, executor, idempotent: false,
        status: S.QUEUED, containerNames: [], ...(last ? { previousAttemptId: last.id, retryDecisionId } : {}) });
    });
  }

  /**
   * Apply a human decision about a run (M1-D review). The only place run-level decisions take effect; every effect is a validated
   * transition citing the decision's evidence. Nothing here executes work: retry/resume/unblock only make a continuation POSSIBLE
   * (host.js guarded consumes them) and a retry after requested changes only creates a QUEUED follow-up run.
   *   approve          needs_review -> succeeded (+ fix human_approved when SonarQube-confirmed)
   *   reject           needs_review|blocked -> failed (+ fix rejected, open PR proposal rejected)
   *   request_changes  needs_review -> blocked; open PR proposal rejected; evidence/attempts kept; NO execution
   *   hold             no transition; blocks every continuation (host run/guarded, batch) until retry/resume/unblock
   *   retry            changes requested: run superseded (cancelled) by a queued follow-up run; blocked/indeterminate: pending for host.js guarded
   *   resume           indeterminate: pending for host.js guarded (replay-only); held: releases the hold
   *   unblock / cancel as before
   * Earlier unconsumed continuation decisions are voided by any later decision, so a stale decision can never be used.
   * @param {{ decision:string, reason:string, actor:string, expectedStatus?:string }} d
   */
  applyRunDecision(runId, { decision, reason, actor, expectedStatus }) {
    return this.store.tx(() => {
      const run = this.must("Run", runId);
      if (expectedStatus && run.status !== expectedStatus) throw new ConflictError(`stale decision: run is ${run.status}, not ${expectedStatus}`, { status: run.status });
      if (TERMINAL.has(run.status)) throw new ConflictError(`run is ${run.status}; no further decisions apply`);
      const allowed = {
        approve: [S.NEEDS_REVIEW], reject: [S.NEEDS_REVIEW, S.BLOCKED], request_changes: [S.NEEDS_REVIEW], cancel: [S.QUEUED, S.BLOCKED, S.NEEDS_REVIEW, S.INDETERMINATE],
        hold: [S.QUEUED, S.BLOCKED, S.INDETERMINATE, S.NEEDS_REVIEW], retry: [S.BLOCKED, S.INDETERMINATE], resume: [S.INDETERMINATE, S.BLOCKED, S.QUEUED, S.NEEDS_REVIEW],
        unblock: [S.BLOCKED],
      }[decision];
      if (!allowed) throw new ConflictError(`unknown run decision ${decision}`);
      if (!allowed.includes(run.status)) throw new ConflictError(`${decision} does not apply to a ${run.status} run`, { status: run.status, decision });
      if (run.heldByDecisionId && !["resume", "retry", "cancel"].includes(decision)) throw new ConflictError(`run is on hold; only resume, retry or cancel apply`);
      if (decision === "resume" && run.status !== S.INDETERMINATE && !run.heldByDecisionId) throw new ConflictError("resume applies only to an interrupted (indeterminate) or held run");
      if (decision === "unblock" && run.changesRequestedDecisionId) throw new ConflictError("changes were requested: an explicit retry (follow-up run) or reject is required, not unblock");
      if (decision === "unblock" && run.heldByDecisionId) throw new ConflictError("run is on hold: resume or retry releases it");
      // void older pending continuation decisions (single-use, and never usable after a newer decision)
      for (const p of this.store.list("HumanDecision", { runId }).filter((x) => !x.consumedAt && ["retry", "resume", "unblock"].includes(x.decision)))
        this.consumeDecision(p.id, `voided by later ${decision} decision`);
      const { decision: rec, evidence: ev } = this.decide(runId, { subjectType: "run", subjectId: runId, decision, actor, reason });
      const E = [ev.id];
      let cur = this.must("Run", runId), followUp = null, pending = false;
      const set = (patch) => (cur = this.store.update("Run", { ...this.must("Run", runId), ...patch, updatedAt: now() }));
      const closePrs = () => { for (const p of this.store.list("PullRequest", { runId }).filter((x) => x.status === PR.PROPOSED)) this.transition("pr", p.id, PR.REJECTED, E, actor); };
      const rejectFix = () => { if ([FIX.GENERATED, FIX.TESTS_PASSED, FIX.SONAR_VERIFIED].includes(cur.fixStatus)) cur = this.advanceFix(runId, FIX.REJECTED, E, actor); };
      switch (decision) {
        case "approve":
          cur = this.transition("run", runId, S.SUCCEEDED, E, actor, reason);
          if (cur.fixStatus === FIX.SONAR_VERIFIED) cur = this.advanceFix(runId, FIX.HUMAN_APPROVED, E, actor);
          break;
        case "reject":
          closePrs(); cur = this.transition("run", runId, S.FAILED, E, actor, reason); rejectFix();
          break;
        case "request_changes":
          closePrs(); this.transition("run", runId, S.BLOCKED, E, actor, `changes requested: ${reason}`); set({ changesRequestedDecisionId: rec.id });
          break;
        case "cancel":
          cur = this.transition("run", runId, S.CANCELLED, run.status === S.INDETERMINATE ? [...E, ...this.lastReconciliation(runId)] : E, actor, reason);
          break;
        case "hold":
          set({ heldByDecisionId: rec.id });
          break;
        case "unblock":
          cur = this.transition("run", runId, S.QUEUED, E, actor, reason);
          break;
        case "retry":
        case "resume":
          if (cur.heldByDecisionId) set({ heldByDecisionId: undefined });
          if (decision === "retry" && cur.changesRequestedDecisionId) {
            // supersede: the reviewed run keeps all its evidence/attempts; a NEW queued run carries the retry. Nothing is executed here.
            this.consumeDecision(rec.id, "follow-up run after requested changes");
            this.transition("run", runId, S.CANCELLED, E, actor, "superseded by follow-up run after requested changes");
            followUp = this.createRun({ repositoryId: run.repositoryId, issueKey: run.issueKey, rationale: `follow-up after requested changes: ${reason}`, model: run.model, actor });
            followUp = this.store.update("Run", { ...followUp, previousRunId: runId, retryDecisionId: rec.id });
            cur = set({ supersededByRunId: followUp.id });
          } else pending = cur.status === S.INDETERMINATE || cur.status === S.BLOCKED;
          break;
      }
      return { decision: this.must("HumanDecision", rec.id), evidenceId: ev.id, run: this.must("Run", runId), followUpRun: followUp,
        pendingForHost: pending, next: pending ? `POST /api/runs/${runId}/workflow {"phase":"guarded"} (indeterminate runs: resolve first)` : followUp ? `POST /api/runs/${followUp.id}/workflow {"phase":"run"}` : null };
    });
  }
  lastReconciliation(runId) { const r = this.store.evidenceFor({ runId }).filter((e) => e.kind === "reconciliation").at(-1); return r ? [r.id] : []; }

  /** Mark a single-use decision as consumed. Refuses if it was already used. */
  consumeDecision(decisionId, by) {
    const d = this.must("HumanDecision", decisionId);
    if (d.consumedAt) throw new ConflictError(`decision ${decisionId} was already used by ${d.consumedBy}`);
    return this.store.update("HumanDecision", { ...d, consumedAt: now(), consumedBy: by });
  }

  /** Latest unconsumed decision of a kind for a run (optionally for one subject). */
  pendingDecision(runId, decisions, subject) {
    return this.store.list("HumanDecision", { runId }).filter((d) => decisions.includes(d.decision) && !d.consumedAt && (!subject || d.subjectId === subject)).at(-1) ?? null;
  }

  /** Attach container names observed by the launcher to an attempt (from container evidence, not model text). */
  noteContainers(attemptId, containerNames) {
    const a = this.must("ExecutionAttempt", attemptId);
    return this.store.update("ExecutionAttempt", { ...a, containerNames: [...new Set([...a.containerNames, ...containerNames])] });
  }

  /** Record a test result derived from container_execution evidence. Model text is never accepted as a test result. */
  recordTestResult(runId, attemptId, containerEvidenceId, { total, passed, failed }, actor) {
    return this.store.tx(() => {
      const ce = this.store.getEvidence(containerEvidenceId);
      if (!ce || ce.runId !== runId || ce.kind !== "container_execution") throw new ConflictError("test results must derive from container_execution evidence of this run");
      if (ce.payload?.hardened !== true) throw new ConflictError("test results are only accepted from a container that passed the M0 hardening check");
      const passedAll = failed === 0 && total > 0 && passed === total && ce.payload?.exitCode === 0;
      const ev = this.addEvidence(runId, { subjectType: "attempt", subjectId: attemptId, kind: "test_result", source: ce.source,
        summary: `${passed}/${total} passed${passedAll ? "" : " (NOT all passing)"}`, payload: { total, passed, failed, passedAll, containerEvidenceId, container: ce.payload?.container }, recordedBy: actor });
      const tr = this.store.insert("TestResult", { id: newId("tst"), runId, attemptId, evidenceId: ev.id, total, passed, failed, passedAll, createdAt: now() });
      return { testResult: tr, evidence: ev };
    });
  }

  /** Record a SonarQube verification (re-analysis evidence). */
  recordVerification(runId, { issueKey, issueResolved, newIssues, analysisId, source, raw }, actor) {
    return this.store.tx(() => {
      const ev = this.addEvidence(runId, { subjectType: "fix", subjectId: runId, kind: "sonar_verification", source,
        summary: `issue ${issueKey} ${issueResolved ? "resolved" : "NOT resolved"}; ${newIssues} new issue(s)`,
        payload: { issueKey, issueResolved: issueResolved && newIssues === 0, newIssues, analysisId, raw }, recordedBy: actor });
      const vr = this.store.insert("VerificationResult", { id: newId("ver"), runId, issueKey, method: "sonarqube", issueResolved, newIssues, ...(analysisId ? { analysisId } : {}),
        evidenceId: ev.id, createdAt: now() });
      return { verification: vr, evidence: ev };
    });
  }

  /**
   * Reconcile an interrupted attempt from systems of record (container state, done markers, result file).
   * Never re-executes. Returns the decision; transitions only when the evidence is conclusive.
   */
  reconcileAttempt(attemptId, systemsOfRecord, actor) {
    return this.store.tx(() => {
      const a = this.must("ExecutionAttempt", attemptId);
      if (a.status !== S.INDETERMINATE && a.status !== S.RUNNING) throw new ConflictError(`attempt is ${a.status}; nothing to reconcile`);
      const decision = recoveryDecision(systemsOfRecord);
      const ev = this.addEvidence(a.runId, { subjectType: "attempt", subjectId: a.id, kind: "reconciliation", source: "nightops.reconcile",
        summary: `${decision.action}: ${decision.reason}`, payload: { ...decision, systemsOfRecord }, recordedBy: actor });
      let attempt = a;
      if (decision.action === "replay") attempt = this.transition("attempt", a.id, S.SUCCEEDED, [ev.id], actor);
      else if (decision.action === "hold") {
        if (a.status === S.RUNNING) this.transition("attempt", a.id, S.INDETERMINATE, [this.addEvidence(a.runId, { subjectType: "attempt", subjectId: a.id, kind: "system_observation",
          source: "nightops.reconcile", summary: "attempt interrupted", payload: { event: "interrupted" }, recordedBy: actor }).id], actor);
        // nothing is live any more: settle as failed. If no result exists the outcome is UNKNOWN; its leftovers are never trusted or replayed.
        attempt = this.transition("attempt", a.id, S.FAILED, [ev.id], actor);
      }
      // wait: nothing is decided while an effect is live
      return { decision, evidence: ev, attempt };
    });
  }

  /** Propose a PR (local record only). Requires a fix that at least passed container tests. */
  proposePullRequest(runId, { title, body, branch, baseBranch }) {
    const run = this.must("Run", runId);
    if (FIX_ORDER.indexOf(run.fixStatus) < FIX_ORDER.indexOf(FIX.TESTS_PASSED)) throw new ConflictError(`fix is ${run.fixStatus}; a PR is only proposed after tests passed in a container`);
    if (this.store.list("PullRequest", { runId }).some((p) => p.status !== PR.REJECTED && p.status !== PR.CLOSED)) throw new ConflictError("run already has an open PR proposal");
    const t = now();
    return this.store.insert("PullRequest", { id: newId("pr"), runId, status: PR.PROPOSED, title, body, branch, baseBranch: baseBranch ?? this.must("Repository", run.repositoryId).defaultBranch, createdAt: t, updatedAt: t });
  }

  /** Runs and PRs that need a human. */
  reviewQueue() {
    const runs = this.store.list("Run").filter((r) => [S.NEEDS_REVIEW, S.INDETERMINATE, S.BLOCKED].includes(r.status));
    const prs = this.store.list("PullRequest").filter((p) => p.status === PR.PROPOSED);
    return [
      ...runs.map((r) => ({ type: "run", runId: r.id, issueKey: r.issueKey, status: r.status, fixStatus: r.fixStatus, reason: r.statusReason ?? null,
        held: !!r.heldByDecisionId, changesRequested: !!r.changesRequestedDecisionId,
        requiredDecision: r.heldByDecisionId ? ["resume", "retry", "cancel"] : r.status === S.NEEDS_REVIEW ? ["approve", "reject", "request_changes", "hold"]
          : r.status === S.INDETERMINATE ? ["retry", "resume", "cancel", "hold"] : r.changesRequestedDecisionId ? ["retry", "reject", "cancel", "hold"] : ["unblock", "retry", "reject", "cancel", "hold"],
        since: r.updatedAt })),
      ...prs.map((p) => ({ type: "pull_request", runId: p.runId, pullRequestId: p.id, status: p.status, title: p.title, requiredDecision: ["approve", "reject"], since: p.updatedAt })),
    ].sort((a, b) => a.since.localeCompare(b.since));
  }

  /** Full run detail with provenance. */
  runDetail(runId) {
    const run = this.must("Run", runId);
    const s = this.store;
    const evidence = s.evidenceFor({ runId });
    return {
      run, repository: s.get("Repository", run.repositoryId), issue: s.get("SonarIssue", run.issueKey), selection: s.get("IssueSelection", run.selectionId),
      stages: s.list("RunStage", { runId }).sort((a, b) => a.order - b.order), attempts: s.list("ExecutionAttempt", { runId }),
      investigations: s.list("Investigation", { runId }), plans: s.list("ExecutionPlan", { runId }), testResults: s.list("TestResult", { runId }),
      verifications: s.list("VerificationResult", { runId }), pullRequests: s.list("PullRequest", { runId }), decisions: s.list("HumanDecision", { runId }),
      transitions: s.transitionsFor(runId),
      evidence: evidence.map((e) => ({ ...e, trust: TRUST[e.kind] })),
      verificationLadder: verificationLadder(run, evidence),
    };
  }
}

/**
 * The five distinct claims a UI may make about a fix, each with the evidence that supports it (never inferred from a lower rung).
 *   aiGenerated        the orchestrator observed the working copy change after the developer (model) run
 *   containerExecuted  tests were executed in a container that passed the M0 hardening check
 *   testsPassed        every test passed in that container (exit 0)
 *   sonarConfirmed     a SonarQube re-analysis of the tested tree no longer reports the issue and reports no new issue
 *   humanApproved      a human approved the fix
 */
export function verificationLadder(run, evidence) {
  const ids = (pred) => evidence.filter(pred).map((e) => e.id);
  const at = (rung) => FIX_ORDER.indexOf(run.fixStatus) >= FIX_ORDER.indexOf(rung);
  const rung = (ok, evidenceIds) => ({ value: ok, evidenceIds: ok ? evidenceIds : [] });
  return {
    aiGenerated: rung(at(FIX.GENERATED), ids((e) => e.kind === "system_observation" && Array.isArray(e.payload?.changedFiles) && e.payload.changedFiles.length > 0)),
    containerExecuted: rung(evidence.some((e) => e.kind === "container_execution" && e.payload?.hardened === true), ids((e) => e.kind === "container_execution" && e.payload?.hardened === true)),
    testsPassed: rung(at(FIX.TESTS_PASSED), ids((e) => e.kind === "test_result" && e.payload?.passedAll === true)),
    sonarConfirmed: rung(at(FIX.SONAR_VERIFIED), ids((e) => e.kind === "sonar_verification" && e.payload?.issueResolved === true)),
    humanApproved: rung(at(FIX.HUMAN_APPROVED), ids((e) => e.kind === "human_decision" && e.payload?.decision === "approve")),
  };
}

/** How much each evidence kind can be relied on. Shown with every evidence record so the UI can never present a claim as a fact. */
export const TRUST = Object.freeze({
  ai_claim: "claim (unverified model output)", container_execution: "observed (hardened container)", test_result: "observed (tests in container)",
  sonar_verification: "observed (SonarQube analysis)", human_decision: "authoritative (human)", reconciliation: "derived (systems of record)",
  system_observation: "observed (orchestrator)",
});
