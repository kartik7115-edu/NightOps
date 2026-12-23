import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { observedDiff, observedProviderRequests, shortId, waitingForScan } from "@/lib/domain/derive";
import { dayShort, duration, hm, hms } from "@/lib/domain/format";
import { PR_LABEL, presentRun } from "@/lib/domain/status";
import { LANGUAGE_LABEL } from "@/lib/domain/trust";
import type { DecisionKind, HostPhase, RunDetail, RunWorkflow } from "@/lib/domain/types";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel, PanelHeader } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { FixLadder } from "@/components/status/FixLadder";
import { TrustChip } from "@/components/status/TrustChip";
import { StageList } from "@/components/run/StageList";
import { AttemptList } from "@/components/run/AttemptList";
import { DiffView } from "@/components/run/DiffView";
import { DecisionPanel } from "@/components/run/DecisionPanel";
import { RunPhaseButton } from "@/components/run/HostActions";
import { LatestDecision } from "@/components/run/DecisionOutcomes";
import { OperatorActions } from "@/components/run/OperatorActions";
import { EvidenceList } from "@/components/data/EvidenceList";
import { Guardrails } from "@/components/data/Guardrails";
import { Unavailable } from "@/components/ui/Unavailable";
import { PathText } from "@/components/ui/PathText";

type Props = { params: Promise<{ runId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { runId } = await params;
  return { title: `Run ${shortId(runId)}` };
}

export default async function RunDetailPage(props: Props) {
  return withBackend(() => RunDetailPageView(props));
}

async function RunDetailPageView({ params }: Props) {
  const { runId } = await params;
  const api = await getApi();
  const [d, ctx, review, batches, workflow] = await Promise.all([api.getRun(runId), api.getContext(), api.listReviewItems(), api.listBatches(), api.getRunWorkflow(runId)]);
  if (!d) notFound();
  const batchSummary = batches.find((b) => b.runIds.includes(d.run.id)) ?? null;
  const batch = batchSummary ? await api.getBatch(batchSummary.id) : null;
  const br = batch?.runs.find((r) => r.runId === d.run.id);
  const waiting = waitingForScan(br);
  const pres = presentRun(d.run, { waitingForScan: waiting });
  const simulated = ctx.dataSource === "mock";
  const runReview = review.find((r) => r.type === "run" && r.runId === d.run.id);
  const prReview = review.find((r) => r.type === "pull_request" && r.runId === d.run.id);
  const issue = d.issue;

  return (
    <>
      <PageHeader
        crumbs={[{ href: "/runs", label: "Runs" }, ...(batch ? [{ href: `/runs#${batch.id}`, label: batch.id }] : [])]}
        title={d.run.id}
        titleMono
        status={<><StatusChip status={pres.as} label={pres.label} size="md" /><span className="font-mono text-xs text-ink-3">lifecycle {d.run.status} · fix {d.run.fixStatus}</span></>}
        meta={d.run.statusReason ?? undefined}
      />

      <LatestDecision runId={d.run.id} />

      {d.run.held || d.run.changesRequested || d.run.supersededByRunId || d.run.previousRunId ? (
        <div className="mb-5 flex flex-col gap-1 rounded-md border border-[#4d3f1e] bg-[#16130c] px-3.5 py-2.5 text-[13px]" role="note">
          {d.run.held ? <p><span className="font-mono text-[11px] text-review-ink">ON HOLD</span> · nothing continues until a resume, retry or cancel decision.</p> : null}
          {d.run.changesRequested && !d.run.supersededByRunId ? <p><span className="font-mono text-[11px] text-review-ink">CHANGES REQUESTED</span> · a retry creates a follow-up run; this run is not continued.</p> : null}
          {d.run.supersededByRunId ? <p>Superseded by follow-up run <Link href={`/runs/${d.run.supersededByRunId}`} className="font-mono hover:text-accent-soft">{d.run.supersededByRunId}</Link>. This run keeps its evidence and attempts.</p> : null}
          {d.run.previousRunId ? <p>Follow-up of run <Link href={`/runs/${d.run.previousRunId}`} className="font-mono hover:text-accent-soft">{d.run.previousRunId}</Link>.</p> : null}
        </div>
      ) : null}

      <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
        <Cell label="Issue" value={issue ? <><span className="text-accent-ink">{issue.rule}</span> <span className="text-ink-3">· {issue.severity}</span></> : <Unavailable inline reason="issue not returned" />} sub={issue ? `${LANGUAGE_LABEL[issue.language]} · ${issue.type.replace("_", " ")}` : undefined} />
        <Cell label="Batch" value={batch ? <Link href={`/runs#${batch.id}`} className="hover:text-accent-soft">{batch.id}</Link> : <span className="text-ink-3">not part of a batch</span>} sub={batch ? `${batch.status}${batch.current === d.run.id ? " · current run" : ""}` : undefined} />
        <Cell label="Created → updated" value={`${dayShort(d.run.createdAt)} ${hm(d.run.createdAt)} → ${hm(d.run.updatedAt)}`} sub={duration(d.run.createdAt, d.run.updatedAt)} />
        <Cell label="Model" value={d.run.model} sub={d.repository?.codeProvenance === "fixture-sample" ? "code: synthetic sample" : undefined} />
        <Cell label="Provider requests" value={<ProviderRequests d={d} />} sub="observed by the orchestrator, not estimated" />
        <Cell label="Origin" value={d.run.origin} sub={d.run.origin === "fixture" ? "fixture data: nothing executed for real" : "live execution records"} />
      </dl>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <aside aria-label="Run stages" className="flex flex-col gap-5 lg:w-[300px] lg:shrink-0">
          <div>
            <div className="label mb-3">Stages</div>
            <StageList stages={d.stages} waitingForScan={waiting} />
          </div>
          <Panel className="p-4">
            <PanelHeader title="Verification ladder" />
            <div className="mt-3"><FixLadder ladder={d.verificationLadder} fixStatus={d.run.fixStatus} variant="full" /></div>
          </Panel>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {issue ? (
            <Panel className="p-5">
              <div className="font-mono text-xs text-ink-3">{issue.rule} · {issue.severity} · {issue.type} · {issue.status}</div>
              <h2 className="mt-1 text-base font-semibold">{issue.message}</h2>
              <div className="mt-1 font-mono text-xs text-ink-2"><PathText path={`${issue.filePath}:${issue.line ?? "?"}`} /></div>
              <Link href={`/issues/${encodeURIComponent(issue.key)}`} className="mt-2 inline-block text-xs text-accent-ink hover:text-accent-soft">Open issue {issue.key} →</Link>
            </Panel>
          ) : null}

          {br?.operatorActions.some((a) => a.kind !== "review") || runReview || prReview ? (
            <Panel className="border-[#5c4b22] bg-[#13110b] p-5" aria-label="Needs a human">
              <PanelHeader title="Needs a human" meta={runReview ? `review queue · since ${hm(runReview.since)}` : undefined} />
              <div className="mt-3 grid gap-6 md:grid-cols-2">
                {br ? <OperatorActions actions={br.operatorActions} /> : null}
                {runReview && runReview.type === "run" ? (
                  <DecisionPanel runId={d.run.id} options={runReview.requiredDecision as DecisionKind[]} expectedStatus={runReview.status} simulated={simulated} title={runReview.status === "indeterminate" ? "Decide how to recover" : "Review this run"} />
                ) : null}
                {prReview && prReview.type === "pull_request" ? (
                  <DecisionPanel runId={d.run.id} subjectType="pr" subjectId={prReview.pullRequestId} options={prReview.requiredDecision as DecisionKind[]} expectedStatus={prReview.status} simulated={simulated} title="Approve the dry-run PR proposal for creation" />
                ) : null}
              </div>
            </Panel>
          ) : null}

          <Panel className="p-5">
            <PanelHeader title="Workflow host" meta="phases are launched by the backend; the host enforces every guard itself" />
            <WorkflowHost d={d} workflow={workflow} simulated={simulated} />
          </Panel>

          <Panel className="p-5">
            <PanelHeader title="Change" meta="observed working-copy diff, not the model's description" />
            <Change d={d} />
          </Panel>

          <Panel className="p-5">
            <PanelHeader title="Tests and SonarQube verification" />
            <div className="mt-3 grid gap-6 md:grid-cols-2">
              <div>
                <div className="label mb-2">Tests · hardened container</div>
                {d.testResults.length ? d.testResults.map((t) => (
                  <p key={t.id} className="font-mono text-xs">
                    <span className={t.passedAll ? "text-ok-ink" : "text-fail-ink"}>{t.passed}/{t.total} passed</span>{t.failed ? <span className="text-fail-ink"> · {t.failed} failed</span> : null}
                    <span className="block text-[11px] text-ink-3">evidence <Link href={`#${t.evidenceId}`} className="hover:text-ink">{t.evidenceId}</Link> · {hms(t.createdAt)}</span>
                  </p>
                )) : <Unavailable reason="no test result recorded for this run" />}
                <div className="mt-4"><Guardrails evidence={d.evidence} /></div>
              </div>
              <div>
                <div className="label mb-2">SonarQube re-analysis</div>
                {d.verifications.length ? d.verifications.map((v) => (
                  <p key={v.id} className="text-[13px]">
                    Issue {v.issueResolved ? <span className="text-ok-ink">resolved</span> : <span className="text-fail-ink">not resolved</span>}, <span className={v.newIssues ? "text-fail-ink" : ""}>{v.newIssues} new issue{v.newIssues === 1 ? "" : "s"}</span>.
                    <span className="block font-mono text-[11px] text-ink-3">analysis {v.analysisId ?? "id not recorded"} · evidence <Link href={`#${v.evidenceId}`} className="hover:text-ink">{v.evidenceId}</Link></span>
                  </p>
                )) : waiting ? <Unavailable reason="waiting for an operator-triggered scan of the tested tree" /> : <Unavailable reason="no SonarQube verification recorded" />}
                <div className="label mt-5 mb-2">Pull request</div>
                {d.pullRequests.length ? d.pullRequests.map((p) => (
                  <div key={p.id} className="rounded-md border border-dashed border-[#4a5487] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex h-5 items-center rounded border border-dashed border-[#4a5487] px-[7px] font-mono text-[11px] font-medium tracking-[0.04em] text-accent-soft">{p.githubNumber === null ? "DRY-RUN" : `GITHUB #${p.githubNumber}`}</span>
                      <span className="font-mono text-[11px] text-ink-2">{PR_LABEL[p.status]}</span>
                    </div>
                    <p className="mt-1.5 text-[13px]">{p.title}</p>
                    <p className="mt-0.5 font-mono text-[11px] break-all text-ink-3">{p.branch} → {p.baseBranch} · {p.id}</p>
                    {p.githubNumber === null ? <p className="mt-1.5 text-xs text-ink-2">A proposal only. Nothing has been sent to GitHub; no pull request exists.</p> : null}
                  </div>
                )) : <Unavailable reason="no PR proposal; one is prepared only after tests pass and SonarQube verifies" />}
              </div>
            </div>
          </Panel>

          <Panel className="p-5">
            <PanelHeader title="Attempts" meta="the backend exposes no log stream; each attempt's evidence trail is shown" />
            <div className="mt-3"><AttemptList attempts={d.attempts} stages={d.stages} evidence={d.evidence} /></div>
          </Panel>

          <Panel className="pt-4">
            <PanelHeader className="px-4 pb-3" title="Evidence" meta={`${d.evidence.length} append-only records, each with its trust classification`} />
            <div className="border-t border-line"><EvidenceList evidence={d.evidence} /></div>
          </Panel>
        </div>
      </div>
    </>
  );
}

function Cell({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="bg-surface px-3.5 py-3">
      <dt className="label">{label}</dt>
      <dd className="mt-1.5 font-mono text-[13px] break-words">{value}</dd>
      {sub ? <dd className="mt-0.5 font-mono text-[11px] text-ink-3">{sub}</dd> : null}
    </div>
  );
}

function ProviderRequests({ d }: { d: RunDetail }) {
  const r = observedProviderRequests(d);
  return r ? <>{r.total}</> : <Unavailable inline reason="no orchestrator record of provider requests" />;
}

function Change({ d }: { d: RunDetail }) {
  const diff = observedDiff(d);
  const claims = d.evidence.filter((e) => e.kind === "ai_claim");
  return (
    <div className="mt-3 flex flex-col gap-4">
      {diff ? (
        <div>
          <p className="mb-2 text-xs text-ink-2">
            Observed by the orchestrator after the developer run · evidence <Link href={`#${diff.evidence.id}`} className="font-mono hover:text-ink">{diff.evidence.id}</Link>.
            {d.run.fixStatus === "generated" ? " Not tested yet." : ""}
          </p>
          <DiffView patch={diff.patch} files={diff.changedFiles} />
        </div>
      ) : (
        <Unavailable reason={d.run.status === "indeterminate" ? "no working-copy change was observed before contact was lost" : "no working-copy change recorded"} />
      )}
      {claims.map((c) => (
        <div key={c.id} className="rounded-md border border-dashed border-review/50 bg-[#141209] p-3">
          <div className="flex flex-wrap items-center gap-2">
            <TrustChip level={c.trustLevel} label={c.trust} />
            <span className="font-mono text-[11px] text-ink-3">{c.id} · {c.source}</span>
          </div>
          <p className="mt-1.5 text-[13px] text-[#d8d2c2] italic">Model says: “{String(c.payload.finalText || c.summary)}”</p>
          <p className="mt-1 text-[11px] text-ink-3">A claim, not a verified fact. Rely on container and SonarQube evidence.</p>
        </div>
      ))}
    </div>
  );
}

/**
 * Phases that apply in the recorded state. `run` starts a run that has never had a host; `guarded` continues one that
 * has, with an unused decision. The host still applies every guard itself and records any refusal.
 */
function launchablePhases(d: RunDetail, w: RunWorkflow): HostPhase[] {
  const out: HostPhase[] = [];
  const hosted = w.hostRuns.length > 0;
  if (d.run.status === "queued" && !d.run.held && !hosted) out.push("run");
  if (d.run.status === "indeterminate") out.push("resolve");
  if (hosted && w.pendingDecisions.length > 0 && !d.run.held) out.push("guarded");
  return out;
}

function WorkflowHost({ d, workflow, simulated }: { d: RunDetail; workflow: RunWorkflow | null; simulated: boolean }) {
  if (!workflow) return <div className="mt-3"><Unavailable reason={simulated ? "mock fixtures hold no workflow-host records" : "the backend returned no workflow record for this run"} /></div>;
  const phases = launchablePhases(d, workflow);
  return (
    <div className="mt-3 grid gap-6 md:grid-cols-2">
      <div>
        <div className="label mb-2">Host runs</div>
        {workflow.hostRuns.length ? (
          <ul className="flex flex-col gap-1.5">
            {workflow.hostRuns.slice(-6).reverse().map((h, i) => (
              <li key={`${h.at}-${i}`} className="font-mono text-xs">
                <span className="text-ink">{h.phase}</span> <span className="text-ink-3">· {dayShort(h.at)} {hms(h.at)}</span>
                {h.guard ? <span className={`block text-[11px] ${h.guard === "passed" ? "text-ink-2" : "text-review-ink"}`}>guard: {h.guard}</span> : null}
                {h.omegaStatus ? <span className="block text-[11px] text-ink-2">omega: {h.omegaStatus}</span> : null}
                {h.error ? <span className="block text-[11px] text-fail-ink">error: {h.error}</span> : null}
              </li>
            ))}
          </ul>
        ) : <Unavailable reason="no host phase has run for this run" />}
      </div>
      <div className="flex flex-col gap-3">
        <div>
          <div className="label mb-2">Unused continuation decisions</div>
          {workflow.pendingDecisions.length
            ? workflow.pendingDecisions.map((p) => <p key={p.id} className="font-mono text-xs">{p.decision} · {p.id}</p>)
            : <p className="text-xs text-ink-3">none</p>}
        </div>
        {phases.length ? phases.map((p) => <RunPhaseButton key={p} runId={d.run.id} phase={p} simulated={simulated} />)
          : <p className="text-xs text-ink-3">No host phase applies in the current state{d.run.held ? " (run is on hold)" : ""}.</p>}
      </div>
    </div>
  );
}
