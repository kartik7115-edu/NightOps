import { STATUS } from "@/lib/domain/status";
import type { Lifecycle } from "@/lib/domain/types";
import { cx } from "../ui/cx";

/** The single status → glyph/colour/label mapping. Never pick status colours elsewhere. */
export function StatusChip({ status, label, tone = "console", size = "sm", className }: {
  status: Lifecycle; label?: string; tone?: "console" | "paper"; size?: "sm" | "md"; className?: string;
}) {
  const meta = STATUS[status];
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded font-mono font-medium tracking-[0.04em]",
        size === "sm" ? "h-5 px-[7px] text-[11px]" : "h-6 px-2 text-xs",
        tone === "console" ? meta.chip : meta.paperChip,
        className,
      )}
    >
      {status === "running" ? (
        <span aria-hidden className="pulse-soft size-1.5 rounded-full bg-run" />
      ) : (
        <span aria-hidden>{meta.glyph}</span>
      )}
      {label ?? meta.label}
    </span>
  );
}

export function Swatch({ status, className, label }: { status: Lifecycle; className?: string; label?: string }) {
  return <span role="img" aria-label={label ?? STATUS[status].label.toLowerCase()} className={cx("inline-block size-3 rounded-[3px]", STATUS[status].swatch, className)} />;
}
