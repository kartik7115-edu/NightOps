import Link from "next/link";
import { hm } from "@/lib/domain/format";
import { observedSecurity } from "@/lib/domain/derive";
import type { Evidence } from "@/lib/domain/types";
import { Unavailable } from "../ui/Unavailable";

/** Container restrictions as recorded in container_execution evidence (docker inspect), not as configured. */
export function Guardrails({ evidence }: { evidence: Evidence[] }) {
  const sec = observedSecurity(evidence);
  if (!sec) return <Unavailable reason="no container execution evidence with a docker inspect record yet" />;
  return (
    <div>
      <p className="text-xs text-ink-2">
        Observed by <span className="font-mono">docker inspect</span> for <span className="font-mono">{String(sec.evidence.payload.container ?? "container")}</span> at {hm(sec.evidence.createdAt)}.
      </p>
      <ul className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 font-mono text-xs">
        {sec.checks.map((c) => (
          <li key={c.label} className="contents">
            <span className={c.ok ? "text-ok-ink" : "text-fail-ink"} aria-label={c.ok ? "as required" : "not as required"}>{c.ok ? "✓" : "✕"}</span>
            <span className="text-[#c9ced4]"><span className="text-ink-3">{c.label}</span> {c.observed}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 font-mono text-[11px] text-ink-3">
        evidence <Link href={`/runs/${sec.evidence.runId}#${sec.evidence.id}`} className="hover:text-ink">{sec.evidence.id}</Link> · observed (hardened container)
      </p>
    </div>
  );
}
