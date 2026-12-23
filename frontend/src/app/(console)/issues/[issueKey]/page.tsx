import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { shortId } from "@/lib/domain/derive";
import { dayShort, hm } from "@/lib/domain/format";
import { FIX_LABEL, fixStatement } from "@/lib/domain/ladder";
import { presentRun } from "@/lib/domain/status";
import { LANGUAGE_LABEL } from "@/lib/domain/trust";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel, PanelHeader } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { FixLadder } from "@/components/status/FixLadder";
import { Unavailable } from "@/components/ui/Unavailable";
import { PathText } from "@/components/ui/PathText";

type Props = { params: Promise<{ issueKey: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { issueKey } = await params;
  return { title: `Issue ${decodeURIComponent(issueKey)}` };
}

export default async function IssueDetailPage(props: Props) {
  return withBackend(() => IssueDetailPageView(props));
}

async function IssueDetailPageView({ params }: Props) {
  const { issueKey } = await params;
  const api = await getApi();
  const detail = await api.getIssue(decodeURIComponent(issueKey));
  if (!detail) notFound();
  const { issue, runs } = detail;
  const latestRef = runs.at(-1);
  const latest = latestRef ? await api.getRun(latestRef.id) : null;

  return (
    <>
      <PageHeader
        crumbs={[{ href: "/issues", label: "Issues" }]}
        title={issue.rule}
        titleMono
        status={latest ? <StatusChip status={presentRun(latest.run).as} label={presentRun(latest.run).label} size="md" /> : <StatusChip status="queued" label="NO RUN" size="md" />}
        meta={issue.message}
      />
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <Panel className="p-5">
            <PanelHeader title="SonarQube issue" meta={issue.key} />
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-[13px]">
              <dt className="text-ink-2">Rule</dt><dd className="font-mono text-accent-ink">{issue.rule}</dd>
              <dt className="text-ink-2">Severity · type</dt><dd className="font-mono text-xs">{issue.severity} · {issue.type}</dd>
              <dt className="text-ink-2">SonarQube status</dt><dd className="font-mono text-xs">{issue.status}</dd>
              <dt className="text-ink-2">File</dt><dd className="font-mono text-xs"><PathText path={`${issue.filePath}:${issue.line ?? "?"}`} /></dd>
              <dt className="text-ink-2">Component</dt><dd className="font-mono text-xs break-all">{issue.component}</dd>
              <dt className="text-ink-2">Language</dt><dd>{LANGUAGE_LABEL[issue.language]}</dd>
              <dt className="text-ink-2">Effort</dt><dd className="font-mono text-xs">{issue.effortMinutes !== null ? `${issue.effortMinutes} min` : <Unavailable inline reason="SonarQube reported no effort" />}</dd>
              <dt className="text-ink-2">Tags</dt><dd className="font-mono text-xs">{issue.tags.length ? issue.tags.join(", ") : "none"}</dd>
              <dt className="text-ink-2">Fetched</dt><dd className="font-mono text-xs">{dayShort(issue.fetchedAt)} {hm(issue.fetchedAt)} · {issue.origin}</dd>
            </dl>
            <p className="mt-3 text-xs text-ink-3">Retrieving an issue never counts as verification. Verification needs a re-analysis of the tested tree.</p>
          </Panel>

          {latest ? (
            <Panel className="p-5">
              <PanelHeader title="Latest run" meta={latest.run.id} action={<Link href={`/runs/${latest.run.id}`} className="text-xs text-accent-ink hover:text-accent-soft">Open run →</Link>} />
              <div className="mt-3 grid gap-5 sm:grid-cols-2">
                <div>
                  <div className="label mb-1">Investigation</div>
                  {latest.investigations.at(-1) ? (
                    <p className="text-[13px] text-[#c9ced4]">{latest.investigations.at(-1)!.summary}
                      <span className="block font-mono text-[11px] text-ink-3">{latest.investigations.at(-1)!.method === "model" ? "AI claim" : "deterministic (SonarQube + source)"} · {latest.investigations.at(-1)!.evidenceId}</span></p>
                  ) : <Unavailable reason="no investigation recorded" />}
                </div>
                <div>
                  <div className="label mb-1">Plan</div>
                  {latest.plans.at(-1) ? (
                    <ol className="list-decimal pl-4 text-[13px] text-[#c9ced4]">{latest.plans.at(-1)!.steps.map((s) => <li key={s.order}>{s.description}</li>)}</ol>
                  ) : <Unavailable reason="no plan recorded" />}
                </div>
              </div>
              <p className="mt-4 border-t border-line-soft pt-3 text-[13px]"><span className="label mr-2">Fix</span>{fixStatement(latest.run.fixStatus)}</p>
            </Panel>
          ) : (
            <Panel className="p-5"><p className="text-ink-2">No run has processed this issue. Nothing has been planned, generated or tested for it.</p></Panel>
          )}
        </div>

        <aside className="flex flex-col gap-5 lg:w-[300px] lg:shrink-0">
          {latest ? (
            <Panel className="p-5">
              <PanelHeader title="Verification ladder" />
              <div className="mt-3"><FixLadder ladder={latest.verificationLadder} fixStatus={latest.run.fixStatus} variant="full" /></div>
            </Panel>
          ) : null}
          <Panel className="p-5">
            <PanelHeader title="Runs for this issue" />
            {runs.length ? (
              <ul className="mt-3 flex flex-col gap-2">
                {runs.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <Link href={`/runs/${r.id}`} className="font-mono text-xs text-ink hover:text-accent-soft">{shortId(r.id)}</Link>
                    <span className="flex items-center gap-2"><span className="font-mono text-[11px] text-ink-3">{FIX_LABEL[r.fixStatus].toLowerCase()}</span><StatusChip status={r.status} /></span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-ink-3">None.</p>}
          </Panel>
        </aside>
      </div>
    </>
  );
}
