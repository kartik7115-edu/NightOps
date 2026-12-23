import { cx } from "./cx";

/** Marks a value the backend did not provide. Never replaced by an estimate or a default. */
export function Unavailable({ reason, inline, className, tone = "console" }: { reason: string; inline?: boolean; className?: string; tone?: "console" | "paper" }) {
  const color = tone === "console" ? "text-ink-3 border-line-strong" : "text-paper-ink-3 border-paper-ink-3/40";
  if (inline) {
    return <span className={cx("font-mono text-[11px]", color.split(" ")[0], className)} title={reason}>— unavailable</span>;
  }
  return (
    <p className={cx("rounded-md border border-dashed px-3 py-2.5 text-xs", color, className)}>
      <span className="font-mono text-[11px] font-medium tracking-[0.04em]">UNAVAILABLE</span>
      <span className="mx-1.5">·</span>
      {reason}
    </p>
  );
}
