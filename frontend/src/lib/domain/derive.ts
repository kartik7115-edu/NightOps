import type { Batch, BatchRun, Evidence, Lifecycle, RunDetail, SonarIssue } from "./types";

export const TERMINAL: Lifecycle[] = ["succeeded", "failed", "cancelled"];

export function shortId(id: string): string {
  return id.replace(/^(run|bat|rpt|ev|pr|att|stg|dec)_/, "").slice(0, 8);
}

export function countStatuses(runs: Pick<BatchRun, "status">[]): Record<Lifecycle, number> {
  const c = { queued: 0, running: 0, succeeded: 0, failed: 0, blocked: 0, cancelled: 0, needs_review: 0, indeterminate: 0 };
  for (const r of runs) c[r.status] += 1;
  return c;
}

/** The batch run whose verify stage is waiting for an operator-triggered SonarQube scan. */
export function waitingForScan(run: BatchRun | undefined): boolean {
  return !!run?.operatorActions.some((a) => a.kind === "sonar_scan" && a.waiting);
}

export function evidenceById(d: RunDetail): Record<string, Evidence> {
  return Object.fromEntries(d.evidence.map((e) => [e.id, e]));
}

/** Observed working-copy change (system_observation event "observed_diff"), if one was recorded. */
export function observedDiff(d: Pick<RunDetail, "evidence">): { evidence: Evidence; changedFiles: string[]; patch: string } | null {
  const e = d.evidence.filter((x) => x.kind === "system_observation" && x.payload.event === "observed_diff").at(-1);
  if (!e) return null;
  const files = Array.isArray(e.payload.changedFiles) ? (e.payload.changedFiles as unknown[]).filter((f): f is string => typeof f === "string") : [];
  return { evidence: e, changedFiles: files, patch: typeof e.payload.patch === "string" ? e.payload.patch : "" };
}

/**
 * Provider requests, only where the orchestrator observed them (system_observation `processExit`
 * payload). Null when no such record exists: request counts are never estimated.
 */
export function observedProviderRequests(d: Pick<RunDetail, "evidence">): { total: number; evidenceIds: string[] } | null {
  const recs = d.evidence.filter((e) => e.kind === "system_observation" && typeof e.payload.processExit === "number" && typeof e.payload.providerRequests === "number");
  if (!recs.length) return null;
  return { total: recs.reduce((n, e) => n + (e.payload.providerRequests as number), 0), evidenceIds: recs.map((e) => e.id) };
}

export interface SecurityCheck { label: string; observed: string; ok: boolean }
/** Container restrictions as observed by docker inspect in the latest container_execution evidence. Null when none exists. */
export function observedSecurity(evidence: Evidence[]): { checks: SecurityCheck[]; evidence: Evidence } | null {
  const e = evidence.filter((x) => x.kind === "container_execution" && x.payload.security && typeof x.payload.security === "object").at(-1);
  if (!e) return null;
  const s = e.payload.security as Record<string, unknown>;
  const has = (k: string) => k in s;
  const checks: SecurityCheck[] = [];
  if (has("networkMode")) checks.push({ label: "Network", observed: String(s.networkMode), ok: s.networkMode === "none" });
  if (has("user")) checks.push({ label: "User", observed: String(s.user), ok: typeof s.user === "string" && !s.user.startsWith("0") && s.user !== "root" });
  if (has("readonlyRootfs")) checks.push({ label: "Read-only root", observed: String(s.readonlyRootfs), ok: s.readonlyRootfs === true });
  if (has("capDrop")) checks.push({ label: "Capabilities dropped", observed: Array.isArray(s.capDrop) ? s.capDrop.join(", ") : String(s.capDrop), ok: Array.isArray(s.capDrop) && s.capDrop.includes("ALL") });
  if (has("securityOpt")) checks.push({ label: "Security options", observed: Array.isArray(s.securityOpt) ? s.securityOpt.join(", ") : String(s.securityOpt), ok: Array.isArray(s.securityOpt) && s.securityOpt.some((o) => String(o).startsWith("no-new-privileges")) });
  if (has("privileged")) checks.push({ label: "Privileged", observed: String(s.privileged), ok: s.privileged === false });
  if (has("pidsLimit")) checks.push({ label: "PIDs limit", observed: String(s.pidsLimit), ok: typeof s.pidsLimit === "number" && s.pidsLimit > 0 });
  if (has("memory")) checks.push({ label: "Memory", observed: typeof s.memory === "number" ? `${Math.round(s.memory / 1048576)} MiB` : String(s.memory), ok: typeof s.memory === "number" && s.memory > 0 });
  if (has("image")) checks.push({ label: "Image", observed: String(s.image).replace(/^(sha256:\w{4})\w+(\w{5})$/, "$1…$2"), ok: String(s.image).startsWith("sha256:") });
  return { checks, evidence: e };
}

export function batchProgress(b: Pick<Batch, "runs">): { settled: number; total: number } {
  return { settled: b.runs.filter((r) => r.settled).length, total: b.runs.length };
}

export function severityRank(s: SonarIssue["severity"]): number {
  return { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 }[s];
}
