import type { BatchStatus, FixStatus, Lifecycle, PrStatus, Run } from "./types";

export interface StatusMeta {
  label: string;
  glyph: string;
  chip: string;
  paperChip: string;
  swatch: string;
  needsHuman: boolean;
  terminal: boolean;
}

/** Backend lifecycle states → visual treatment. */
export const STATUS: Record<Lifecycle, StatusMeta> = {
  queued: { label: "QUEUED", glyph: "○", chip: "text-ink-3 border border-dashed border-line-strong", paperChip: "text-paper-ink-3 border border-dashed border-paper-ink-3/40", swatch: "border border-dashed border-[#3a414c]", needsHuman: false, terminal: false },
  running: { label: "RUNNING", glyph: "●", chip: "text-run-ink bg-run/12", paperChip: "text-[#0e5f6e] bg-[#d8eef2]", swatch: "bg-run pulse-soft", needsHuman: false, terminal: false },
  succeeded: { label: "SUCCEEDED", glyph: "✓", chip: "text-ok-ink bg-ok/12", paperChip: "text-paper-ok bg-[#dcefe3]", swatch: "bg-ok", needsHuman: false, terminal: true },
  failed: { label: "FAILED", glyph: "✕", chip: "text-fail-ink bg-fail/14", paperChip: "text-paper-fail bg-[#f6dcdc]", swatch: "bg-fail", needsHuman: false, terminal: true },
  cancelled: { label: "CANCELLED", glyph: "■", chip: "text-ink-2 bg-raised", paperChip: "text-paper-ink-2 bg-[#e4e5e0]", swatch: "bg-ink-4", needsHuman: false, terminal: true },
  blocked: { label: "BLOCKED", glyph: "⊘", chip: "text-block-ink bg-block/13", paperChip: "text-paper-block bg-[#f7e1d2]", swatch: "bg-block", needsHuman: true, terminal: false },
  needs_review: { label: "NEEDS REVIEW", glyph: "◐", chip: "text-review-ink bg-review/12", paperChip: "text-paper-review bg-[#f3e4be]", swatch: "bg-review", needsHuman: true, terminal: false },
  indeterminate: { label: "INDETERMINATE", glyph: "?", chip: "text-review-ink hatch-review", paperChip: "text-paper-review border border-[#d9be7a] bg-[repeating-linear-gradient(135deg,#f3e4be_0_3px,transparent_3px_6px)]", swatch: "hatch-review-solid", needsHuman: true, terminal: false },
};

/** Batch statuses reuse lifecycle visuals. */
export const BATCH_STATUS_AS: Record<BatchStatus, Lifecycle> = { queued: "queued", running: "running", paused: "blocked", completed: "succeeded" };
export const BATCH_LABEL: Record<BatchStatus, string> = { queued: "QUEUED", running: "RUNNING", paused: "PAUSED", completed: "COMPLETED" };

export const PR_LABEL: Record<PrStatus, string> = {
  proposed: "DRY-RUN PROPOSAL",
  approved_for_creation: "APPROVED · NOT CREATED",
  created: "CREATED ON GITHUB",
  rejected: "REJECTED",
  closed: "CLOSED",
};

/**
 * Presentation state of a run: what the UI headline says. It is derived from the backend
 * lifecycle state plus the fix status and never replaces them (both stay visible).
 */
export function presentRun(run: Pick<Run, "status" | "fixStatus">, opts: { waitingForScan?: boolean } = {}): { label: string; as: Lifecycle } {
  const s = run.status;
  const f: FixStatus = run.fixStatus;
  if (s === "running" && opts.waitingForScan) return { label: "WAITING FOR SONAR SCAN", as: "needs_review" };
  if (s === "needs_review") return { label: f === "sonar_verified" ? "VERIFIED · AWAITING REVIEW" : "AWAITING REVIEW", as: "needs_review" };
  if (s === "succeeded") return { label: f === "human_approved" ? "HUMAN-APPROVED" : "SUCCEEDED", as: "succeeded" };
  if (s === "failed" && f === "rejected") return { label: "REJECTED", as: "failed" };
  return { label: STATUS[s].label, as: s };
}
