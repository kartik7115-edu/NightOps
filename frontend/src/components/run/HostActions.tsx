"use client";

import { useState, useTransition } from "react";
import { regenerateReportAction, startBatchAction, startRunPhaseAction, type ActionResult } from "@/app/actions";
import type { HostPhase } from "@/lib/domain/types";
import { SimulatedNote } from "../simulated/SimulatedActions";
import { Button } from "../ui/Button";

type Outcome = ActionResult<unknown> | { ok: false; simulated: true };

/** One write with an explicit confirm step. Reports only what the backend acknowledged. */
function ConfirmedWrite({ label, confirmText, simulated, run, success }: {
  label: string; confirmText: string; simulated: boolean;
  run: () => Promise<Outcome>; success: (data: unknown) => string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<Outcome | null>(null);
  const [pending, start] = useTransition();
  if (simulated) {
    return (
      <div className="flex flex-col gap-1.5">
        <Button variant="secondary" disabled className="self-start">{label}</Button>
        <SimulatedNote>Mock mode cannot start hosts, batches or reports. Nothing is sent.</SimulatedNote>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <div className="rounded-md border border-line-strong bg-raised p-3">
          <p className="text-[13px]">{confirmText}</p>
          <div className="mt-2.5 flex gap-2">
            <Button variant="primary" disabled={pending} onClick={() => start(async () => { setResult(await run()); setConfirming(false); })}>{pending ? "Sending…" : "Confirm"}</Button>
            <Button variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <Button variant="secondary" className="self-start" onClick={() => { setResult(null); setConfirming(true); }}>{label}</Button>
      )}
      {result?.ok ? <p role="status" className="text-xs text-ink-2">{success(result.data)}</p> : null}
      {result && !result.ok && !result.simulated ? (
        <p role="alert" className="rounded-md border border-[#4a2427] px-2.5 py-1.5 text-xs text-fail-ink"><span className="font-medium">{result.problem.title}.</span> {result.problem.message}</p>
      ) : null}
    </div>
  );
}

const PHASE: Record<HostPhase, { label: string; confirm: string }> = {
  run: { label: "Start run", confirm: "Start the workflow host for this queued run? It executes the full pipeline in the hardened sandbox." },
  resolve: { label: "Reconcile (resolve)", confirm: "Start the resolve phase? It reconciles the interrupted run from systems of record and never re-executes. It refuses while anything of the run is live." },
  guarded: { label: "Continue (guarded)", confirm: "Start the guarded phase? It continues only with an unused retry / resume / unblock decision and refuses otherwise." },
};

export function RunPhaseButton({ runId, phase, simulated }: { runId: string; phase: HostPhase; simulated: boolean }) {
  return (
    <ConfirmedWrite label={PHASE[phase].label} confirmText={PHASE[phase].confirm} simulated={simulated}
      run={() => startRunPhaseAction(runId, phase)}
      success={() => `The backend launched the ${phase} phase. That is not an outcome: the host enforces its guards and records a refusal or result under host runs and evidence. Reload to follow it.`} />
  );
}

export function BatchStartButton({ batchId, status, simulated }: { batchId: string; status: "queued" | "paused"; simulated: boolean }) {
  return (
    <ConfirmedWrite label={status === "queued" ? "Start batch" : "Continue batch"} simulated={simulated}
      confirmText={status === "queued" ? "Start this batch? Its runs are processed one after another by the batch runner." : "Continue this paused batch? The runner refuses if the interrupted run has not been reconciled and decided."}
      run={() => startBatchAction(batchId)}
      success={() => "The backend launched the batch runner. Run states change only as the runner records them. SonarQube scans remain operator-triggered."} />
  );
}

export function RegenerateReportButton({ batchId, simulated }: { batchId: string; simulated: boolean }) {
  return (
    <ConfirmedWrite label="Regenerate report" simulated={simulated}
      confirmText="Create a new report version from the current persisted records? Earlier versions are kept unchanged."
      run={() => regenerateReportAction(batchId)}
      success={(d) => { const r = d as { id: string; previousReportId: string | null }; return `New version ${r.id} created${r.previousReportId ? `; ${r.previousReportId} is kept unchanged` : ""}.`; }} />
  );
}
