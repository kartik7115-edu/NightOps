import Link from "next/link";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { batchProgress, shortId, waitingForScan } from "@/lib/domain/derive";
import { dayShort, duration, hm } from "@/lib/domain/format";
import { BATCH_LABEL, BATCH_STATUS_AS, presentRun } from "@/lib/domain/status";
import { LANGUAGE_SHORT } from "@/lib/domain/trust";
import type { Batch, MorningReport, ReviewItem, RunDetail, Severity, SonarIssue } from "@/lib/domain/types";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel, PanelHeader } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { FixLadder } from "@/components/status/FixLadder";
import { StageStrip } from "@/components/run/StageList";
import { OperatorActions } from "@/components/run/OperatorActions";
import { BatchEvents } from "@/components/data/BatchEvents";
import { Guardrails } from "@/components/data/Guardrails";
import { Provenance } from "@/components/data/Provenance";
import { Unavailable } from "@/components/ui/Unavailable";
import { PathText } from "@/components/ui/PathText";
import { cx } from "@/components/ui/cx";

export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage() {
  return withBackend(() => OverviewPageView());
}

async function OverviewPageView() {
  const api = await getApi();
  const [ctx, batches, review, reports, issues] = await Promise.all([api.getContext(), api.listBatches(), api.listReviewItems(), api.listReports(), api.listIssues()]);
  const latestSummary = batches[0] ?? null;
  const batch = latestSummary ? await api.getBatch(latestSummary.id) : null;
  const runs = batch ? (await Promise.all(batch.runIds.map((id) => api.getRun(id)))).filter((d): d is RunDetail => d !== null) : [];
  const latestReportListing = reports.find((r) => r.batchId);
  const report = latestReportListing?.batchId ? await api.getBatchReport(latestReportListing.batchId) : null;
  const repo = ctx.repositories[0] ? await api.getRepository(ctx.repositories[0].id) : null;
  const allEvidence = runs.flatMap((d) => d.evidence);

  return (
    <>
      <PageHeader title="Overview" />
      <div className="flex flex-col gap-5">
        <AttentionBar items={review} batch={batch} />
        {batch ? <BatchPanel batch={batch} runs={runs} asOf={ctx.asOf} /> : <NoBatch />}
        {report ? <ReportFigures report={report} /> : (
          <Panel className="p-5"><PanelHeader title="Latest Morning Report" /><div className="mt-3"><Unavailable reason="no Morning Report has been generated for a batch yet" /></div></Panel>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <Panel className="p-5">
            <PanelHeader title="Open SonarQube issues" meta={repo ? repo.name : undefined} />
            <IssueBreakdown issues={issues} bySeverity={repo?.issuesBySeverity} />
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Unavailable reason="debt trend: the backend keeps no history of analyses" />
              <Unavailable reason="quality gate, coverage and debt time are not reported by the backend" />
            </div>
            <Provenance>{repo ? `GET /api/repositories/${repo.id}` : "repository not available"} · issues as last synced from SonarQube</Provenance>
          </Panel>
          <Panel className="p-5">
            <PanelHeader title="Guardrails" meta="latest container evidence" />
            <div className="mt-2"><Guardrails evidence={allEvidence} /></div>
          </Panel>
        </div>

        {batch ? (
          <Panel className="pt-4">
            <PanelHeader className="px-4 pb-3" title="Batch events" meta={`${batch.id}, recorded by the batch runner`} action={<Link href={`/runs#${batch.id}`} className="text-xs text-accent-ink hover:text-accent-soft">All runs →</Link>} />
            <div className="border-t border-line"><BatchEvents events={batch.events} limit={8} /></div>
          </Panel>
        ) : null}
      </div>
    </>
  );
}

function reviewTitle(i: ReviewItem): string {
  return i.type === "pull_request" ? `Dry-run PR proposal for run ${shortId(i.runId)}` : `${i.status === "indeterminate" ? "Decide on" : "Review"} run ${shortId(i.runId)} (${i.status.replace("_", " ")})`;
}

function AttentionBar({ items, batch }: { items: ReviewItem[]; batch: Batch | null }) {
  const ops = batch?.runs.flatMap((r) => r.operatorActions.filter((a) => a.required && a.kind !== "review")) ?? [];
  const count = items.length;
  if (count === 0 && ops.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-line px-4 py-3 text-ink-2">
        <StatusChip status="succeeded" label="NOTHING NEEDS YOU" />
        The review queue is empty and no operator action is pending.
      </div>
    );
  }
  return (
    <section aria-label="Needs attention" className="flex flex-wrap items-center gap-4 rounded-lg border border-[#4d3f1e] bg-[#16130c] px-4 py-3.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="inline-flex h-5 items-center rounded bg-review px-[7px] font-mono text-[11px] font-medium tracking-[0.04em] text-canvas">{count} IN REVIEW QUEUE</span>
        {ops.length ? <span className="inline-flex h-5 items-center rounded border border-review px-[7px] font-mono text-[11px] font-medium tracking-[0.04em] text-review-ink">{ops.length} OPERATOR ACTION{ops.length > 1 ? "S" : ""}</span> : null}
        <span className="min-w-0 text-[#f0d9a8]">
          {items.slice(0, 2).map(reviewTitle).join(" · ")}
          {count > 2 ? <span className="text-[#c9a55a]"> · and {count - 2} more</span> : null}
          {ops.length && !count ? "An operator action is required to continue the batch." : null}
        </span>
      </div>
      <Link href="/review" className="inline-flex h-8 items-center rounded-md border border-[#5c4b22] bg-[#1e1a10] px-3.5 font-medium text-[#f0d9a8] hover:border-review">Open review queue →</Link>
    </section>
  );
}

function BatchPanel({ batch, runs, asOf }: { batch: Batch; runs: RunDetail[]; asOf: string }) {
  const p = batchProgress(batch);
  const ops = batch.runs.flatMap((r) => r.operatorActions.filter((a) => a.required && a.kind !== "review"));
  const label = batch.status === "running" || batch.status === "paused" ? "Tonight · current batch" : "Latest batch";
  return (
    <Panel aria-label="Current batch" className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="label mb-1.5">{label}</div>
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/runs#${batch.id}`} className="font-mono text-xl font-medium text-ink hover:text-accent-soft">{batch.id}</Link>
            <StatusChip status={BATCH_STATUS_AS[batch.status]} label={BATCH_LABEL[batch.status]} />
            <span className="text-ink-2">
              {batch.startedAt ? <>Started {hm(batch.startedAt)} · {batch.endedAt ? `ended ${hm(batch.endedAt)}` : `${duration(batch.startedAt, asOf)} so far`}</> : "Not started"}
            </span>
          </div>
          {batch.statusReason ? <p className="mt-2 max-w-2xl text-xs text-block-ink">{batch.statusReason}</p> : null}
        </div>
        <dl className="flex flex-wrap gap-7">
          <div><dt className="label">Runs settled</dt><dd className="mt-1 text-lg tnum">{p.settled}<span className="text-ink-3"> / {p.total}</span></dd></div>
          <div><dt className="label">Processed one at a time</dt><dd className="mt-1 text-xs text-ink-2">current: {batch.current ? <span className="font-mono">{shortId(batch.current)}</span> : "none"}</dd></div>
        </dl>
      </div>

      <ol className="mt-5 flex flex-col">
        {batch.runs.map((br, i) => {
          const d = runs.find((x) => x.run.id === br.runId);
          const issue = d?.issue;
          const pres = presentRun(br, { waitingForScan: waitingForScan(br) });
          const current = batch.current === br.runId;
          return (
            <li key={br.runId} className={cx("grid gap-x-4 gap-y-2 border-t border-line-soft px-1 py-3 md:grid-cols-[28px_minmax(0,1fr)_auto_auto_auto] md:items-center", current && "bg-[#0f171a] shadow-[inset_2px_0_0_var(--color-run)]")}>
              <span className="font-mono text-xs text-ink-3">{String(i + 1).padStart(2, "0")}</span>
              <Link href={`/runs/${br.runId}`} className="min-w-0">
                <span className="font-mono text-accent-ink">{issue?.rule ?? br.issueKey}</span>
                {issue ? <span className="ml-1.5 font-mono text-[11px] text-ink-3">{LANGUAGE_SHORT[issue.language]}</span> : null}
                <span className="block truncate font-mono text-xs text-ink-2">{issue ? <PathText path={`${issue.filePath}:${issue.line ?? "?"}`} /> : "issue not available"}</span>
              </Link>
              {d ? <StageStrip stages={d.stages} /> : <Unavailable inline reason="run detail not available" />}
              {d ? <FixLadder ladder={d.verificationLadder} fixStatus={d.run.fixStatus} /> : <span />}
              <StatusChip status={pres.as} label={pres.label} />
            </li>
          );
        })}
      </ol>
      {ops.length ? <div className="mt-4"><OperatorActions actions={ops} /></div> : null}
    </Panel>
  );
}

function NoBatch() {
  return (
    <Panel className="p-5">
      <div className="label mb-1.5">Tonight</div>
      <p className="text-ink-2">No batch has been created. A batch orders 2–3 runs and is created by an operator.</p>
    </Panel>
  );
}

function ReportFigures({ report }: { report: MorningReport }) {
  const s = report.summary;
  const cell = "px-[18px] py-4";
  const fig = (label: string, value: number, tone?: string, sub?: string) => (
    <div className={cell}>
      <div className="label">{label}</div>
      <div className={cx("mt-2 text-[28px] font-medium tracking-[-0.02em] tnum", tone)}>{value}</div>
      {sub ? <div className="mt-1 text-xs text-ink-2">{sub}</div> : null}
    </div>
  );
  return (
    <section aria-label="Latest Morning Report">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Latest Morning Report <span className="ml-1 font-mono text-xs font-normal text-ink-3">{report.batchId} · generated {dayShort(report.generatedAt)} {hm(report.generatedAt)}</span>
        </h2>
        <Link href={`/reports/${report.batchId}`} className="text-xs text-accent-ink hover:text-accent-soft">Read the Morning Report →</Link>
      </div>
      <Panel as="div" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 [&>*]:border-line max-lg:[&>*]:border-b lg:[&>*+*]:border-l">
        {fig("Processed", s.processed, undefined, `of ${s.selected} selected`)}
        {fig("SonarQube-verified", s.sonarConfirmed, s.sonarConfirmed ? "text-ok-ink" : undefined, "issue resolved, 0 new")}
        {fig("Needs review", s.needsReview, s.needsReview ? "text-review-ink" : undefined, "awaiting a human")}
        {fig("Failed", s.failed, s.failed ? "text-fail-ink" : undefined, s.blocked ? `${s.blocked} blocked` : "tests or verification")}
        {fig("PR proposals", s.prProposals, undefined, "dry-run · not on GitHub")}
        {fig("Retries", s.retries, undefined, "human-approved retries")}
      </Panel>
      <Provenance>Morning Report {report.id} · built from persisted records · batch status at generation: {s.batchStatus}</Provenance>
    </section>
  );
}

function IssueBreakdown({ issues, bySeverity }: { issues: SonarIssue[]; bySeverity?: Partial<Record<Severity, number>> }) {
  if (!bySeverity) return <div className="mt-3"><Unavailable reason="the backend did not return issue counts for this repository" /></div>;
  const sev: Severity[] = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"];
  const max = Math.max(1, ...sev.map((s) => bySeverity[s] ?? 0));
  const byType = issues.reduce<Record<string, number>>((m, i) => ((m[i.type] = (m[i.type] ?? 0) + 1), m), {});
  const byLang = issues.reduce<Record<string, number>>((m, i) => ((m[i.language] = (m[i.language] ?? 0) + 1), m), {});
  return (
    <div className="mt-3 grid gap-6 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <dl className="flex flex-col gap-2">
        {sev.map((s) => (
          <div key={s} className="grid grid-cols-[76px_minmax(0,1fr)_32px] items-center gap-3">
            <dt className={cx("font-mono text-[11px]", s === "BLOCKER" || s === "CRITICAL" ? "text-[#ff9a9d]" : "text-ink-2")}>{s}</dt>
            <dd className="h-2 rounded-sm bg-line"><div className={cx("h-2 rounded-sm", s === "BLOCKER" || s === "CRITICAL" ? "bg-fail" : s === "MAJOR" ? "bg-[#8b94a1]" : "bg-[#3a414c]")} style={{ width: `${((bySeverity[s] ?? 0) / max) * 100}%` }} /></dd>
            <dd className="text-right font-mono text-xs tnum">{bySeverity[s] ?? 0}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-3 text-xs">
        <div>
          <div className="label mb-1.5">By type</div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-ink-2">{Object.entries(byType).map(([k, v]) => <li key={k}>{k.replace("_", " ").toLowerCase()} <span className="text-ink">{v}</span></li>)}</ul>
        </div>
        <div>
          <div className="label mb-1.5">By language</div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-ink-2">{Object.entries(byLang).map(([k, v]) => <li key={k}>{k} <span className="text-ink">{v}</span></li>)}</ul>
        </div>
      </div>
    </div>
  );
}
