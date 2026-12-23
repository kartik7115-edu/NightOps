// @ts-check
// Explicit state machines. A transition is legal only if (a) it is listed here and (b) the evidence attached to it satisfies
// the rule for that edge. Nothing in this file executes anything; Omega remains the orchestrator.

/** Shared lifecycle states (Run, RunStage, ExecutionAttempt). */
export const S = Object.freeze({
  QUEUED: "queued", RUNNING: "running", SUCCEEDED: "succeeded", FAILED: "failed", BLOCKED: "blocked",
  CANCELLED: "cancelled", NEEDS_REVIEW: "needs_review", INDETERMINATE: "indeterminate",
});
export const LIFECYCLE_STATES = Object.values(S);
export const TERMINAL = new Set([S.SUCCEEDED, S.FAILED, S.CANCELLED]);

/**
 * Evidence kinds, from weakest to strongest. `ai_claim` is what a model SAID; it can never by itself prove anything happened.
 * - ai_claim               model output (final text, self-reported results)
 * - container_execution    launcher audit + docker inspect + done marker of a hardened container
 * - test_result            test outcome parsed from a container execution (never from model text)
 * - sonar_verification     SonarQube re-analysis showing the issue state
 * - human_decision         an operator decision (approve / reject / request_changes / hold / retry / resume / cancel / unblock)
 * - reconciliation         operator-side reconciliation of an interrupted effect from systems of record (D5 resolve)
 * - system_observation     orchestrator bookkeeping (e.g. "attempt started", "supervisor lost contact")
 */
export const EVIDENCE_KINDS = Object.freeze(["ai_claim", "container_execution", "test_result", "sonar_verification", "human_decision", "reconciliation", "system_observation"]);

/** Rule helpers: each returns null when satisfied, else a reason string. `ev` is the list of evidence records attached to the transition. */
const has = (kind, pred = () => true) => (ev) => ev.some((e) => e.kind === kind && pred(e)) ? null : `requires ${kind} evidence`;
const decision = (...decisions) => has("human_decision", (e) => decisions.includes(e.payload?.decision));
const anyOf = (...rules) => (ev) => rules.some((r) => r(ev) === null) ? null : rules.map((r) => r(ev)).join(" or ");
const allOf = (...rules) => (ev) => rules.map((r) => r(ev)).find((x) => x !== null) ?? null;
const any = () => null;
const notOnlyClaims = (ev) => ev.length && ev.every((e) => e.kind === "ai_claim") ? "an AI claim alone cannot justify this transition" : null;

/** Run lifecycle. `needs_review` is where every generated fix lands; only a human moves a run to succeeded. */
export const RUN_TRANSITIONS = {
  [S.QUEUED]: { [S.RUNNING]: has("system_observation"), [S.BLOCKED]: notOnlyClaims, [S.CANCELLED]: decision("cancel") },
  [S.RUNNING]: {
    [S.NEEDS_REVIEW]: has("test_result", (e) => e.payload?.passedAll === true), // reviewable only once tests PASSED in a container
    [S.FAILED]: anyOf(has("container_execution"), has("test_result"), has("system_observation"), has("reconciliation")),
    [S.BLOCKED]: notOnlyClaims,
    [S.INDETERMINATE]: has("system_observation"),            // contact lost / interrupted: effect unknown
    [S.CANCELLED]: allOf(decision("cancel"), has("reconciliation")), // cancellation needs proof no effect is still live
  },
  [S.INDETERMINATE]: {                                       // never back to running automatically
    [S.FAILED]: has("reconciliation"),
    [S.NEEDS_REVIEW]: allOf(has("reconciliation"), has("test_result", (e) => e.payload?.passedAll === true)),
    [S.RUNNING]: allOf(has("reconciliation"), decision("retry", "resume")), // resume: continue without re-executing
    [S.CANCELLED]: allOf(has("reconciliation"), decision("cancel")),
  },
  [S.NEEDS_REVIEW]: {
    [S.SUCCEEDED]: decision("approve"),
    [S.FAILED]: decision("reject"),
    // request_changes never executes anything: the run waits (blocked) for a separate, explicit retry decision
    [S.BLOCKED]: decision("request_changes"),
    [S.CANCELLED]: decision("cancel"),
  },
  // retry of a run whose changes were requested SUPERSEDES it (a finished Omega thread is never restarted): it closes as cancelled,
  // linked to a new follow-up run. Every other blocked run continues on its own thread via unblock/retry/resume (host.js guarded).
  [S.BLOCKED]: { [S.QUEUED]: decision("unblock", "retry", "resume"), [S.CANCELLED]: decision("cancel", "retry"), [S.FAILED]: decision("reject") },
  [S.SUCCEEDED]: {}, [S.FAILED]: {}, [S.CANCELLED]: {},
};

/** Stage lifecycle (one per pipeline step). */
export const STAGE_TRANSITIONS = {
  [S.QUEUED]: { [S.RUNNING]: has("system_observation"), [S.CANCELLED]: any, [S.BLOCKED]: notOnlyClaims },
  [S.RUNNING]: {
    [S.SUCCEEDED]: notOnlyClaims, [S.FAILED]: notOnlyClaims, [S.BLOCKED]: notOnlyClaims,
    [S.INDETERMINATE]: has("system_observation"), [S.NEEDS_REVIEW]: notOnlyClaims, [S.CANCELLED]: has("reconciliation"),
  },
  [S.INDETERMINATE]: { [S.SUCCEEDED]: has("reconciliation"), [S.FAILED]: has("reconciliation"), [S.CANCELLED]: has("reconciliation") },
  [S.NEEDS_REVIEW]: { [S.SUCCEEDED]: decision("approve"), [S.FAILED]: decision("reject"), [S.CANCELLED]: decision("cancel") },
  [S.BLOCKED]: { [S.QUEUED]: decision("unblock", "retry", "resume"), [S.CANCELLED]: any },
  // a failed stage runs again only with a human retry decision (the new attempt consumes it)
  [S.SUCCEEDED]: {}, [S.FAILED]: { [S.RUNNING]: decision("retry") }, [S.CANCELLED]: {},
};

/**
 * ExecutionAttempt lifecycle (one Tirion launch or one hardened container job). Attempts are NON-idempotent:
 * an indeterminate attempt is resolved only by reconciliation against systems of record (container state, done marker,
 * Tirion result file) — never re-run. A retry is a NEW attempt, created only after a human "retry" decision.
 */
export const ATTEMPT_TRANSITIONS = {
  [S.QUEUED]: { [S.RUNNING]: has("system_observation"), [S.CANCELLED]: any },
  [S.RUNNING]: {
    // success = an OBSERVED outcome: container evidence, a test result, reconciliation, or the orchestrator observing the process exit 0
    [S.SUCCEEDED]: anyOf(has("container_execution"), has("test_result"), has("reconciliation"), has("system_observation", (e) => e.payload?.processExit === 0)),
    [S.FAILED]: anyOf(has("container_execution"), has("test_result"), has("system_observation"), has("reconciliation")),
    [S.INDETERMINATE]: has("system_observation"),
    [S.CANCELLED]: has("reconciliation"),          // supervisor cancellation is not container termination: prove it
  },
  [S.INDETERMINATE]: { [S.SUCCEEDED]: has("reconciliation"), [S.FAILED]: has("reconciliation"), [S.CANCELLED]: has("reconciliation") },
  [S.SUCCEEDED]: {}, [S.FAILED]: {}, [S.CANCELLED]: {},
};

/**
 * Fix verification ladder. Separate from the run lifecycle so that "a fix exists" can never be confused with
 * "a fix is verified". Each rung needs a stronger kind of evidence; skipping rungs is not allowed.
 */
export const FIX = Object.freeze({ NONE: "none", GENERATED: "generated", TESTS_PASSED: "tests_passed", SONAR_VERIFIED: "sonar_verified", HUMAN_APPROVED: "human_approved", REJECTED: "rejected" });
export const FIX_TRANSITIONS = {
  // "AI-generated fix" = the orchestrator OBSERVED the working copy change after the developer run (the model saying so is not enough)
  [FIX.NONE]: { [FIX.GENERATED]: has("system_observation", (e) => Array.isArray(e.payload?.changedFiles) && e.payload.changedFiles.length > 0) },
  [FIX.GENERATED]: { [FIX.TESTS_PASSED]: has("test_result", (e) => e.payload?.passedAll === true), [FIX.REJECTED]: anyOf(has("test_result"), decision("reject")) },
  [FIX.TESTS_PASSED]: { [FIX.SONAR_VERIFIED]: has("sonar_verification", (e) => e.payload?.issueResolved === true), [FIX.REJECTED]: anyOf(has("sonar_verification"), decision("reject")) },
  [FIX.SONAR_VERIFIED]: { [FIX.HUMAN_APPROVED]: decision("approve"), [FIX.REJECTED]: decision("reject") },
  [FIX.HUMAN_APPROVED]: {}, [FIX.REJECTED]: {},
};

/** Pull request lifecycle. NightOps never creates a real PR without a recorded human approval. No auto-merge exists. */
export const PR = Object.freeze({ PROPOSED: "proposed", APPROVED_FOR_CREATION: "approved_for_creation", CREATED: "created", REJECTED: "rejected", CLOSED: "closed" });
export const PR_TRANSITIONS = {
  [PR.PROPOSED]: { [PR.APPROVED_FOR_CREATION]: decision("approve"), [PR.REJECTED]: decision("reject", "request_changes") },
  [PR.APPROVED_FOR_CREATION]: { [PR.CREATED]: has("system_observation", (e) => e.payload?.githubPrNumber != null), [PR.REJECTED]: decision("reject") },
  [PR.CREATED]: { [PR.CLOSED]: anyOf(has("system_observation"), decision("reject")) },
  [PR.REJECTED]: {}, [PR.CLOSED]: {},
};

export const MACHINES = { run: RUN_TRANSITIONS, stage: STAGE_TRANSITIONS, attempt: ATTEMPT_TRANSITIONS, fix: FIX_TRANSITIONS, pr: PR_TRANSITIONS };

export class TransitionError extends Error {
  constructor(message, details = {}) { super(message); this.name = "TransitionError"; this.code = "invalid_transition"; this.details = details; }
}

/**
 * Validate one transition. Throws TransitionError if the edge does not exist or its evidence rule is not met.
 * @param {keyof MACHINES} machine
 * @param {string} from
 * @param {string} to
 * @param {Array<{kind:string, payload?:any}>} evidence
 */
export function assertTransition(machine, from, to, evidence) {
  const m = MACHINES[machine];
  if (!m) throw new TransitionError(`unknown machine ${machine}`);
  if (!(from in m)) throw new TransitionError(`${machine}: unknown state ${from}`);
  const rule = m[from][to];
  if (!rule) throw new TransitionError(`${machine}: ${from} -> ${to} is not a valid transition`, { from, to, allowed: Object.keys(m[from]) });
  const reason = rule(evidence ?? []);
  if (reason) throw new TransitionError(`${machine}: ${from} -> ${to} rejected: ${reason}`, { from, to, reason });
}

export const allowedNext = (machine, from) => Object.keys(MACHINES[machine][from] ?? {});

/**
 * Recovery policy for an interrupted, non-idempotent attempt (same rules the D5 supervisor proved).
 * Input is evidence gathered from systems of record — never Omega's view alone.
 * @param {{ effectLive: boolean, resultFile: null | { exitCode:number, classification:string }, containers: Array<{state:string, doneStatus:number|null}> }} rec
 * @returns {{ action: "wait"|"replay"|"hold", reason: string }}
 *   wait   — something is still running; deciding now would race a live effect
 *   replay — the effect completed successfully and recorded its result: mark succeeded, do NOT re-execute
 *   hold   — outcome unknown or failed: needs a human decision (retry creates a NEW attempt); never auto-retry
 */
export function recoveryDecision(rec) {
  if (rec.effectLive || rec.containers.some((c) => c.state === "running")) return { action: "wait", reason: "an execution or container from this attempt is still live" };
  if (rec.resultFile && rec.resultFile.exitCode === 0 && rec.resultFile.classification === "success") return { action: "replay", reason: "result file records successful completion; effect already happened" };
  return { action: "hold", reason: rec.resultFile ? `attempt ended ${rec.resultFile.classification} (exit ${rec.resultFile.exitCode})` : "no result recorded; effect indeterminate" };
}
