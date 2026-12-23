import Link from "next/link";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { batchProgress, shortId, waitingForScan } from "@/lib/domain/derive";
import { dayShort, duration, hm } from "@/lib/domain/format";
import { FIX_LABEL } from "@/lib/domain/ladder";
import { BATCH_LABEL, BATCH_STATUS_AS, presentRun } from "@/lib/domain/status";
import { LANGUAGE_SHORT } from "@/lib/domain/trust";
import type { Batch, SonarIssue } from "@/lib/domain/types";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { PathText } from "@/components/ui/PathText";
import { cx } from "@/components/ui/cx";
import { BatchStartButton, RegenerateReportButton } from "@/components/run/HostActions";

export const metadata: Metadata = { title: "Runs" };

export default async function RunsPage() {
  return withBackend(() => RunsPageView());
}

async function RunsPageView() {
  const api = await getApi();
  const [summaries, runs, issues, ctx] = await Promise.all([api.listBatches(), api.listRuns(), api.listIssues(), api.getContext()]);
  const batches = (await Promise.all(summaries.map((b) => api.getBatch(b.id)))).filter((b): b is Batch => b !== null);
  const byKey = Object.fromEntries(issues.map((i) => [i.key, i]));
  const inBatch = new Set(batches.flatMap((b) => b.runIds));
  const loose = runs.filter((r) => !inBatch.has(r.id));

  return (
    <>
      <PageHeader title="Runs" meta="A batch is one overnight execution; each run in it processes one SonarQube issue, strictly one after another." />
      <div className="flex flex-col gap-6">
        {batches.map((b) => <BatchBlock key={b.id} batch={b} issues={byKey} asOf={ctx.asOf} simulated={ctx.dataSource === "mock"} />)}
        {!batches.length ? <Panel className="p-6 text-ink-2">No batches yet.</Panel> : null}
        {loose.length ? (
          <section aria-label="Runs outside a batch">
            <h2 className="mb-2 text-sm font-semibold">Runs outside a batch</h2>
            <Panel as="div">
              <ul>{loose.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5 last:border-b-0">
                  <Link href={`/runs/${r.id}`} className="font-mono text-ink hover:text-accent-soft">{r.id}</Link>
                  <StatusChip status={presentRun(r).as} label={presentRun(r).label} />
                </li>
              ))}</ul>
            </Panel>
          </section>
        ) : null}
      </div>
    </>
  );
}

function BatchBlock({ batch, issues, asOf, simulated }: { batch: Batch; issues: Record<string, SonarIssue>; asOf: string; simulated: boolean }) {
  const p = batchProgress(batch);
  const th = "label border-b border-line px-3 py-2.5 text-left font-medium";
  const td = "border-b border-line-soft px-3 py-2.5 align-top";
  return (
    <section id={batch.id} aria-label={`Batch ${batch.id}`} className="scroll-mt-4">
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="font-mono text-base font-medium">{batch.id}</h2>
        <StatusChip status={BATCH_STATUS_AS[batch.status]} label={BATCH_LABEL[batch.status]} />
        <span className="font-mono text-xs text-ink-2">
          {batch.startedAt ? `${dayShort(batch.startedAt)} · ${hm(batch.startedAt)}–${batch.endedAt ? hm(batch.endedAt) : "…"} · ${duration(batch.startedAt, batch.endedAt ?? asOf)}` : "not started"}
          {` · ${p.settled}/${p.total} settled · created by ${batch.createdBy}`}
        </span>
        {batch.reports.length ? <Link href={`/reports/${batch.id}`} className="ml-auto text-xs text-accent-ink hover:text-accent-soft">Morning Report →</Link> : null}
      </div>
      {batch.statusReason ? <p className="mb-2 text-xs text-block-ink">{batch.statusReason}</p> : null}
      {batch.status === "queued" || batch.status === "paused" || !batch.reports.length ? (
        <div className="mb-2.5 flex flex-wrap gap-4">
          {batch.status === "queued" || batch.status === "paused" ? <BatchStartButton batchId={batch.id} status={batch.status} simulated={simulated} /> : null}
          {!batch.reports.length && batch.status !== "queued" ? <RegenerateReportButton batchId={batch.id} simulated={simulated} /> : null}
        </div>
      ) : null}
      <Panel className="overflow-x-auto">
        <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              <th scope="col" className={cx(th, "pl-4")} style={{ width: "6%" }}>#</th>
              <th scope="col" className={th} style={{ width: "19%" }}>Run</th>
              <th scope="col" className={th} style={{ width: "33%" }}>Issue</th>
              <th scope="col" className={th} style={{ width: "16%" }}>Fix</th>
              <th scope="col" className={cx(th, "pr-4")} style={{ width: "26%" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {batch.runs.map((r, i) => {
              const issue = issues[r.issueKey];
              const pres = presentRun(r, { waitingForScan: waitingForScan(r) });
              return (
                <tr key={r.runId} className={cx("hover:bg-hover", batch.current === r.runId && "bg-[#0f171a]")}>
                  <td className={cx(td, "pl-4 font-mono text-ink-3")}>{String(i + 1).padStart(2, "0")}</td>
                  <td className={cx(td, "font-mono")}>
                    <Link href={`/runs/${r.runId}`} className="text-ink hover:text-accent-soft">{shortId(r.runId)}</Link>
                    {batch.current === r.runId ? <span className="ml-2 font-sans text-[11px] text-run-ink">current</span> : null}
                  </td>
                  <td className={cx(td, "min-w-0")}>
                    {issue ? (
                      <>
                        <span className="font-mono text-accent-ink">{issue.rule}</span> <span className="font-mono text-[11px] text-ink-3">{LANGUAGE_SHORT[issue.language]}</span>
                        <span className="block truncate font-mono text-xs text-ink-2"><PathText path={`${issue.filePath}:${issue.line ?? "?"}`} /></span>
                      </>
                    ) : <span className="font-mono text-xs text-ink-3">{r.issueKey}</span>}
                  </td>
                  <td className={cx(td, "font-mono text-xs", r.fixStatus === "rejected" ? "text-fail-ink" : r.fixStatus === "sonar_verified" || r.fixStatus === "human_approved" ? "text-ok-ink" : "text-ink-2")}>{FIX_LABEL[r.fixStatus]}</td>
                  <td className={cx(td, "pr-4")}>
                    <StatusChip status={pres.as} label={pres.label} />
                    {r.reason ? <div className="mt-1 text-[11px] leading-snug text-ink-3">{r.reason}</div> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
    </section>
  );
}
