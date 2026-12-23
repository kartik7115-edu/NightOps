import Link from "next/link";
import { hms, dayShort } from "@/lib/domain/format";
import { shortId } from "@/lib/domain/derive";
import type { BatchEvent } from "@/lib/domain/types";

const LABEL: Record<string, string> = {
  batch_created: "Batch created", batch_started: "Batch runner started", batch_continued: "Batch runner continued", batch_paused: "Batch paused",
  batch_completed: "Batch completed", run_started: "Run started", run_settled: "Run settled", operator_action_required: "Operator action required",
};

/** Batch events as recorded by the backend batch runner, newest first. */
export function BatchEvents({ events, limit }: { events: BatchEvent[]; limit?: number }) {
  const rows = [...events].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit ?? events.length);
  if (!rows.length) return <p className="px-4 py-4 text-ink-3">No batch events recorded.</p>;
  return (
    <ol>
      {rows.map((e, i) => (
        <li key={i} className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 border-b border-line-soft px-4 py-2.5 last:border-b-0 sm:grid-cols-[64px_minmax(0,1fr)_170px]">
          <time dateTime={e.at} title={dayShort(e.at)} className="font-mono text-xs text-ink-3 tnum">{hms(e.at)}</time>
          <span className="min-w-0 text-[13px]">
            {LABEL[e.event] ?? e.event}
            {typeof e.status === "string" ? <span className="text-ink-2"> · {e.status.replace("_", " ")}</span> : null}
            {typeof e.kind === "string" ? <span className="text-ink-2"> · {e.kind.replace("_", " ")}</span> : null}
            {typeof e.reason === "string" ? <span className="block text-xs text-ink-2">{e.reason}</span> : null}
          </span>
          <span className="col-start-2 font-mono text-xs text-ink-2 sm:col-start-auto sm:text-right">
            {e.runId ? <Link href={`/runs/${e.runId}`} className="hover:text-ink">run {shortId(e.runId)}</Link> : "batch"}
          </span>
        </li>
      ))}
    </ol>
  );
}
