import type { Metadata } from "next";
import { getApi } from "@/lib/api";
import { withBackend } from "@/lib/api/withBackend";
import { PageHeader } from "@/components/shell/PageHeader";
import { Panel, PanelHeader } from "@/components/ui/Panel";
import { StatusChip } from "@/components/status/StatusChip";
import { Unavailable } from "@/components/ui/Unavailable";
import type { IntegrationState, Lifecycle } from "@/lib/domain/types";

export const metadata: Metadata = { title: "Settings" };

const STATE_AS: Record<IntegrationState, { as: Lifecycle; label: string }> = {
  connected: { as: "succeeded", label: "CONNECTED" },
  unreachable: { as: "failed", label: "UNREACHABLE" },
  dry_run: { as: "queued", label: "DRY-RUN ONLY" },
  unknown: { as: "queued", label: "UNKNOWN" },
};

export default async function SettingsPage() {
  return withBackend(() => SettingsPageView());
}

async function SettingsPageView() {
  const api = await getApi();
  const ctx = await api.getContext();
  const { source } = ctx;
  return (
    <>
      <PageHeader title="Settings" meta="Read-only. Shows what the backend reports; secrets and credentials are never shown." />
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel className="p-5">
          <PanelHeader title="Data source" />
          <dl className="mt-3 grid grid-cols-[150px_minmax(0,1fr)] gap-y-2 text-[13px]">
            <dt className="text-ink-2">Frontend</dt><dd className="font-mono text-xs">{ctx.dataSource === "mock" ? "mock fixtures (simulated)" : "NightOps backend API"}</dd>
            <dt className="text-ink-2">Backend mode</dt><dd className="font-mono text-xs">{source.mode}</dd>
            <dt className="text-ink-2">Evidence integrity</dt>
            <dd className="font-mono text-xs">{source.evidenceIntegrity ? (source.evidenceIntegrity.ok ? <span className="text-ok-ink">ok (sha256 verified)</span> : <span className="text-fail-ink">{source.evidenceIntegrity.mismatched} mismatched record(s)</span>) : <Unavailable inline reason="not reported" />}</dd>
          </dl>
        </Panel>

        <Panel className="p-5">
          <PanelHeader title="Repositories" />
          <ul className="mt-3 flex flex-col gap-3">
            {ctx.repositories.map((r) => (
              <li key={r.id} className="text-[13px]">
                <div className="font-mono">{r.name} · {r.defaultBranch}</div>
                <div className="mt-0.5 font-mono text-[11px] text-ink-3">{r.id} · {r.provider} · origin {r.origin} · Sonar project {r.sonarProjectKey ?? "not set"}</div>
                <div className="mt-0.5 text-xs text-ink-2">
                  Code provenance: {r.codeProvenance === "fixture-sample" ? "synthetic sample code, not a customer repository" : r.codeProvenance === "real" ? "real repository" : "not reported"}
                </div>
              </li>
            ))}
            {!ctx.repositories.length ? <li><Unavailable reason="no repositories registered in the backend" /></li> : null}
          </ul>
        </Panel>

        <Panel className="p-5">
          <PanelHeader title="Integrations" />
          <ul className="mt-3 flex flex-col">
            {source.integrations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft py-2.5 last:border-b-0">
                <div>
                  <div className="font-medium">{i.label}</div>
                  <div className="text-xs text-ink-2">{i.detail}</div>
                  <div className="font-mono text-[11px] text-ink-3">{i.implementation ?? "implementation not reported"}{i.origin ? ` · ${i.origin}` : ""}</div>
                </div>
                <StatusChip status={STATE_AS[i.state].as} label={STATE_AS[i.state].label} />
              </li>
            ))}
          </ul>
        </Panel>

        <Panel className="p-5">
          <PanelHeader title="Execution policy" meta="as enforced by the backend" />
          <dl className="mt-3 flex flex-col text-[13px]">
            {[
              ["Models", source.approvedModels ? `${source.approvedModels.primary} · manual fallback ${source.approvedModels.manualFallback} (never automatic)` : null],
              ["Batch size", "2–3 issues, processed strictly one after another"],
              ["Retries", "only after a human retry decision; each creates a new attempt"],
              ["SonarQube scans", "operator-triggered; verification needs an analysis of the tested tree"],
              ["Pull requests", "dry-run proposals; creation requires a human approval, and the adapter creates nothing"],
            ].map(([k, v]) => (
              <div key={k} className="grid gap-1 border-b border-line-soft py-2.5 last:border-b-0 sm:grid-cols-[150px_minmax(0,1fr)]">
                <dt className="text-ink-2">{k}</dt>
                <dd className="text-xs leading-5">{v ?? <Unavailable inline reason="not exposed by the backend API" />}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 grid gap-2">
            <Unavailable reason="request budget, night window and per-issue time limit are not exposed by the backend" />
          </div>
          {ctx.dataSource === "mock" ? <p className="mt-3 font-mono text-[11px] text-ink-3">Mock mode: models shown mirror the backend&apos;s approved list.</p> : null}
        </Panel>
      </div>
    </>
  );
}
