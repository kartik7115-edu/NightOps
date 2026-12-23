"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { DecisionResult } from "@/lib/api/contract";
import type { Problem } from "@/lib/api/problem";
import { shortId } from "@/lib/domain/derive";
import { decisionOutcome } from "@/lib/domain/decision";
import { cx } from "../ui/cx";

/**
 * Backend decision responses from this tab. Pages refresh after a decision and the item that was decided
 * often leaves the review queue, so the response is kept here (above the page) to stay visible.
 */
/** Either the backend's response, or its refusal. */
export type DecisionRecord = { runId: string; subject: string; decision: string } & ({ result: DecisionResult; problem?: undefined } | { problem: Problem; result?: undefined });

interface Store { records: DecisionRecord[]; add: (r: DecisionRecord) => void }
const Ctx = createContext<Store | null>(null);

export function DecisionOutcomesProvider({ children }: { children: React.ReactNode }) {
  const [records, setRecords] = useState<DecisionRecord[]>([]);
  const add = useCallback((r: DecisionRecord) => setRecords((prev) => [r, ...prev].slice(0, 10)), []);
  const value = useMemo(() => ({ records, add }), [records, add]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDecisionOutcomes(): Store {
  return useContext(Ctx) ?? { records: [], add: () => {} };
}

/** Latest backend decision response: for one run, or across runs when runId is omitted. */
export function LatestDecision({ runId }: { runId?: string }) {
  const { records } = useDecisionOutcomes();
  const r = records.find((x) => !runId || x.runId === runId);
  if (!r) return null;
  return (
    <section aria-label="Latest decision" className="mb-5">
      <div className="mb-1.5 text-xs text-ink-3">
        Latest decision from this tab · {r.decision.replace("_", " ")} on {r.subject === "pr" ? "the PR proposal of " : ""}
        <Link href={`/runs/${r.runId}`} className="font-mono hover:text-ink">run {shortId(r.runId)}</Link>
      </div>
      {r.result ? <DecisionOutcomeView result={r.result} /> : (
        <div role="alert" className="rounded-md border border-[#4a2427] bg-raised p-3 text-[13px]">
          <div className="font-mono text-[11px] font-medium tracking-[0.04em] text-fail-ink">REFUSED BY BACKEND{r.problem.status ? ` · ${r.problem.status}` : ""}</div>
          <div className="mt-1 font-medium">{r.problem.title}</div>
          <p className="mt-1 text-xs text-ink-2">{r.problem.message}</p>
          <p className="mt-1 text-xs text-ink-3">Nothing was applied. The page now shows the backend&apos;s current state.</p>
        </div>
      )}
    </section>
  );
}

/** One backend decision response, stated as the backend reported it. */
export function DecisionOutcomeView({ result }: { result: DecisionResult }) {
  const o = decisionOutcome(result);
  return (
    <div className="rounded-md border border-line-strong bg-raised p-3 text-[13px]" role="status">
      <div className={cx("font-mono text-[11px] font-medium tracking-[0.04em]", o.kind === "applied" ? "text-ok-ink" : "text-review-ink")}>
        {o.kind === "applied" ? "APPLIED BY BACKEND" : "RECORDED · NOT APPLIED"}
      </div>
      <div className="mt-1 font-medium">{o.headline}</div>
      <ul className="mt-1 flex flex-col gap-0.5 text-xs text-ink-2">{o.lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <div className="mt-1.5 font-mono text-[11px] text-ink-3">decision {result.decisionId} · evidence {result.evidenceId}</div>
    </div>
  );
}
