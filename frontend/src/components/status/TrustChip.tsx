import { TRUST_TONE } from "@/lib/domain/trust";
import type { TrustLevel } from "@/lib/domain/types";
import { cx } from "../ui/cx";

/** Trust classification of one evidence record. The backend label is kept verbatim in the tooltip. */
export function TrustChip({ level, label, tone = "console" }: { level: TrustLevel; label: string | null; tone?: "console" | "paper" }) {
  const t = TRUST_TONE[level];
  return (
    <span title={label ?? "no trust label from backend"} className={cx("inline-flex h-5 items-center whitespace-nowrap rounded px-[7px] font-mono text-[11px] font-medium tracking-[0.04em]", tone === "console" ? t.chip : t.paperChip)}>
      {t.label}
    </span>
  );
}
