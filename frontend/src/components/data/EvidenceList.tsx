import { hms, dayShort } from "@/lib/domain/format";
import { KIND_LABEL } from "@/lib/domain/trust";
import type { Evidence } from "@/lib/domain/types";
import { TrustChip } from "../status/TrustChip";
import { cx } from "../ui/cx";

/** Evidence records with id, timestamp, source and trust. AI claims are visually distinct and never read as facts. */
export function EvidenceList({ evidence, highlight }: { evidence: Evidence[]; highlight?: string[] }) {
  if (!evidence.length) return <p className="px-4 py-4 text-ink-3">No evidence recorded.</p>;
  return (
    <ol className="flex flex-col">
      {evidence.map((e) => (
        <li
          key={e.id}
          id={e.id}
          className={cx(
            "grid scroll-mt-4 grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-1 border-b border-line-soft px-4 py-2.5 last:border-b-0 sm:grid-cols-[64px_minmax(0,1fr)_150px]",
            e.kind === "ai_claim" && "bg-[#141209]",
            highlight?.includes(e.id) && "shadow-[inset_2px_0_0_var(--color-accent)]",
          )}
        >
          <time dateTime={e.createdAt} className="font-mono text-xs text-ink-3 tnum" title={`${dayShort(e.createdAt)} ${hms(e.createdAt)}`}>{hms(e.createdAt)}</time>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[13px] font-medium">{KIND_LABEL[e.kind]}</span>
              <span className="font-mono text-[11px] text-ink-3">{e.id}</span>
            </div>
            <p className={cx("mt-0.5 text-[13px] break-words", e.kind === "ai_claim" ? "text-[#d8d2c2] italic" : "text-[#c9ced4]")}>
              {e.kind === "ai_claim" ? "Model says: " : ""}{e.summary}
            </p>
            <p className="mt-0.5 font-mono text-[11px] break-all text-ink-3">source {e.source} · {e.subjectType} {e.subjectId} · sha256 {e.sha256.slice(0, 10)}…{e.origin === "fixture" ? " · fixture" : ""}</p>
          </div>
          <span className="col-start-2 sm:col-start-auto sm:justify-self-end"><TrustChip level={e.trustLevel} label={e.trust} /></span>
        </li>
      ))}
    </ol>
  );
}
