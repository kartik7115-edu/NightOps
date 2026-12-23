import { getApi } from "@/lib/api";
import type { AppContext } from "@/lib/api/contract";
import { problemOf, type Problem } from "@/lib/api/problem";
import { Sidebar } from "@/components/shell/Sidebar";
import { TopBar } from "@/components/shell/TopBar";
import { BackendProblem } from "@/components/ui/BackendProblem";
import { SimulatedActionsProvider } from "@/components/simulated/SimulatedActions";
import { DecisionOutcomesProvider } from "@/components/run/DecisionOutcomes";

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  let ctx: AppContext | null = null;
  let problem: Problem | null = null;
  try {
    ctx = await (await getApi()).getContext();
  } catch (e) {
    problem = problemOf(e);
    if (!problem) throw e;
  }
  if (!ctx) {
    // No shell context: integrations and counts are unknown, so none are shown rather than guessed.
    return (
      <main className="px-4 pt-6 pb-16 sm:px-8">
        <div className="mx-auto w-full max-w-[1160px]">{problem ? <BackendProblem problem={problem} /> : null}</div>
      </main>
    );
  }
  return (
    <SimulatedActionsProvider><DecisionOutcomesProvider>
      <div className="flex min-h-dvh flex-col lg:flex-row">
        <Sidebar reviewCount={ctx.reviewCount} running={ctx.activeBatch?.status === "running"} integrations={ctx.source.integrations} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar ctx={ctx} />
          <main className="flex-1 px-4 pt-6 pb-16 sm:px-8">
            <div className="mx-auto w-full max-w-[1160px]">{children}</div>
          </main>
        </div>
      </div>
    </DecisionOutcomesProvider></SimulatedActionsProvider>
  );
}
