import { FIX_LABEL, RUNG_LABEL, fixStatement, rungHolds } from "@/lib/domain/ladder";
import { LADDER_RUNGS, type FixStatus, type VerificationLadder } from "@/lib/domain/types";
import { cx } from "../ui/cx";

/**
 * Backend verification ladder: five rungs, each shown as reached only when the backend says so AND
 * cites evidence ids. A rejected fix is marked separately; it is never shown as partly verified.
 */
export function FixLadder({ ladder, fixStatus, tone = "console", variant = "compact" }: {
  ladder: VerificationLadder; fixStatus: FixStatus; tone?: "console" | "paper"; variant?: "compact" | "full";
}) {
  const rejected = fixStatus === "rejected";
  const fill = (i: number, holds: boolean) => {
    if (!holds) return tone === "console" ? "border border-dashed border-[#3a414c]" : "border border-dashed border-paper-ink-3/50";
    if (i >= 3) return tone === "console" ? "bg-ok" : "bg-paper-ok";
    return tone === "console" ? "bg-ink-2" : "bg-paper-ink-3";
  };

  if (variant === "compact") {
    return (
      <span className="inline-flex items-center gap-[3px]" role="img" aria-label={`Fix: ${fixStatement(fixStatus)}`} title={fixStatement(fixStatus)}>
        {LADDER_RUNGS.map((r, i) => <span key={r} className={cx("h-1.5 w-4 rounded-[2px]", fill(i, rungHolds(ladder, r)))} />)}
        {rejected ? <span className={cx("ml-1 font-mono text-[11px]", tone === "console" ? "text-fail-ink" : "text-paper-fail")}>✕</span> : null}
      </span>
    );
  }
  return (
    <div>
      <ol className="flex flex-col gap-2" aria-label="Verification ladder">
        {LADDER_RUNGS.map((r, i) => {
          const holds = rungHolds(ladder, r);
          return (
            <li key={r} className="grid grid-cols-[24px_minmax(0,1fr)] items-start gap-x-3">
              <span className={cx("mt-1.5 h-2 w-6 rounded-[2px]", fill(i, holds))} />
              <span>
                <span className={cx("text-[13px]", holds ? (i >= 3 ? "text-ok-ink" : "text-ink") : "text-ink-3")}>{RUNG_LABEL[r]}</span>
                {holds ? (
                  <span className="block font-mono text-[11px] break-all text-ink-3">{ladder[r].evidenceIds.join(" · ")}</span>
                ) : (
                  <span className="block font-mono text-[11px] text-ink-4">no supporting evidence</span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 border-t border-line-soft pt-2.5 text-xs">
        <span className="label mr-2">Fix status</span>
        <span className={cx("font-mono", rejected ? "text-fail-ink" : fixStatus === "human_approved" || fixStatus === "sonar_verified" ? "text-ok-ink" : "text-ink")}>{FIX_LABEL[fixStatus]}</span>
        <span className="block text-ink-2">{fixStatement(fixStatus)}</span>
      </p>
    </div>
  );
}
