import type { DecisionResult } from "@/lib/api/contract";

export interface DecisionOutcome {
  /** "applied": the backend reports a transition. "recorded": a decision record exists, nothing transitioned. */
  kind: "applied" | "recorded";
  headline: string;
  lines: string[];
}

/**
 * What the UI may say after a decision, derived only from the backend's response.
 * A state change is claimed only when the backend returns `applied`.
 */
export function decisionOutcome(r: DecisionResult): DecisionOutcome {
  const lines: string[] = [];
  if (r.followUpRun) lines.push(`Follow-up run ${r.followUpRun.id} created (${r.followUpRun.status}). Nothing is executing until it is started.`);
  if (r.pendingForHost) lines.push("Not applied yet: the workflow host uses this decision only when its guarded phase runs (indeterminate runs need resolve first).");
  if (r.run?.held) lines.push("Run is on hold. Nothing continues until a resume, retry or cancel decision.");
  if (r.run?.changesRequested && !r.followUpRun) lines.push("Changes requested. Only an explicit retry (creates a follow-up run), reject or cancel applies now.");
  if (r.note) lines.push(r.note);
  if (r.run) lines.push(`Run status reported by the backend: ${r.run.status} · fix ${r.run.fixStatus}.`);
  if (r.actor) lines.push(`Recorded as “${r.actor}” (server-side operator label, not authentication).`);
  if (r.applied) {
    return { kind: "applied", headline: `Applied by the backend: ${r.applied.subjectType === "pr" ? "PR proposal" : "run"} → ${r.applied.status}`, lines };
  }
  return { kind: "recorded", headline: "Decision recorded. No state transition was applied.", lines };
}
