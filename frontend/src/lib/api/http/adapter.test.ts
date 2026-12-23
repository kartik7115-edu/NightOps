import { describe, expect, it } from "vitest";
import runDetail from "./__fixtures__/run-detail.json";
import { createHttpApi } from "./adapter";
import { ApiError, BackendUnavailableError, ContractError } from "../errors";

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function api(handler: Handler) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as unknown as typeof fetch;
  return { api: createHttpApi("http://127.0.0.1:8787/", f), calls };
}

describe("HTTP adapter error handling", () => {
  it("returns null for a 404 on a single resource", async () => {
    const { api: a } = api(() => json(404, { error: { code: "not_found", message: "run x not found" } }));
    expect(await a.getRun("run_missing")).toBeNull();
    expect(await a.getBatchReport("bat_missing")).toBeNull();
  });

  it("raises a 409 as a conflict ApiError with the backend's message", async () => {
    const { api: a } = api(() => json(409, { error: { code: "invalid_transition", message: "run: needs_review -> queued is not a valid transition", details: { from: "needs_review" } } }));
    const err = await a.recordDecision("run_abc123", { decision: "unblock", reason: "testing conflict" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.isConflict).toBe(true);
    expect(err.code).toBe("invalid_transition");
    expect(err.message).toContain("not a valid transition");
  });

  it("raises other errors without turning them into data", async () => {
    const { api: a } = api(() => json(500, { error: { code: "internal_error", message: "internal error" } }));
    await expect(a.listRuns()).rejects.toMatchObject({ status: 500, code: "internal_error" });
  });

  it("reports an unreachable backend", async () => {
    const { api: a } = api(() => { throw new TypeError("fetch failed"); });
    await expect(a.listIssues()).rejects.toBeInstanceOf(BackendUnavailableError);
  });

  it("rejects a non-JSON success response", async () => {
    const { api: a } = api(() => new Response("<html>", { status: 200 }));
    await expect(a.listBatches()).rejects.toBeInstanceOf(ContractError);
  });
});

describe("HTTP adapter requests", () => {
  it("maps GET /api/runs/:id and encodes the id", async () => {
    const { api: a, calls } = api(() => json(200, runDetail));
    const d = await a.getRun(runDetail.run.id);
    expect(d?.run.id).toBe(runDetail.run.id);
    expect(calls[0].url).toBe(`http://127.0.0.1:8787/api/runs/${runDetail.run.id}`);
  });

  it("posts decisions as JSON to the existing decisions endpoint", async () => {
    const { api: a, calls } = api(() => json(200, { decision: { id: "dec_1" }, evidenceId: "ev_1", applied: { subjectType: "run", subjectId: "run_abc123", status: "succeeded" }, note: null }));
    const r = await a.recordDecision("run_abc123", { decision: "approve", reason: "reviewed diff and tests" });
    expect(r).toMatchObject({ decisionId: "dec_1", evidenceId: "ev_1", applied: { subjectType: "run", subjectId: "run_abc123", status: "succeeded" }, note: null });
    expect(calls[0].url).toBe("http://127.0.0.1:8787/api/runs/run_abc123/decisions");
    expect(calls[0].init?.method).toBe("POST");
    expect((calls[0].init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("only calls endpoints that exist in the backend", async () => {
    const known = [/^\/api\/source$/, /^\/api\/health$/, /^\/api\/repositories$/, /^\/api\/review-queue$/, /^\/api\/batches$/, /^\/api\/issues$/, /^\/api\/runs$/, /^\/api\/reports$/];
    const { api: a, calls } = api((url) => {
      const p = new URL(url).pathname;
      if (p === "/api/source") return json(200, { mode: "live", sonar: {}, github: { dryRun: true } });
      if (p === "/api/health") return json(200, { status: "ok", adapters: {}, evidenceIntegrity: { ok: true } });
      return json(200, { items: [], count: 0 });
    });
    await a.getContext();
    await a.listIssues();
    await a.listRuns();
    await a.listReports();
    for (const c of calls) expect(known.some((k) => k.test(new URL(c.url).pathname)), c.url).toBe(true);
  });
});
