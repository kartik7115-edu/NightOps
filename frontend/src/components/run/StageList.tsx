import { duration, hm } from "@/lib/domain/format";
import type { RunStage, StageKind } from "@/lib/domain/types";
import { STATUS } from "@/lib/domain/status";
import { cx } from "../ui/cx";

export const STAGE_LABEL: Record<StageKind, string> = {
  investigate: "Investigate", plan: "Plan", develop: "Develop (Tirion)", test: "Test (hardened container)",
  verify: "Verify (SonarQube)", pull_request: "PR proposal (dry-run)", review: "Human review",
};

export function StageList({ stages, waitingForScan }: { stages: RunStage[]; waitingForScan?: boolean }) {
  return (
    <ol className="flex flex-col">
      {stages.map((s, idx) => {
        const last = idx === stages.length - 1;
        const node =
          s.status === "succeeded" ? <span className="flex size-5 items-center justify-center rounded-full bg-ok/15 text-[11px] text-ok-ink">✓</span>
          : s.status === "failed" ? <span className="flex size-5 items-center justify-center rounded-full bg-fail/15 text-[11px] text-fail-ink">✕</span>
          : s.status === "running" ? <span className="pulse-soft flex size-5 items-center justify-center rounded-full border-2 border-run"><span className="size-1.5 rounded-full bg-run" /></span>
          : s.status === "queued" ? <span className="block size-5 rounded-full border border-dashed border-[#3a414c]" />
          : <span className={cx("flex size-5 items-center justify-center rounded-full text-[11px]", STATUS[s.status].chip)}>{STATUS[s.status].glyph}</span>;
        const time = s.startedAt ? (s.endedAt ? `${hm(s.startedAt)} → ${hm(s.endedAt)} · ${duration(s.startedAt, s.endedAt)}` : `${hm(s.startedAt)} → not ended`) : "not started";
        return (
          <li key={s.id} className="flex gap-3">
            <div className="flex flex-col items-center">
              {node}
              {!last ? <span className={cx("mt-1 w-px flex-1", s.status === "succeeded" ? "bg-[#2a4a38]" : "border-l border-dashed border-[#3a414c]")} /> : null}
            </div>
            <div className={cx("min-w-0", !last && "pb-3.5")}>
              <div className={cx("font-medium", s.status === "running" ? "text-run-ink" : s.status === "queued" ? "text-ink-3" : "text-ink")}>{STAGE_LABEL[s.kind]}</div>
              <div className="font-mono text-[11px] text-ink-3">{s.status.replace("_", " ")} · {time}</div>
              {s.kind === "verify" && s.status === "running" && waitingForScan ? <div className="mt-0.5 text-xs text-review-ink">waiting for an operator SonarQube scan</div> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Seven squares, one per stage, in order. */
export function StageStrip({ stages }: { stages: RunStage[] }) {
  return (
    <span className="inline-flex gap-[3px]" role="img" aria-label={stages.map((s) => `${s.kind} ${s.status}`).join(", ")}>
      {stages.map((s) => <span key={s.id} title={`${STAGE_LABEL[s.kind]}: ${s.status}`} className={cx("inline-block size-3 rounded-[3px]", STATUS[s.status].swatch)} />)}
    </span>
  );
}
