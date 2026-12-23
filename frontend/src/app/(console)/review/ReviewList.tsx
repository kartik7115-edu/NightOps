"use client";

import Link from "next/link";
import { dayShort, hm } from "@/lib/domain/format";
import { shortId } from "@/lib/domain/derive";
import { PR_LABEL } from "@/lib/domain/status";
import type { DecisionKind, FixStatus, PullRequestProposal, ReviewItem, VerificationLadder } from "@/lib/domain/types";
import { StatusChip } from "@/components/status/StatusChip";
import { FixLadder } from "@/components/status/FixLadder";
import { Panel } from "@/components/ui/Panel";
import { SimulatedNote } from "@/components/simulated/SimulatedActions";
import { DecisionPanel } from "@/components/run/DecisionPanel";
import { LatestDecision } from "@/components/run/DecisionOutcomes";

export interface ReviewRow {
  item: ReviewItem;
  rule: string | null;
  file: string | null;
  ladder: VerificationLadder | null;
  fixStatus: FixStatus | null;
  pr: PullRequestProposal | null;
}

const GROUPS: { key: string; title: string; hint: string; match: (i: ReviewItem) => boolean }[] = [
  { key: "indeterminate", title: "Indeterminate runs", hint: "Effect unknown. Reconcile first, then record retry, resume, cancel or hold.", match: (i) => i.type === "run" && i.status === "indeterminate" },
  { key: "blocked", title: "Blocked runs", hint: "Waiting for a decision. After requested changes only retry (follow-up run), reject or cancel apply.", match: (i) => i.type === "run" && i.status === "blocked" },
  { key: "review", title: "Runs awaiting review", hint: "Approve, reject or request changes. Approval does not create a GitHub PR.", match: (i) => i.type === "run" && i.status === "needs_review" },
  { key: "pr", title: "Dry-run PR proposals", hint: "Approving marks a proposal approved for creation. The GitHub adapter is dry-run: nothing is created.", match: (i) => i.type === "pull_request" },
];

export function ReviewList({ rows, simulated }: { rows: ReviewRow[]; simulated: boolean }) {
  const lastView = <LatestDecision />;
  if (rows.length === 0) {
    return (
      <>{lastView}<Panel className="p-8 text-center">
        <StatusChip status="succeeded" label="NOTHING NEEDS YOU" />
        <p className="mt-3 text-ink-2">The review queue is empty.</p>
      </Panel></>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {lastView}
      {GROUPS.map((g) => {
        const group = rows.filter((r) => g.match(r.item));
        if (!group.length) return null;
        return (
          <section key={g.key} aria-label={g.title}>
            <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
              <h2 className="text-sm font-semibold">{g.title} <span className="font-mono text-xs font-normal text-ink-3">{group.length}</span></h2>
              <p className="text-xs text-ink-3">{g.hint}</p>
            </div>
            <Panel as="div">
              <ul>
                {group.map(({ item, rule, file, ladder, fixStatus, pr }) => (
                  <li key={item.type === "pull_request" ? item.pullRequestId : item.runId} className="grid gap-5 border-b border-line-soft px-4 py-4 last:border-b-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.type === "run" ? <StatusChip status={item.status} /> : (
                          <span className="inline-flex h-5 items-center rounded border border-dashed border-[#4a5487] px-[7px] font-mono text-[11px] font-medium tracking-[0.04em] text-accent-soft">{PR_LABEL[item.status]}</span>
                        )}
                        <Link href={`/runs/${item.runId}`} className="font-mono text-ink hover:text-accent-soft">run {shortId(item.runId)}</Link>
                        {item.type === "run" && item.held ? <span className="font-mono text-[11px] text-review-ink">ON HOLD</span> : null}
                        {item.type === "run" && item.changesRequested ? <span className="font-mono text-[11px] text-review-ink">CHANGES REQUESTED</span> : null}
                      </div>
                      {item.type === "pull_request" ? <p className="mt-1.5 text-[13px]">{item.title}</p> : null}
                      <p className="mt-1 font-mono text-xs text-ink-2">{rule ?? "issue not available"}{file ? ` · ${file}` : ""}</p>
                      {item.type === "run" && item.reason ? <p className="mt-1 text-[13px] text-ink-2">{item.reason}</p> : null}
                      {item.type === "pull_request" && pr ? <p className="mt-1 font-mono text-[11px] break-all text-ink-3">{pr.branch} → {pr.baseBranch} · not on GitHub</p> : null}
                      {ladder && fixStatus ? <div className="mt-2"><FixLadder ladder={ladder} fixStatus={fixStatus} /></div> : null}
                      <p className="mt-2 font-mono text-[11px] text-ink-3">in queue since {dayShort(item.since)} {hm(item.since)} · options from backend: {item.requiredDecision.join(", ")}</p>
                    </div>
                    <DecisionPanel
                      runId={item.runId}
                      subjectType={item.type === "pull_request" ? "pr" : "run"}
                      subjectId={item.type === "pull_request" ? item.pullRequestId : undefined}
                      options={item.requiredDecision as DecisionKind[]}
                      expectedStatus={item.status}
                      simulated={simulated}
                      title={item.type === "pull_request" ? "Decide on this proposal" : "Decide on this run"}
                    />
                  </li>
                ))}
              </ul>
            </Panel>
          </section>
        );
      })}
      {simulated ? <SimulatedNote>Mock mode: every decision on this page is simulated in this browser tab. Nothing reaches a journal, backend, GitHub or SonarQube.</SimulatedNote> : null}
    </div>
  );
}
