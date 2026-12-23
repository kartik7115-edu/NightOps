import { describe, expect, it } from "vitest";
import batchReport from "./__fixtures__/batch-report.json";
import { createHttpApi } from "./adapter";
import { mapBatch, mapReport, mapWorkflow } from "./map";
import { problemOf } from "../problem";
import { decisionOutcome } from "@/lib/domain/decision";

// M1-E: request and response shapes follow nightops/src/api/server.js and services/runs.js (M1-D).

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function api(handler: Handler) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as unknown as typeof fetch;
  return { api: createHttpApi("http://127.0.0.1:8787", f), calls };
}
const body = (init?: RequestInit) => JSON.parse(String(init?.body));
const ACTOR = { actor: "local operator (unauthenticated)", authenticated: false };
const dec = (decision: string) => ({ id: "dec_1", runId: "run_abc123", subjectType: "run", subjectId: "run_abc123", decision, actor: ACTOR.actor, reason: "r", createdAt: "2026-12-22T07:00:00.000Z" });
const runAfter = (status: string, fixStatus: string, extra: object = {}) => ({ id: "run_abc123", status, fixStatus, held: false, changesRequested: false, supersededByRunId: null, ...extra });

describe("decision requests", () => {
  it("sends decision, reason, subject and expectedStatus — never a client actor", async () => {
    const { api: a, calls } = api(() => json(200, { decision: dec("approve"), evidenceId: "ev_9", applied: { subjectType: "run", subjectId: "run_abc123", status: "succeeded" },
      run: runAfter("succeeded", "human_approved"), followUpRun: null, pendingForHost: false, next: null, ...ACTOR }));
    await a.recordDecision("run_abc123", { decision: "approve", reason: "diff and tests reviewed", expectedStatus: "needs_review" });
    expect(body(calls[0].init)).toEqual({ decision: "approve", reason: "diff and tests reviewed", subjectType: "run", expectedStatus: "needs_review" });
    expect(body(calls[0].init)).not.toHaveProperty("actor");
  });

  it("sends PR decisions with the proposal id", async () => {
    const { api: a, calls } = api(() => json(200, { decision: { ...dec("approve"), subjectType: "pr", subjectId: "pr_1234" }, evidenceId: "ev_2",
      applied: { subjectType: "pr", subjectId: "pr_1234", status: "approved_for_creation" }, note: "approved for creation; the GitHub adapter is dry-run, no PR is created", ...ACTOR }));
    const r = await a.recordDecision("run_abc123", { decision: "approve", reason: "proposal reviewed", subjectType: "pr", subjectId: "pr_1234", expectedStatus: "proposed" });
    expect(body(calls[0].init)).toEqual({ decision: "approve", reason: "proposal reviewed", subjectType: "pr", subjectId: "pr_1234", expectedStatus: "proposed" });
    expect(r.run).toBeNull();
    const o = decisionOutcome(r);
    expect(o.headline).toContain("PR proposal → approved_for_creation");
    expect(o.lines.join(" ")).toContain("dry-run, no PR is created");
  });

  it("a stale decision surfaces as a conflict with the backend's reason", async () => {
    const { api: a } = api(() => json(409, { error: { code: "conflict", message: "stale decision: run is succeeded, not needs_review", details: { status: "succeeded" } } }));
    const e = await a.recordDecision("run_abc123", { decision: "approve", reason: "too late now", expectedStatus: "needs_review" }).catch((x) => x);
    const p = problemOf(e)!;
    expect(p.kind).toBe("conflict");
    expect(p.message).toContain("stale decision");
  });
});

describe("decision outcomes claim only what the backend applied", () => {
  it("approve: applied transition", async () => {
    const { api: a } = api(() => json(200, { decision: dec("approve"), evidenceId: "ev_1", applied: { subjectType: "run", subjectId: "run_abc123", status: "succeeded" },
      run: runAfter("succeeded", "human_approved"), followUpRun: null, pendingForHost: false, next: null, ...ACTOR }));
    const o = decisionOutcome(await a.recordDecision("run_abc123", { decision: "approve", reason: "looks right to me" }));
    expect(o.kind).toBe("applied");
    expect(o.headline).toBe("Applied by the backend: run → succeeded");
    expect(o.lines).toContain("Recorded as “local operator (unauthenticated)” (server-side operator label, not authentication).");
  });

  it("hold: recorded, no transition", async () => {
    const { api: a } = api(() => json(200, { decision: dec("hold"), evidenceId: "ev_1", applied: null, run: runAfter("needs_review", "sonar_verified", { held: true }),
      followUpRun: null, pendingForHost: false, next: null, ...ACTOR }));
    const r = await a.recordDecision("run_abc123", { decision: "hold", reason: "waiting for owner" });
    const o = decisionOutcome(r);
    expect(r.run?.held).toBe(true);
    expect(o.kind).toBe("recorded");
    expect(o.headline).toBe("Decision recorded. No state transition was applied.");
    expect(o.lines.join(" ")).toContain("on hold");
  });

  it("retry on an indeterminate run: pending for the host, not applied", async () => {
    const { api: a } = api(() => json(200, { decision: dec("retry"), evidenceId: "ev_1", applied: null, run: runAfter("indeterminate", "generated"),
      followUpRun: null, pendingForHost: true, next: 'POST /api/runs/run_abc123/workflow {"phase":"guarded"} (indeterminate runs: resolve first)', ...ACTOR }));
    const o = decisionOutcome(await a.recordDecision("run_abc123", { decision: "retry", reason: "reconciled; try again" }));
    expect(o.kind).toBe("recorded");
    expect(o.lines.join(" ")).toContain("Not applied yet");
  });

  it("retry after requested changes: superseded run and a queued follow-up", async () => {
    const { api: a } = api(() => json(200, { decision: dec("retry"), evidenceId: "ev_1", applied: { subjectType: "run", subjectId: "run_abc123", status: "cancelled" },
      run: runAfter("cancelled", "tests_passed", { changesRequested: true, supersededByRunId: "run_follow01" }), followUpRun: { id: "run_follow01", status: "queued" },
      pendingForHost: false, next: 'POST /api/runs/run_follow01/workflow {"phase":"run"}', ...ACTOR }));
    const r = await a.recordDecision("run_abc123", { decision: "retry", reason: "address review comments" });
    expect(r.followUpRun).toEqual({ id: "run_follow01", status: "queued" });
    expect(decisionOutcome(r).lines[0]).toContain("Follow-up run run_follow01 created (queued). Nothing is executing");
  });
});

describe("workflow, batch and report endpoints", () => {
  it("launches host phases and batches on the documented endpoints, dropping the pid", async () => {
    const { api: a, calls } = api((url) => json(200, url.endsWith("/start") ? { accepted: true, phase: "continue", batchId: "bat_x", pid: 4242 } : { accepted: true, phase: "resolve", runId: "run_abc123", pid: 4242 }));
    expect(await a.startRunPhase("run_abc123", "resolve")).toEqual({ accepted: true, phase: "resolve" });
    expect(await a.startBatch("bat_x1234")).toEqual({ accepted: true, phase: "continue" });
    expect(calls.map((c) => [c.init?.method, new URL(c.url).pathname])).toEqual([["POST", "/api/runs/run_abc123/workflow"], ["POST", "/api/batches/bat_x1234/start"]]);
    expect(body(calls[0].init)).toEqual({ phase: "resolve" });
  });

  it("regenerating a report posts to the batch and returns the new linked version", async () => {
    const { api: a, calls } = api(() => json(201, { ...batchReport, id: "rpt_new", previousReportId: batchReport.id }));
    const r = await a.generateBatchReport(batchReport.batchId);
    expect(new URL(calls[0].url).pathname).toBe(`/api/batches/${batchReport.batchId}/report`);
    expect(r.id).toBe("rpt_new");
    expect(r.previousReportId).toBe(batchReport.id);
  });

  it("reads an earlier report version by id and maps 404 to null", async () => {
    const { api: a, calls } = api((url) => (url.endsWith("/rpt_gone") ? json(404, { error: { code: "not_found", message: "MorningReport rpt_gone not found" } }) : json(200, batchReport)));
    expect((await a.getReport(batchReport.id))?.id).toBe(batchReport.id);
    expect(await a.getReport("rpt_gone")).toBeNull();
    expect(new URL(calls[0].url).pathname).toBe(`/api/reports/${batchReport.id}`);
  });

  it("maps the workflow view without host internals", () => {
    const w = mapWorkflow({ runId: "run_abc123", reanalysisRequest: { command: "x" },
      hostRuns: [{ phase: "guarded", at: "2026-12-22T07:00:00.000Z", guard: "REFUSED: run is on hold (dec_1)", omegaStatus: null, error: null, steps: [{ id: "s" }], actions: null, decision: null, materialisedFailedCheckpoint: null }],
      pendingDecisions: [{ id: "dec_2", decision: "retry", createdAt: "2026-12-22T07:01:00.000Z", consumedAt: null }], phases: {} });
    expect(w.hostRuns[0]).toEqual({ phase: "guarded", at: "2026-12-22T07:00:00.000Z", omegaStatus: null, guard: "REFUSED: run is on hold (dec_1)", error: null });
    expect(w.pendingDecisions).toEqual([{ id: "dec_2", decision: "retry", createdAt: "2026-12-22T07:01:00.000Z" }]);
    expect(w.reanalysisRequested).toBe(true);
  });
});

describe("M1-D records in batches and reports", () => {
  it("maps held and changes-requested operator actions instead of rejecting them", () => {
    const b = mapBatch({ id: "bat_x1234", status: "paused", origin: "live", issueKeys: ["a", "b"], runIds: ["run_a1234", "run_b1234"], createdAt: "t", repositoryId: "repo", createdBy: "k", events: [],
      current: "run_a1234", operatorActionRequired: true, reports: [{ id: "rpt_1", generatedAt: "t1" }, { id: "rpt_2", generatedAt: "t2" }],
      runs: [
        { runId: "run_a1234", issueKey: "a", status: "needs_review", fixStatus: "sonar_verified", reason: null, settled: true, operatorActions: [{ kind: "held", required: true, options: ["resume", "retry", "cancel"], decisionId: "dec_h" }] },
        { runId: "run_b1234", issueKey: "b", status: "blocked", fixStatus: "tests_passed", reason: "changes requested: x", settled: true, operatorActions: [{ kind: "changes_requested", required: true, options: ["retry", "reject", "cancel"], reason: "changes requested: x" }] },
      ] });
    expect(b.runs[0].operatorActions[0]).toEqual({ kind: "held", required: true, options: ["resume", "retry", "cancel"], decisionId: "dec_h" });
    expect(b.runs[1].operatorActions[0].kind).toBe("changes_requested");
    expect(b.reports.map((r) => r.id)).toEqual(["rpt_1", "rpt_2"]);
  });

  it("maps report review state, voided decisions and the superseded version link", () => {
    const item = batchReport.items[0];
    const r = mapReport({ ...batchReport, previousReportId: "rpt_old",
      items: [{ ...item, decisions: [{ id: "dec_1", subjectType: "run", decision: "retry", actor: "op", reason: "r", at: "t", consumedAt: "t2", consumedBy: "voided by later hold decision" }],
        review: { held: false, changesRequested: true, supersededByRunId: "run_f1234", followUp: { id: "run_f1234", status: "queued", fixStatus: "none" } } }] });
    expect(r.previousReportId).toBe("rpt_old");
    expect(r.items[0].decisions[0].consumedBy).toBe("voided by later hold decision");
    expect(r.items[0].review).toEqual({ held: false, changesRequested: true, supersededByRunId: "run_f1234", followUp: { id: "run_f1234", status: "queued", fixStatus: "none" } });
    expect(mapReport(batchReport).items[0].review).toBeNull();
  });
});

describe("error classification", () => {
  const err = (status: number, code: string, message: string) => api(() => json(status, { error: { code, message, upstream: "sonarqube" } })).api.listIssues().catch((e) => e);

  it("distinguishes unavailable, upstream, internal and contract failures", async () => {
    expect(problemOf(await api(() => { throw new TypeError("connect ECONNREFUSED 127.0.0.1:8787"); }).api.listRuns().catch((e) => e))?.kind).toBe("unavailable");
    expect(problemOf(await err(503, "sonar_unavailable", "SonarQube is unavailable"))).toMatchObject({ kind: "upstream", status: 503, message: "SonarQube is unavailable" });
    expect(problemOf(await err(502, "sonar_auth", "SonarQube rejected NightOps' credentials"))).toMatchObject({ kind: "upstream", status: 502 });
    expect(problemOf(await err(500, "internal_error", "internal error"))?.kind).toBe("internal");
    expect(problemOf(await api(() => json(200, { items: [{ id: 1 }], count: 1 })).api.listRuns().catch((e) => e))?.kind).toBe("contract");
    expect(problemOf(new Error("a bug"))).toBeNull();
  });

  it("never exposes the backend address or low-level cause", async () => {
    const e = await api(() => { throw new TypeError("connect ECONNREFUSED 127.0.0.1:8787"); }).api.listRuns().catch((x) => x);
    const p = problemOf(e)!;
    expect(`${e.message} ${p.title} ${p.message}`).not.toMatch(/127\.0\.0\.1|8787|ECONNREFUSED/);
  });
});
