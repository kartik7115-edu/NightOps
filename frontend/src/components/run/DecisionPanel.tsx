"use client";

import { useId, useState, useTransition } from "react";
import { recordDecisionAction } from "@/app/actions";
import type { DecisionKind, Lifecycle, PrStatus } from "@/lib/domain/types";
import { SimulatedNote, useSimulatedActions } from "../simulated/SimulatedActions";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { useDecisionOutcomes } from "./DecisionOutcomes";

const LABEL: Record<DecisionKind, string> = {
  approve: "Approve", reject: "Reject", request_changes: "Request changes", hold: "Hold", retry: "Retry",
  resume: "Resume", cancel: "Cancel", unblock: "Unblock",
};
const HINT: Partial<Record<DecisionKind, string>> = {
  approve: "Run → succeeded; the fix becomes human-approved only if SonarQube confirmed it. No GitHub PR is created.",
  reject: "Run → failed, fix → rejected, any open PR proposal → rejected.",
  request_changes: "Run → blocked. The PR proposal is rejected; evidence and attempts are kept. Nothing executes.",
  hold: "No transition. Every continuation is refused until resume, retry or cancel.",
  retry: "After requested changes: closes this run and creates a queued follow-up run. Otherwise recorded for the host's guarded phase. Nothing executes now.",
  resume: "Releases a hold, or (indeterminate runs) is recorded for the guarded phase, which only replays a proven result.",
  unblock: "Run → queued.",
  cancel: "Run → cancelled.",
};

/**
 * An explicit human decision on a run or PR proposal. The backend sets the actor; the user gives a reason.
 * Mock mode: kept in this browser tab only. HTTP mode: sent through a Next.js server action with the status
 * the user was looking at, so a stale decision is refused (409) instead of applied.
 */
export function DecisionPanel({ runId, subjectType = "run", subjectId, options, expectedStatus, simulated, title }: {
  runId: string; subjectType?: "run" | "pr"; subjectId?: string; options: DecisionKind[]; expectedStatus: Lifecycle | PrStatus;
  simulated: boolean; title: string;
}) {
  const outcomes = useDecisionOutcomes();
  const key = `${subjectType}:${subjectId ?? runId}`;
  const { actions, record, undo } = useSimulatedActions();
  const done = actions[key];
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState<DecisionKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const reasonId = useId();

  function pick(d: DecisionKind) {
    if (reason.trim().length < 8) return setError("Write a reason of at least 8 characters for the audit trail.");
    setError(null);
    setChoice(d);
  }
  function confirm() {
    if (!choice) return;
    if (simulated) {
      record({ targetId: key, action: LABEL[choice], note: reason.trim() });
      setChoice(null);
      return;
    }
    const decision = choice;
    start(async () => {
      const r = await recordDecisionAction(runId, { decision, reason, subjectType, subjectId, expectedStatus });
      setChoice(null);
      // Shown by <LatestDecision>, which survives the refresh that may remove this panel.
      if (r.ok) { setReason(""); outcomes.add({ runId, subject: subjectType, decision, result: r.data }); }
      else if (!r.simulated) outcomes.add({ runId, subject: subjectType, decision, problem: r.problem });
    });
  }

  if (done) {
    return (
      <div className="flex flex-col gap-2.5">
        <div className="text-sm font-semibold">{title}</div>
        <div className="rounded-md border border-[#4a5487] bg-[#11142a] p-3">
          <div className="font-mono text-[11px] font-medium tracking-[0.04em] text-accent-soft">SIMULATED DECISION · NOT SENT</div>
          <div className="mt-1 font-medium">{done.action}</div>
          <div className="mt-1 text-xs text-ink-2">“{done.note}”</div>
        </div>
        <SimulatedNote>Kept in this browser tab only. No decision record, evidence or state change exists in any backend; the run keeps its recorded state.</SimulatedNote>
        <Button variant="ghost" className="self-start" onClick={() => undo(key)}>Clear simulated decision</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="text-sm font-semibold">{title}</div>
      <label htmlFor={reasonId} className="label">Reason (required)</label>
      <textarea id={reasonId} rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} placeholder="Recorded with the decision as evidence"
        aria-invalid={!!error} className={cx("w-full resize-y rounded-md border bg-[#0d0f12] px-2.5 py-2 text-[13px] text-ink placeholder:text-ink-4", error ? "border-fail" : "border-line-strong")} />
      <p aria-live="polite" className="text-xs text-fail-ink">{error}</p>
      {choice ? (
        <div className="rounded-md border border-line-strong bg-raised p-3">
          <p className="text-[13px]">Confirm <span className="font-medium">{LABEL[choice]}</span> on a <span className="font-mono">{expectedStatus}</span> {subjectType === "pr" ? "PR proposal" : "run"}?</p>
          {HINT[choice] ? <p className="mt-1 text-xs text-ink-2">{subjectType === "pr" ? (choice === "approve" ? "Proposal → approved for creation. The GitHub adapter is dry-run: no PR is created." : "Proposal → rejected.") : HINT[choice]}</p> : null}
          <div className="mt-2.5 flex gap-2">
            <Button variant="primary" onClick={confirm} disabled={pending}>{simulated ? "Confirm (simulated)" : pending ? "Sending…" : "Confirm"}</Button>
            <Button variant="ghost" onClick={() => setChoice(null)} disabled={pending}>Back</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((d, i) => (
            <Button key={d} variant={i === 0 ? "primary" : d === "reject" || d === "cancel" ? "danger" : "secondary"} onClick={() => pick(d)}>{LABEL[d]}</Button>
          ))}
        </div>
      )}
      {simulated
        ? <SimulatedNote>Simulated action · mock mode keeps this in the browser tab. No decision is sent to any backend.</SimulatedNote>
        : <p className="text-[11px] text-ink-3">The backend records its own operator label as the actor. It is a label, not authentication.</p>}
    </div>
  );
}
