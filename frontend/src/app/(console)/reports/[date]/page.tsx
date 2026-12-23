import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { shortId } from "@/lib/domain/derive";
import { dayLong, dayShort, hm, hms, word } from "@/lib/domain/format";
import { FIX_LABEL, fixStatement } from "@/lib/domain/ladder";
import { BATCH_LABEL, PR_LABEL, presentRun } from "@/lib/domain/status";
import { languageOf, LANGUAGE_LABEL, trustLevel } from "@/lib/domain/trust";
import type { MorningReport, ReportItem } from "@/lib/domain/types";
import { StatusChip } from "@/components/status/StatusChip";
import { FixLadder } from "@/components/status/FixLadder";
import { TrustChip } from "@/components/status/TrustChip";
import { Unavailable } from "@/components/ui/Unavailable";
import { PathText } from "@/components/ui/PathText";
import { PrintButton } from "./PrintButton";
import { RegenerateReportButton } from "@/components/run/HostActions";

// The segment folder is still named [date] (the original route could not be removed from this session).
// Its value is a batch id: Morning Reports are batch-level. Renaming the folder to [batchId] is a safe cleanup.
type Props = { params: Promise<{ date: string }>; searchParams: Promise<{ version?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { date: batchId } = await params;
  return { title: `Morning Report ${batchId}` };
}

export default async function ReportPage(props: Props) {
  return withBackend(() => ReportPageView(props));
}

async function ReportPageView({ params, searchParams }: Props) {
  const { date: batchId } = await params;
  const { version } = await searchParams;
  const api = await getApi();
  const [latest, list, ctx, batch] = await Promise.all([api.getBatchReport(batchId), api.listReports(), api.getContext(), api.getBatch(batchId)]);
  if (!latest) notFound();
  // A specific earlier version (GET /api/reports/:id); versions are never rewritten by the backend.
  const report = version && version !== latest.id ? await api.getReport(version) : latest;
  if (!report || report.batchId !== batchId) notFound();
  const versions = batch?.reports.length ? [...batch.reports].reverse() : [{ id: latest.id, generatedAt: latest.generatedAt }];
  // One entry per batch (newest version first in the listing) for batch-to-batch navigation.
  const withBatch = list.filter((r, i) => r.batchId && list.findIndex((x) => x.batchId === r.batchId) === i);
  const idx = withBatch.findIndex((r) => r.batchId === batchId);
  const older = withBatch[idx + 1];
  const newer = idx > 0 ? withBatch[idx - 1] : undefined;

  return (
    <>
      <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Report navigation" className="flex flex-wrap items-center gap-3 font-mono text-xs text-ink-3">
          <span>Reports /</span>
          <span className="text-ink">{batchId}</span>
          {older?.batchId ? <Link href={`/reports/${older.batchId}`} className="text-ink-2 hover:text-ink">← {dayShort(older.generatedAt)}</Link> : null}
          {newer?.batchId ? <Link href={`/reports/${newer.batchId}`} className="text-ink-2 hover:text-ink">{dayShort(newer.generatedAt)} →</Link> : null}
        </nav>
        <PrintButton />
      </div>
      <div className="no-print mb-5 flex flex-wrap items-start justify-between gap-4 rounded-md border border-line bg-surface px-4 py-3">
        <div className="min-w-0">
          <div className="label mb-1.5">Versions · {versions.length}</div>
          <ul className="flex flex-col gap-1 font-mono text-xs">
            {versions.map((v, n) => (
              <li key={v.id}>
                {v.id === report.id ? <span className="text-ink">{v.id}</span> : <Link href={v.id === latest.id ? `/reports/${batchId}` : `/reports/${batchId}?version=${encodeURIComponent(v.id)}`} className="text-ink-2 hover:text-ink">{v.id}</Link>}
                <span className="text-ink-3"> · {dayShort(v.generatedAt)} {hms(v.generatedAt)}{n === 0 ? " · latest" : ""}{v.id === report.id ? " · viewing" : ""}</span>
              </li>
            ))}
          </ul>
        </div>
        <RegenerateReportButton batchId={batchId} simulated={ctx.dataSource === "mock"} />
      </div>
      {report.id !== latest.id ? (
        <p className="no-print mb-5 rounded-md border border-[#4d3f1e] bg-[#16130c] px-3.5 py-2.5 text-[13px]" role="note">
          You are viewing an earlier version, kept unchanged. It reflects the records as they were at {hm(report.generatedAt)}. <Link href={`/reports/${batchId}`} className="text-accent-ink hover:text-accent-soft">Open the latest version</Link>
        </p>
      ) : null}
      <Paper report={report} simulated={ctx.dataSource === "mock"} />
    </>
  );
}

const human = (i: ReportItem) => i.requiredActions.filter((a) => a.required);

function Paper({ report, simulated }: { report: MorningReport; simulated: boolean }) {
  const s = report.summary;
  const needs = report.items.filter((i) => human(i).length);
  const headline = `${word(s.sonarConfirmed)} of ${word(s.selected).toLowerCase()} fix${s.selected === 1 ? "" : "es"} SonarQube-verified overnight. ${needs.length ? `${word(needs.length)} run${needs.length === 1 ? " needs" : "s need"} a human.` : "Nothing needs a human."}`;
  const parts = [
    s.needsReview ? `${word(s.needsReview).toLowerCase()} await${s.needsReview === 1 ? "s" : ""} review` : null,
    s.failed ? `${word(s.failed).toLowerCase()} failed` : null,
    s.blocked ? `${word(s.blocked).toLowerCase()} ${s.blocked === 1 ? "is" : "are"} blocked` : null,
    ...Object.entries(s.other.reduce<Record<string, number>>((m, o) => { const st = o.slice(o.lastIndexOf(":") + 1).replace("_", " "); m[st] = (m[st] ?? 0) + 1; return m; }, {}))
      .map(([st, n]) => `${word(n).toLowerCase()} ${n === 1 ? "is" : "are"} ${st}`),
  ].filter(Boolean) as string[];

  return (
    <article className="mx-auto max-w-[880px] rounded bg-paper px-6 py-10 text-paper-ink sm:px-[72px] sm:py-14 [&_a]:text-paper-link [&_a:hover]:text-[#1f2e99]">
      <header className="border-b-[3px] border-double border-paper-ink pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-mono text-[11px] font-medium tracking-[0.1em] uppercase">NightOps · Morning Report</span>
          <span className="font-mono text-[11px] tracking-[0.1em] text-paper-ink-3 uppercase">{report.batchId}</span>
        </div>
        <div className="mt-2.5 font-serif text-[15px] text-paper-ink-3">
          {dayLong(report.generatedAt)} · generated {hm(report.generatedAt)}{report.previousReportId ? ` · supersedes ${report.previousReportId}` : ""} · batch {BATCH_LABEL[s.batchStatus].toLowerCase()} at generation · origin {report.origin}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {simulated ? <span className="no-print inline-flex rounded border border-dashed border-[#6b74c9] px-2 py-0.5 font-mono text-[11px] text-[#3346c7]">SIMULATED DATA · mock records</span> : null}
          {report.origin !== "live" ? <span className="inline-flex rounded border border-paper-ink-3/40 px-2 py-0.5 font-mono text-[11px] text-paper-ink-3">{report.origin === "fixture" ? "FIXTURE · nothing executed for real" : "MIXED ORIGIN"}</span> : null}
        </div>
      </header>

      <h1 className="mt-7 mb-4 font-serif text-[30px] leading-[1.15] font-semibold tracking-[-0.02em] sm:text-[38px]">{headline}</h1>
      <p className="mb-7 max-w-[680px] font-serif text-[17px] leading-relaxed text-[#2b2e34] sm:text-lg">
        Batch {report.batchId} processed {s.processed} of {s.selected} selected SonarQube issues, one after another
        {s.firstEvidenceAt && s.lastEvidenceAt ? `, with evidence recorded between ${hm(s.firstEvidenceAt)} and ${hm(s.lastEvidenceAt)}` : ""}.{" "}
        {s.sonarConfirmed ? `${word(s.sonarConfirmed)} fix${s.sonarConfirmed === 1 ? " was" : "es were"} tested in the hardened container and confirmed by a SonarQube re-analysis of the tested tree. ` : "No fix was confirmed by SonarQube. "}
        {parts.length ? `${parts.join(", ").replace(/^./, (c) => c.toUpperCase())}.` : ""}
        {s.prProposals ? ` ${word(s.prProposals)} pull-request proposal${s.prProposals === 1 ? " was prepared as a dry-run" : "s were prepared as dry-runs"}; nothing was sent to GitHub.` : ""}
      </p>

      <section aria-label="Key figures" className="grid grid-cols-3 border-y border-paper-ink sm:grid-cols-6">
        <Fig label="Selected" value={s.selected} />
        <Fig label="Processed" value={s.processed} />
        <Fig label="Sonar-verified" value={s.sonarConfirmed} tone={s.sonarConfirmed ? "text-paper-ok" : undefined} />
        <Fig label="Needs review" value={s.needsReview} tone={s.needsReview ? "text-paper-review" : undefined} />
        <Fig label="Failed" value={s.failed} tone={s.failed ? "text-paper-fail" : undefined} />
        <Fig label="PR proposals" value={s.prProposals} sub="dry-run" />
      </section>

      <Section title="Needs you" badge={needs.length ? <StatusChip tone="paper" status="needs_review" label={`${needs.length} OPEN`} /> : undefined}>
        {needs.length ? (
          <ol className="border-t border-paper-ink">
            {needs.map((i, n) => (
              <li key={i.runId} className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3.5 gap-y-1 border-b border-paper-line py-4 last:border-b-0">
                <span className="font-serif text-xl font-semibold text-[#8a6a1e]">{n + 1}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">Run {shortId(i.runId)} · <span className="font-mono text-xs font-normal">{i.rule}</span></span>
                    <StatusChip tone="paper" status={presentRun(i).as} label={presentRun(i).label} />
                  </div>
                  {human(i).map((a, k) => (
                    <div key={k} className="mt-1.5 leading-relaxed text-paper-ink-2">
                      {a.kind === "review" ? <>Review: {a.options.join(", ").replace("request_changes", "request changes")}. {a.reason}</> : null}
                      {a.kind === "held" ? <>On hold: nothing continues until {a.options.join(", ")}.</> : null}
                      {a.kind === "changes_requested" ? <>Changes requested: retry (creates a follow-up run), reject or cancel. {a.reason}</> : null}
                      {a.kind === "reconcile" ? <>Reconcile the interrupted step from systems of record, then record a fresh retry or resume: <code className="font-mono text-xs break-all">{a.command}</code></> : null}
                      {a.kind === "sonar_scan" ? <>Run the operator SonarQube scan of the tested tree: <code className="font-mono text-xs break-all">{a.command}</code></> : null}
                      {a.kind === "decide" ? <>Decide: {a.options.join(", ")}. {a.reason}</> : null}
                    </div>
                  ))}
                  <Link href={`/runs/${i.runId}`} className="mt-1 inline-block text-xs no-print">Open the run</Link>
                </div>
              </li>
            ))}
          </ol>
        ) : <p className="text-paper-ink-2">Nothing in this batch waited on a human when the report was generated.</p>}
      </Section>

      <Section title="Runs" aside="Ladder: AI-generated · container · tests · SonarQube · human">
        <div className="flex flex-col">
          {report.items.map((i) => <RunSection key={i.runId} item={i} />)}
        </div>
      </Section>

      <footer className="mt-10 flex flex-wrap justify-between gap-3 border-t-[3px] border-double border-paper-ink pt-4 text-xs text-paper-ink-3">
        <span>Report {report.id}, built from persisted execution records. Every statement cites the evidence it rests on.</span>
        <span>Model statements are listed as claims only. Retries counted: {s.retries}.</span>
      </footer>
    </article>
  );
}

function RunSection({ item: i }: { item: ReportItem }) {
  const pres = presentRun(i);
  const lang = languageOf(i.rule);
  return (
    <section className="border-t border-paper-ink py-6 first:border-t-paper-ink" aria-label={`Run ${i.runId}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono text-xs text-paper-ink-3">{i.severity} · {LANGUAGE_LABEL[lang]} · run <Link href={`/runs/${i.runId}`}>{shortId(i.runId)}</Link></div>
          <h3 className="mt-1 font-serif text-xl font-semibold">{i.message}</h3>
          <div className="mt-0.5 font-mono text-xs text-paper-ink-2"><span className="text-paper-link">{i.rule}</span> · <PathText path={i.location} /></div>
        </div>
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <StatusChip tone="paper" status={pres.as} label={pres.label} />
          <FixLadder tone="paper" ladder={i.ladder} fixStatus={i.fixStatus} />
          <span className="font-mono text-[11px] text-paper-ink-3">fix {FIX_LABEL[i.fixStatus].toLowerCase()}</span>
        </div>
      </div>
      <p className="mt-2 text-paper-ink-2">{i.reason ?? fixStatement(i.fixStatus)}</p>

      <dl className="mt-4 grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-[150px_minmax(0,1fr)]">
        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Change</dt>
        <dd>{i.fix ? <>Observed change to <span className="font-mono text-xs">{i.fix.changedFiles.join(", ")}</span><Ev id={i.fix.evidenceId} label="observed (orchestrator)" /></> : <Unavailable tone="paper" inline reason="no change observed" />}</dd>

        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Model claims</dt>
        <dd>{i.aiClaims.length ? i.aiClaims.map((c) => (
          <div key={c.evidenceId} className="mb-1 italic text-paper-ink-2">“{c.text || c.summary}”<Ev id={c.evidenceId} label={c.trust} /></div>
        )) : <span className="text-paper-ink-3">none recorded</span>}</dd>

        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Tests</dt>
        <dd>{i.tests.length ? i.tests.map((t) => (
          <div key={t.evidenceId}><span className={t.passedAll ? "text-paper-ok" : "text-paper-fail"}>{t.passed}/{t.total} passed</span> in a hardened container<Ev id={t.evidenceId} label={t.trust} /></div>
        )) : <Unavailable tone="paper" inline reason="no test result" />}</dd>

        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">SonarQube</dt>
        <dd>
          {i.sonar.status === "confirmed" ? <><span className="text-paper-ok">Issue resolved, 0 new issues</span> · analysis <span className="font-mono text-xs">{i.sonar.analysisId ?? "id not recorded"}</span><Ev id={i.sonar.evidenceId} label="observed (SonarQube analysis)" /></> : null}
          {i.sonar.status === "not_confirmed" ? <><span className="text-paper-fail">Not confirmed: {i.sonar.newIssues} new issue{i.sonar.newIssues === 1 ? "" : "s"}</span> · analysis <span className="font-mono text-xs">{i.sonar.analysisId ?? "id not recorded"}</span><Ev id={i.sonar.evidenceId} label="observed (SonarQube analysis)" /></> : null}
          {i.sonar.status === "awaiting_operator_scan" ? <>Waiting for an operator scan of version <span className="font-mono text-xs">{i.sonar.projectVersion}</span><Ev id={i.sonar.evidenceId} label="observed (orchestrator)" /></> : null}
          {i.sonar.status === "not_reached" ? <span className="text-paper-ink-3">not reached</span> : null}
        </dd>

        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Pull request</dt>
        <dd>{i.pullRequest ? (
          <><span className="inline-flex rounded border border-dashed border-[#6b74c9] px-1.5 font-mono text-[11px] text-[#3346c7]">{i.pullRequest.dryRun ? "DRY-RUN" : "GITHUB"}</span> {PR_LABEL[i.pullRequest.status].toLowerCase()} · {i.pullRequest.title}
            <span className="block font-mono text-[11px] text-paper-ink-3">{i.pullRequest.branch}{i.pullRequest.dryRun ? " · nothing was sent to GitHub" : ""}</span></>
        ) : <span className="text-paper-ink-3">no proposal</span>}</dd>

        {i.decisions.length ? (<>
          <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Decisions</dt>
          <dd>{i.decisions.map((d) => <div key={d.id}>{d.decision} by {d.actor} at {hm(d.at)}: “{d.reason}” <span className="font-mono text-[11px] text-paper-ink-3">{d.id}{d.consumedAt ? ` · ${d.consumedBy?.startsWith("voided") ? "voided" : "used"} ${hm(d.consumedAt)}` : ""}</span></div>)}</dd>
        </>) : null}

        {i.review && (i.review.held || i.review.changesRequested || i.review.followUp) ? (<>
          <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Review state</dt>
          <dd>
            {i.review.held ? <div>On hold: nothing continues until a resume or retry decision.</div> : null}
            {i.review.changesRequested && !i.review.followUp ? <div>Changes requested: waiting for an explicit retry or reject.</div> : null}
            {i.review.followUp ? <div>Superseded by follow-up run <Link href={`/runs/${i.review.followUp.id}`} className="font-mono text-xs">{shortId(i.review.followUp.id)}</Link> ({i.review.followUp.status}, fix {FIX_LABEL[i.review.followUp.fixStatus].toLowerCase()}).</div> : null}
          </dd>
        </>) : null}

        {i.recovery.length ? (<>
          <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Recovery</dt>
          <dd>{i.recovery.map((r) => <div key={r.evidenceId}>{r.summary}<Ev id={r.evidenceId} label="derived (systems of record)" /></div>)}</dd>
        </>) : null}

        <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Attempts</dt>
        <dd className="font-mono text-xs">{i.attempts.length ? i.attempts.map((a) => `${a.executor === "tirion" ? "Tirion" : "container"} #${a.attemptNo} ${a.status}${a.startedAt ? ` ${hms(a.startedAt)}` : ""}`).join(" · ") : "none"}</dd>

        {i.risks.length ? (<>
          <dt className="font-mono text-[11px] tracking-[0.08em] text-paper-ink-3 uppercase">Risks</dt>
          <dd><ul className="list-disc pl-4 text-paper-ink-2">{i.risks.map((r) => <li key={r}>{r}</li>)}</ul></dd>
        </>) : null}
      </dl>
    </section>
  );
}

function Ev({ id, label }: { id: string; label: string }) {
  return (
    <span className="ml-2 inline-flex flex-wrap items-center gap-1.5 align-middle not-italic">
      <span className="font-mono text-[11px] text-paper-ink-3">{id}</span>
      <TrustChip tone="paper" level={trustLevel(label)} label={label} />
    </span>
  );
}

function Section({ title, badge, aside, children }: { title: string; badge?: React.ReactNode; aside?: string; children: React.ReactNode }) {
  return (
    <section className="mt-10" aria-label={title}>
      <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-3"><h2 className="font-serif text-2xl font-semibold tracking-[-0.01em]">{title}</h2>{badge}</div>
        {aside ? <span className="font-mono text-xs text-paper-ink-3">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Fig({ label, value, tone, sub }: { label: string; value: number; tone?: string; sub?: string }) {
  return (
    <div className="border-paper-line py-3.5 max-sm:border-t sm:[&:not(:first-child)]:border-l sm:[&:not(:first-child)]:pl-3.5">
      <div className="font-mono text-[11px] tracking-[0.1em] text-paper-ink-3 uppercase">{label}</div>
      <div className={`mt-1 font-serif text-[34px] font-semibold ${tone ?? ""}`}>{value}</div>
      {sub ? <div className="font-mono text-[11px] text-paper-ink-3">{sub}</div> : null}
    </div>
  );
}
