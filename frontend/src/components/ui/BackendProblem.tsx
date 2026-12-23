import type { Problem } from "@/lib/api/problem";
import { Panel } from "./Panel";

/** Server-rendered backend failure. Production builds hide thrown messages, so failures are classified and rendered here. */
export function BackendProblem({ problem }: { problem: Problem }) {
  return (
    <Panel className="mt-6 border-[#4a2427] p-6" role="alert">
      <div className="font-mono text-[11px] font-medium tracking-[0.04em] text-fail-ink">
        {problem.kind === "unavailable" ? "BACKEND UNAVAILABLE" : problem.kind === "contract" ? "CONTRACT MISMATCH" : `${problem.status || ""} ${problem.code}`.trim().toUpperCase()}
      </div>
      <h1 className="mt-1 text-base font-semibold">{problem.title}</h1>
      <p className="mt-2 text-ink-2">{problem.message}</p>
      <p className="mt-3 text-xs text-ink-3">Nothing on this page is current. Reload once the backend is available.</p>
    </Panel>
  );
}
