import Link from "next/link";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { severityRank, shortId } from "@/lib/domain/derive";
import { FIX_LABEL } from "@/lib/domain/ladder";
import { presentRun } from "@/lib/domain/status";
import { LANGUAGE_LABEL } from "@/lib/domain/trust";
import type { IssueType, Language, Run, Severity } from "@/lib/domain/types";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { PathText } from "@/components/ui/PathText";
import { cx } from "@/components/ui/cx";

export const metadata: Metadata = { title: "Issues" };

type SP = Promise<{ severity?: string; type?: string; language?: string; state?: string; q?: string }>;
const SEVERITIES: Severity[] = ["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"];
const TYPES: IssueType[] = ["BUG", "VULNERABILITY", "CODE_SMELL", "SECURITY_HOTSPOT"];
const LANGS: Language[] = ["python", "typescript", "javascript", "unknown"];
const STATES = { none: "No run yet", active: "In a run", review: "Needs a human", verified: "SonarQube-verified or approved", failed: "Failed / rejected" } as const;
type State = keyof typeof STATES;

function stateOf(run: Run | undefined): State {
  if (!run) return "none";
  if (["queued", "running"].includes(run.status)) return "active";
  if (["needs_review", "indeterminate", "blocked"].includes(run.status)) return run.fixStatus === "sonar_verified" ? "verified" : "review";
  if (run.fixStatus === "human_approved") return "verified";
  return "failed";
}

export default async function IssuesPage(props: { searchParams: SP }) {
  return withBackend(() => IssuesPageView(props));
}

async function IssuesPageView({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const api = await getApi();
  const [issues, runs] = await Promise.all([api.listIssues(), api.listRuns()]);
  const latest = new Map<string, Run>();
  for (const r of [...runs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) if (!latest.has(r.issueKey)) latest.set(r.issueKey, r);
  const q = sp.q?.trim().toLowerCase();
  const rows = issues
    .filter((i) => !sp.severity || i.severity === sp.severity)
    .filter((i) => !sp.type || i.type === sp.type)
    .filter((i) => !sp.language || i.language === sp.language)
    .filter((i) => !sp.state || stateOf(latest.get(i.key)) === sp.state)
    .filter((i) => !q || [i.rule, i.filePath, i.message, i.key].some((v) => v.toLowerCase().includes(q)))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.filePath.localeCompare(b.filePath));
  const field = "h-8 rounded-md border border-line-strong bg-sunken px-2 text-[13px] text-ink";
  const th = "label border-b border-line px-3 py-2.5 text-left font-medium";
  const td = "border-b border-line-soft px-3 py-2.5 align-top";
  const filtered = [sp.severity, sp.type, sp.language, sp.state, sp.q].some(Boolean);

  return (
    <>
      <PageHeader title="Issues" meta="SonarQube findings as last synced by the backend, with the latest run for each." />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" role="search">
        <label className="flex flex-col gap-1"><span className="label">Search</span>
          <input name="q" defaultValue={sp.q} placeholder="rule, file or message" className={cx(field, "w-56 placeholder:text-ink-4")} />
        </label>
        <label className="flex flex-col gap-1"><span className="label">Severity</span>
          <select name="severity" defaultValue={sp.severity ?? ""} className={field}><option value="">All</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1"><span className="label">Type</span>
          <select name="type" defaultValue={sp.type ?? ""} className={field}><option value="">All</option>{TYPES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1"><span className="label">Language</span>
          <select name="language" defaultValue={sp.language ?? ""} className={field}><option value="">All</option>{LANGS.map((s) => <option key={s} value={s}>{LANGUAGE_LABEL[s]}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1"><span className="label">NightOps state</span>
          <select name="state" defaultValue={sp.state ?? ""} className={field}><option value="">All</option>{Object.entries(STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <button type="submit" className="h-8 rounded-md bg-ink px-3.5 text-[13px] font-medium text-canvas hover:bg-white">Apply</button>
        {filtered ? <Link href="/issues" className="h-8 content-center text-xs text-accent-ink hover:text-accent-soft">Clear filters</Link> : null}
      </form>

      <Panel className="overflow-x-auto">
        <table className="w-full min-w-[900px] table-fixed border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              <th scope="col" className={cx(th, "pl-4")} style={{ width: "37%" }}>Issue</th>
              <th scope="col" className={th} style={{ width: "27%" }}>Location</th>
              <th scope="col" className={th} style={{ width: "13%" }}>Severity · type</th>
              <th scope="col" className={cx(th, "pr-4")} style={{ width: "23%" }}>Latest run</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((issue) => {
              const run = latest.get(issue.key);
              const pres = run ? presentRun(run) : null;
              return (
                <tr key={issue.key} className="hover:bg-hover">
                  <td className={cx(td, "pl-4")}>
                    <Link href={`/issues/${encodeURIComponent(issue.key)}`} className="block">
                      <span className="font-mono text-accent-ink">{issue.rule}</span>
                      <span className="mt-0.5 block text-ink">{issue.message}</span>
                    </Link>
                  </td>
                  <td className={cx(td, "font-mono text-xs text-ink-2")}>
                    <PathText path={`${issue.filePath}:${issue.line ?? "?"}`} />
                    <div className="font-sans text-[11px] text-ink-3">{LANGUAGE_LABEL[issue.language]}</div>
                  </td>
                  <td className={cx(td, "font-mono text-[11px]", issue.severity === "CRITICAL" || issue.severity === "BLOCKER" ? "text-[#ff9a9d]" : "text-ink-2")}>
                    {issue.severity}<div className={issue.type === "SECURITY_HOTSPOT" ? "text-block-ink" : "text-ink-3"}>{issue.type.replace("_", " ").toLowerCase()}</div>
                  </td>
                  <td className={cx(td, "pr-4")}>
                    {run && pres ? (
                      <>
                        <StatusChip status={pres.as} label={pres.label} />
                        <Link href={`/runs/${run.id}`} className="mt-1 block font-mono text-[11px] text-ink-3 hover:text-ink">{shortId(run.id)} · fix {FIX_LABEL[run.fixStatus].toLowerCase()}</Link>
                      </>
                    ) : <span className="text-[11px] text-ink-3">no run</span>}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 ? <tr><td colSpan={4} className="px-4 py-8 text-center text-ink-3">No issues match these filters.</td></tr> : null}
          </tbody>
        </table>
      </Panel>
      <p className="mt-2 font-mono text-[11px] text-ink-3">{rows.length} of {issues.length} issues · SonarQube via backend sync</p>
    </>
  );
}
