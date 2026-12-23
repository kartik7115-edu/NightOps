import type { DecisionInput, DecisionResult, IssueDetail, NightOpsApi, ReportListing } from "../contract";
import type { HostPhase } from "@/lib/domain/types";
import { ApiError, BackendUnavailableError, ContractError } from "../errors";
import {
  mapBatch, mapBatchSummary, mapDecisionResult, mapIssue, mapLaunch, mapList, mapReport, mapRepository, mapReviewItem, mapRun, mapRunDetail,
  mapSource, mapWorkflow,
} from "./map";

type Fetch = typeof fetch;

/** fetch() rejects with TypeError on network failure; AbortSignal.timeout() rejects with TimeoutError/AbortError. */
function isNetworkFailure(e: unknown): boolean {
  return e instanceof TypeError || (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"));
}

function active(batches: { id: string; status: string }[]) {
  const b = batches.find((x) => x.status === "running" || x.status === "paused");
  return b ? { id: b.id, status: b.status as "running" | "paused" } : null;
}

/**
 * Adapter for the NightOps backend (nightops/src/api/server.js, default http://127.0.0.1:8787).
 * Server-side only: the browser never talks to the backend directly. Writes go through Next.js
 * server actions, so they reach the backend without a browser Origin header.
 */
export function createHttpApi(baseUrl: string, fetchImpl: Fetch = fetch, timeoutMs = 8000): NightOpsApi {
  const base = baseUrl.replace(/\/+$/, "");

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, { cache: "no-store", ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      // Only network and timeout failures mean "unreachable". Anything else (e.g. Next.js rendering signals) passes through.
      if (!isNetworkFailure(e)) throw e;
      // The address and the low-level cause stay in server logs; callers only learn that the backend is unreachable.
      console.error(`[nightops-frontend] backend not reachable at ${base}${path}:`, (e as Error).message);
      throw new BackendUnavailableError("NightOps backend is not reachable");
    }
    let body: unknown = null;
    const text = await res.text();
    if (text) {
      try { body = JSON.parse(text); } catch { if (res.ok) throw new ContractError(`${path}: response is not JSON`); }
    }
    if (!res.ok) {
      const err = body && typeof body === "object" && "error" in body ? (body as { error: { code?: string; message?: string; details?: unknown } }).error : null;
      throw new ApiError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? res.statusText ?? "request failed", err?.details);
    }
    return body;
  }
  const get = (path: string) => request(path);
  const post = (path: string, body: unknown) => request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  /** GET that maps 404 to null. */
  async function find<T>(path: string, map: (raw: unknown) => T): Promise<T | null> {
    try { return map(await get(path)); } catch (e) { if (e instanceof ApiError && e.isNotFound) return null; throw e; }
  }
  const enc = encodeURIComponent;

  const api: NightOpsApi = {
    async getContext() {
      const [source, repositories, review, batches] = await Promise.all([
        api.getSource(), get("/api/repositories").then((r) => mapList(r, "repositories", mapRepository)), api.listReviewItems(), api.listBatches(),
      ]);
      return {
        dataSource: "http", asOf: new Date().toISOString(), source, repositories, reviewCount: review.length,
        activeBatch: active(batches),
      };
    },
    async getSource() {
      const [source, health] = await Promise.all([get("/api/source"), get("/api/health").catch(() => null)]);
      return mapSource(source, health);
    },
    getRepository: (id) => find(`/api/repositories/${enc(id)}`, mapRepository),
    listIssues: async () => mapList(await get("/api/issues"), "issues", mapIssue),
    getIssue: (key) => find(`/api/issues/${enc(key)}`, (raw): IssueDetail => {
      const runs = raw && typeof raw === "object" && Array.isArray((raw as { runs?: unknown }).runs) ? (raw as { runs: unknown[] }).runs : [];
      return {
        issue: mapIssue(raw),
        runs: runs.map((r) => { const x = mapRun({ ...(r as object), repositoryId: "", issueKey: "", model: "", origin: "fixture", createdAt: "", updatedAt: "" }); return { id: x.id, status: x.status, fixStatus: x.fixStatus }; }),
      };
    }),
    listRuns: async () => mapList(await get("/api/runs"), "runs", mapRun),
    getRun: (id) => find(`/api/runs/${enc(id)}`, mapRunDetail),
    listBatches: async () => mapList(await get("/api/batches"), "batches", mapBatchSummary),
    getBatch: (id) => find(`/api/batches/${enc(id)}`, mapBatch),
    listReviewItems: async () => mapList(await get("/api/review-queue"), "review-queue", mapReviewItem),
    listReports: async () => mapList(await get("/api/reports"), "reports", (raw): ReportListing => {
      const o = raw as Record<string, unknown>;
      if (!o || typeof o.id !== "string" || typeof o.generatedAt !== "string") throw new ContractError("report listing without id/generatedAt");
      return {
        id: o.id, batchId: typeof o.batchId === "string" ? o.batchId : null, generatedAt: o.generatedAt,
        periodStart: String(o.periodStart ?? ""), periodEnd: String(o.periodEnd ?? ""),
        origin: o.origin === "live" || o.origin === "mixed" ? o.origin : "fixture", itemCount: typeof o.itemCount === "number" ? o.itemCount : 0,
      };
    }),
    getBatchReport: (batchId) => find(`/api/batches/${enc(batchId)}/report`, mapReport),
    getReport: (id) => find(`/api/reports/${enc(id)}`, mapReport),
    getRunWorkflow: (runId) => find(`/api/runs/${enc(runId)}/workflow`, mapWorkflow),
    async recordDecision(runId: string, input: DecisionInput): Promise<DecisionResult> {
      // Only documented fields are sent; the backend sets the actor itself.
      const body = { decision: input.decision, reason: input.reason, subjectType: input.subjectType ?? "run",
        ...(input.subjectId ? { subjectId: input.subjectId } : {}), ...(input.expectedStatus ? { expectedStatus: input.expectedStatus } : {}) };
      return mapDecisionResult(await post(`/api/runs/${enc(runId)}/decisions`, body));
    },
    startRunPhase: async (runId: string, phase: HostPhase) => mapLaunch(await post(`/api/runs/${enc(runId)}/workflow`, { phase })),
    startBatch: async (batchId) => mapLaunch(await post(`/api/batches/${enc(batchId)}/start`, {})),
    generateBatchReport: async (batchId) => mapReport(await post(`/api/batches/${enc(batchId)}/report`, {})),
  };
  return api;
}
