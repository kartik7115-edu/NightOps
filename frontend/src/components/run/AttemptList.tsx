import Link from "next/link";
import { hm, hms } from "@/lib/domain/format";
import type { Attempt, Evidence, RunStage } from "@/lib/domain/types";
import { StatusChip } from "../status/StatusChip";
import { TrustChip } from "../status/TrustChip";
import { STAGE_LABEL } from "./StageList";

/**
 * Execution attempts with the evidence recorded against each. The backend exposes no log stream;
 * the evidence trail is the record of what happened.
 */
export function AttemptList({ attempts, stages, evidence }: { attempts: Attempt[]; stages: RunStage[]; evidence: Evidence[] }) {
  if (!attempts.length) return <p className="text-ink-3">No attempt has started. Planned stages are not attempts.</p>;
  const stageOf = (id: string) => stages.find((s) => s.id === id);
  return (
    <ol className="flex flex-col gap-3">
      {attempts.map((a) => {
        const st = stageOf(a.stageId);
        const ev = evidence.filter((e) => e.subjectType === "attempt" && e.subjectId === a.id);
        return (
          <li key={a.id} className="rounded-md border border-line bg-sunken">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip status={a.status} />
                <span className="font-medium">{st ? STAGE_LABEL[st.kind] : a.stageId} · attempt {a.attemptNo}</span>
                <span className="font-mono text-[11px] text-ink-3">{a.executor === "tirion" ? "Tirion" : "hardened Docker"} · {a.id}</span>
              </div>
              <span className="font-mono text-[11px] text-ink-3">{a.startedAt ? hm(a.startedAt) : "—"} → {a.endedAt ? hm(a.endedAt) : "not ended"}</span>
            </div>
            <div className="px-3 py-2 font-mono text-[11px] text-ink-2">
              {a.sessionId ? <>session {a.sessionId} · </> : null}
              containers {a.containerNames.length ? a.containerNames.join(", ") : "none recorded"}
              {a.retryDecisionId ? <> · retry decision {a.retryDecisionId}</> : null}
            </div>
            {ev.length ? (
              <ul className="border-t border-line-soft">
                {ev.map((e) => (
                  <li key={e.id} className="grid grid-cols-[60px_minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1.5 text-xs">
                    <span className="font-mono text-ink-4 tnum">{hms(e.createdAt)}</span>
                    <span className={e.kind === "ai_claim" ? "break-words text-[#d8d2c2] italic" : "break-words text-[#c9ced4]"}>
                      {e.kind === "ai_claim" ? "Model says: " : ""}{e.summary} <Link href={`#${e.id}`} className="font-mono text-[11px] text-ink-3 not-italic hover:text-ink">{e.id}</Link>
                    </span>
                    <TrustChip level={e.trustLevel} label={e.trust} />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
