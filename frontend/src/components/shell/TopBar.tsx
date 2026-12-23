import { Lock } from "lucide-react";
import type { AppContext } from "@/lib/api/contract";
import { dayShort, hm } from "@/lib/domain/format";
import { ScenarioSwitch } from "./ScenarioSwitch";

/** Global strip on every page: repository and code provenance, data source, sandbox posture and data time. */
export function TopBar({ ctx }: { ctx: AppContext }) {
  const repo = ctx.repositories[0];
  return (
    <div className="no-print flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line-soft px-4 py-2.5 sm:px-8">
      <div className="flex min-w-0 items-center gap-2 font-mono text-xs text-ink-2">
        {repo ? (
          <>
            <span className="truncate">{repo.name}</span>
            <span className="text-ink-4">·</span>
            <span>{repo.defaultBranch}</span>
            {repo.codeProvenance === "fixture-sample" ? <span className="hidden text-ink-3 sm:inline">· synthetic sample code</span> : null}
          </>
        ) : (
          <span className="text-ink-3">no repository registered</span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        {ctx.dataSource === "mock" && ctx.scenario && ctx.scenarios ? <ScenarioSwitch current={ctx.scenario} options={ctx.scenarios} /> : null}
        {ctx.dataSource === "http" ? (
          <span className="inline-flex h-6 items-center rounded border border-line-strong px-2 font-mono text-[11px] font-medium tracking-[0.04em] text-ink-2">
            BACKEND · {ctx.source.mode.toUpperCase()} MODE
          </span>
        ) : null}
        <span className="inline-flex h-6 items-center gap-1.5 rounded bg-hover px-2 font-mono text-[11px] font-medium tracking-[0.04em] text-ink-2" title="Tests run only in the hardened launcher; restrictions are shown per container from docker inspect evidence">
          <Lock size={11} strokeWidth={2} aria-hidden />
          HARDENED SANDBOX
        </span>
        <span className="font-mono text-xs text-ink-3">
          {ctx.dataSource === "mock" ? "Snapshot" : "Loaded"} {dayShort(ctx.asOf)} · {hm(ctx.asOf)} IST
        </span>
      </div>
    </div>
  );
}
