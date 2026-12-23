// @ts-check
// NightOps HTTP API (node:http, no framework). Binds to localhost only. JSON in/out under /api.
// Mutating requests must be application/json and, when a browser Origin is present, come from an allowed origin
// (blocks cross-site form posts to the local API). Lists are returned as { items, count }.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, closeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ValidationError } from "../domain/schema.js";
import { TransitionError, S, PR, FIX } from "../domain/states.js";
import { ConflictError, NotFoundError } from "../services/runs.js";
import { GitHubApprovalError } from "../adapters/github.js";
import { SonarError } from "../adapters/sonarqube.js";

class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const MAX_BODY = 64 * 1024;

/** PR decision -> the transition it authorises (run decisions go through RunService.applyRunDecision). */
const PR_DECISION_EFFECT = { approve: PR.APPROVED_FOR_CREATION, reject: PR.REJECTED };

/** SonarQube failures: fixed, non-sensitive messages (no URLs, paths, tokens or upstream bodies). */
const SONAR_HTTP = {
  unavailable: [503, "SonarQube is unavailable"], rate_limited: [503, "SonarQube rate limit reached; retry later"], config: [503, "SonarQube is not configured"],
  auth: [502, "SonarQube rejected NightOps' credentials"], forbidden: [502, "SonarQube denied NightOps access to this resource"],
  malformed: [502, "SonarQube returned an unexpected response"], http: [502, "SonarQube request failed"], too_many: [502, "SonarQube result set too large"],
  not_found: [502, "SonarQube project or issue not found"], no_analysis: [409, "no SonarQube analysis of the tested code yet"],
  stale_analysis: [409, "the latest SonarQube analysis is not of the tested code"],
};
/** Review actor: a server-side configured label. It identifies the operator seat; it is NOT authentication. */
export const operatorLabelFrom = (v) => { const l = String(v ?? "").trim(); return /^[\w .@()+-]{1,80}$/.test(l) ? l : "local operator (unauthenticated)"; };

/**
 * @param {import("../services/app.js").NightOps} app
 * @param {{ allowedOrigins?: string[], operatorLabel?: string, launchHost?: (phase:string, runId:string) => { pid:number|undefined }, launchBatch?: (phase:string, batchId:string) => { pid:number|undefined } }} [o]
 *   launchHost: starts the Omega workflow host (src/workflow/host.js) as a separate process; injectable for tests.
 */
export function createApi(app, o = {}) {
  const allowed = new Set(o.allowedOrigins ?? ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:3000"]);
  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, keys: [...pattern.matchAll(/:(\w+)/g)].map((m) => m[1]),
    re: new RegExp(`^${pattern.replace(/:(\w+)/g, "([^/]+)")}/?$`), handler });
  const list = (items) => ({ items, count: items.length });
  const s = app.store, runs = app.runs;
  const ACTOR = operatorLabelFrom(o.operatorLabel ?? process.env.NIGHTOPS_OPERATOR_LABEL); // client-supplied "actor" fields are ignored
  const dataDir = s.file && s.file !== ":memory:" ? dirname(resolve(s.file)) : null;
  const runDir = (id) => (dataDir ? join(dataDir, "runs", id) : null);
  const readJsonl = (f) => (f && existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const launchHost = o.launchHost ?? ((phase, runId) => {
    if (!dataDir) throw new HttpError(409, "conflict", "workflow host needs a file database");
    const dir = runDir(runId); mkdirSync(dir, { recursive: true });
    const log = openSync(join(dir, `host-${phase}.log`), "a");
    // fixed argv; no request data reaches the command line except the validated run id. The child reads its own credentials.
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "workflow", "host.js"), phase, "--run", runId, "--mode", app.mode, "--db", resolve(s.file)],
      { detached: true, stdio: ["ignore", log, log], windowsHide: true });
    closeSync(log); child.unref();
    return { pid: child.pid };
  });

  route("GET", "/api/health", () => app.health());

  /** What the UI is looking at: mode, repositories and where their code and issues come from, SonarQube reachability. */
  route("GET", "/api/source", async () => {
    let sonar;
    try { sonar = { reachable: true, ...(await app.adapters.sonar.status()) }; } catch (e) { sonar = { reachable: false, error: { code: `sonar_${e.code ?? "error"}`, message: (SONAR_HTTP[e.code] ?? [0, "SonarQube request failed"])[1] } }; }
    return { mode: app.mode, dataOrigin: app.mode, sonar: { implementation: app.adapters.sonar.constructor.name, origin: app.adapters.sonar.origin, ...sonar },
      github: { implementation: app.adapters.github.constructor.name, dryRun: app.adapters.github.origin !== "live" },
      repositories: s.list("Repository").map((r) => ({ id: r.id, name: r.name, origin: r.origin, codeProvenance: r.codeProvenance ?? null, sonarProjectKey: r.sonarProjectKey ?? null,
        issueCount: s.list("SonarIssue").filter((i) => i.repositoryId === r.id).length })) };
  });

  route("GET", "/api/repositories", () => list(s.list("Repository")));
  route("GET", "/api/repositories/:id", ({ id }) => {
    const repo = runs.must("Repository", id);
    const issues = s.list("SonarIssue").filter((i) => i.repositoryId === id);
    const bySeverity = issues.reduce((m, i) => ((m[i.severity] = (m[i.severity] ?? 0) + 1), m), {});
    return { ...repo, issueCount: issues.length, issuesBySeverity: bySeverity, activeRuns: s.list("Run").filter((r) => r.repositoryId === id && ![S.SUCCEEDED, S.FAILED, S.CANCELLED].includes(r.status)).length };
  });
  route("POST", "/api/repositories/:id/sync-issues", async ({ id }) => list(await app.syncIssues(id)));

  route("GET", "/api/issues", (_, q) => list(s.list("SonarIssue").filter((i) =>
    (!q.get("repositoryId") || i.repositoryId === q.get("repositoryId")) && (!q.get("severity") || i.severity === q.get("severity")) &&
    (!q.get("type") || i.type === q.get("type")) && (!q.get("status") || i.status === q.get("status")))));
  route("GET", "/api/issues/:key", ({ key }) => ({ ...runs.must("SonarIssue", key), runs: s.list("Run").filter((r) => r.issueKey === key).map((r) => ({ id: r.id, status: r.status, fixStatus: r.fixStatus })) }));

  route("GET", "/api/runs", (_, q) => list(s.list("Run").filter((r) => (!q.get("status") || r.status === q.get("status")) && (!q.get("repositoryId") || r.repositoryId === q.get("repositoryId")))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  route("POST", "/api/runs", (_, __, b) => runs.createRun({ repositoryId: str(b, "repositoryId"), issueKey: str(b, "issueKey"), rationale: b.rationale ?? "",
    model: b.model, actor: ACTOR }));
  route("GET", "/api/runs/:id", ({ id }) => runs.runDetail(id));
  /** Orchestration view of a run: host phases and their outcomes, pending decisions, re-analysis request. */
  route("GET", "/api/runs/:id/workflow", ({ id }) => {
    runs.must("Run", id);
    const dir = runDir(id);
    const hostRuns = readJsonl(dir && join(dir, "host-results.jsonl")).map((r) => ({ phase: r.phase, at: r.at, guard: r.guard ?? null, omegaStatus: r.status ?? null,
      error: r.error ?? null, steps: r.steps ?? null, actions: r.actions ?? null, decision: r.decision ?? null, materialisedFailedCheckpoint: r.materialisedFailedCheckpoint ?? null }));
    const req = dir && join(dir, "reanalysis-request.json");
    return { runId: id, hostRuns, reanalysisRequest: req && existsSync(req) ? JSON.parse(readFileSync(req, "utf8")) : null,
      pendingDecisions: s.list("HumanDecision", { runId: id }).filter((d) => !d.consumedAt && ["retry", "resume", "unblock"].includes(d.decision)),
      phases: { run: "start a queued run", resolve: "reconcile an interrupted run from systems of record", guarded: "continue with a recorded retry / resume / unblock decision" } };
  });
  /** Start a workflow host phase for a run. The host enforces every guard itself (refusals are recorded in /workflow). */
  route("POST", "/api/runs/:id/workflow", ({ id }, _, b) => {
    const run = runs.must("Run", id);
    const phase = str(b, "phase");
    if (!["run", "resolve", "guarded"].includes(phase)) throw new HttpError(400, "bad_request", "phase must be run, resolve or guarded");
    if (phase === "run" && run.status !== S.QUEUED) throw new HttpError(409, "conflict", `run is ${run.status}; only a queued run is started`);
    return { accepted: true, phase, runId: id, ...launchHost(phase, id) };
  });
  route("POST", "/api/runs/:id/decisions", ({ id }, _, b) => {
    const subjectType = b.subjectType ?? "run", decision = str(b, "decision"), reason = str(b, "reason");
    const actorNote = { actor: ACTOR, authenticated: false, ...(b.actor !== undefined ? { clientActorIgnored: true } : {}) };
    if (subjectType === "run") {
      if ((b.subjectId ?? id) !== id) throw new HttpError(400, "bad_request", "subjectId must be this run");
      const before = runs.must("Run", id).status;
      const r = runs.applyRunDecision(id, { decision, reason, actor: ACTOR, expectedStatus: b.expectedStatus });
      return { decision: r.decision, evidenceId: r.evidenceId, applied: r.run.status !== before ? { subjectType: "run", subjectId: id, status: r.run.status } : null, run: { id, status: r.run.status, fixStatus: r.run.fixStatus, held: !!r.run.heldByDecisionId,
        changesRequested: !!r.run.changesRequestedDecisionId, supersededByRunId: r.run.supersededByRunId ?? null },
        followUpRun: r.followUpRun ? { id: r.followUpRun.id, status: r.followUpRun.status } : null, pendingForHost: r.pendingForHost, next: r.next, ...actorNote };
    }
    if (subjectType !== "pr") throw new HttpError(400, "bad_request", "subjectType must be run or pr");
    const to = PR_DECISION_EFFECT[decision];
    if (!to) throw new HttpError(400, "bad_request", "PR decisions are approve or reject");
    return s.tx(() => {
      const pr = runs.must("PullRequest", str(b, "subjectId"));
      if (pr.runId !== id) throw new HttpError(400, "bad_request", "PR belongs to another run");
      if (b.expectedStatus && pr.status !== b.expectedStatus) throw new ConflictError(`stale decision: PR is ${pr.status}, not ${b.expectedStatus}`);
      const out = runs.decide(id, { subjectType: "pr", subjectId: pr.id, decision, actor: ACTOR, reason });
      const applied = runs.transition("pr", pr.id, to, [out.evidence.id], ACTOR, reason);
      return { decision: out.decision, evidenceId: out.evidence.id, applied: { subjectType: "pr", subjectId: pr.id, status: applied.status },
        note: decision === "approve" ? "approved for creation; the GitHub adapter is dry-run, no PR is created" : null, ...actorNote };
    });
  });
  route("POST", "/api/pull-requests/:id/create", async ({ id }) => app.createPullRequest(id, ACTOR));

  // ---- batches (M1-C): 2–3 runs processed sequentially by src/workflow/batch.js
  const spawnDetached = (script, args, logName, dir) => {
    if (!dataDir) throw new HttpError(409, "conflict", "needs a file database");
    mkdirSync(dir, { recursive: true });
    const log = openSync(join(dir, logName), "a");
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "workflow", script), ...args, "--mode", app.mode, "--db", resolve(s.file)],
      { detached: true, stdio: ["ignore", log, log], windowsHide: true });
    closeSync(log); child.unref();
    return { pid: child.pid };
  };
  const launchBatch = o.launchBatch ?? ((phase, id) => spawnDetached("batch.js", [phase, "--batch", id], `runner-${phase}.log`, join(dataDir ?? "", "batches", id)));
  route("GET", "/api/batches", () => list(s.list("Batch").map((b) => ({ id: b.id, status: b.status, origin: b.origin, issueKeys: b.issueKeys, runIds: b.runIds, createdAt: b.createdAt,
    startedAt: b.startedAt ?? null, endedAt: b.endedAt ?? null, statusReason: b.statusReason ?? null })).reverse()));
  route("POST", "/api/batches", (_, __, b) => app.batches.create({ repositoryId: str(b, "repositoryId"), issueKeys: b.issueKeys, actor: ACTOR, rationale: b.rationale ?? "" }));
  route("GET", "/api/batches/:id", ({ id }) => app.batches.detail(id));
  route("POST", "/api/batches/:id/start", ({ id }) => {
    const bt = runs.must("Batch", id);
    const phase = bt.status === "queued" ? "start" : bt.status === "paused" ? "continue" : null;
    if (!phase) throw new HttpError(409, "conflict", `batch is ${bt.status}`);
    return { accepted: true, phase, batchId: id, ...launchBatch(phase, id) };
  });
  route("POST", "/api/batches/:id/report", ({ id }) => app.batches.generateReport(id));
  route("GET", "/api/batches/:id/report", ({ id }, q) => {
    const r = s.list("MorningReport").filter((m) => m.batchId === id).at(-1);
    if (!r) throw new NotFoundError(`no report for batch ${id}`);
    return q.get("format") === "markdown" ? { __raw: r.markdown, type: "text/markdown; charset=utf-8" } : r;
  });

  route("GET", "/api/review-queue", () => list(runs.reviewQueue()));

  route("GET", "/api/reports", () => list(s.list("MorningReport").map(({ markdown, items, ...r }) => ({ ...r, itemCount: items.length })).reverse()));
  route("GET", "/api/reports/:id", ({ id }, q) => { const r = runs.must("MorningReport", id); return q.get("format") === "markdown" ? { __raw: r.markdown, type: "text/markdown; charset=utf-8" } : r; });
  route("POST", "/api/reports", (_, __, b) => {
    const end = b.periodEnd ?? new Date().toISOString();
    return app.generateMorningReport({ periodStart: b.periodStart ?? new Date(Date.parse(end) - 24 * 3600e3).toISOString(), periodEnd: end });
  });

  async function handle(req, res) {
    const origin = req.headers.origin;
    const cors = origin && allowed.has(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
    const send = (status, body, type = "application/json; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors });
      res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
    };
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "OPTIONS") {
        if (!cors["Access-Control-Allow-Origin"]) throw new HttpError(403, "forbidden_origin", "origin not allowed");
        res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
        return res.end();
      }
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw routes.some((x) => x.re.test(url.pathname)) ? new HttpError(405, "method_not_allowed", "method not allowed") : new HttpError(404, "not_found", "no such endpoint");
      let body = {};
      if (req.method === "POST") {
        if (origin && !allowed.has(origin)) throw new HttpError(403, "forbidden_origin", "origin not allowed");
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "unsupported_media_type", "Content-Type must be application/json");
        body = await readJson(req);
      }
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(r.re.exec(url.pathname)[i + 1])]));
      const out = await r.handler(params, url.searchParams, body);
      if (out && out.__raw !== undefined) return send(200, out.__raw, out.type);
      send(req.method === "POST" && /\/(runs|reports|batches)$/.test(url.pathname) ? 201 : 200, out);
    } catch (e) {
      if (e instanceof SonarError) {
        const [st, msg] = SONAR_HTTP[e.code] ?? [502, "SonarQube request failed"];
        if (e.code === "rate_limited" || e.code === "unavailable") res.setHeader("Retry-After", "30");
        return send(st, { error: { code: `sonar_${e.code}`, message: msg, upstream: "sonarqube" } }); // e.message/details are never sent
      }
      const [status, code] = e instanceof HttpError ? [e.status, e.code] : e instanceof NotFoundError ? [404, e.code] : e instanceof ValidationError ? [400, e.code]
        : e instanceof TransitionError || e instanceof ConflictError ? [409, e.code] : e instanceof GitHubApprovalError ? [403, e.code] : [500, "internal_error"];
      send(status, { error: { code, message: status === 500 ? "internal error" : e.message, ...(e.details ? { details: e.details } : {}), ...(e.problems ? { problems: e.problems } : {}) } });
      if (status === 500) console.error("[nightops] internal error:", e?.stack ?? e);
    }
  }
  return { handle, server: createServer(handle) };
}

function str(b, k) { if (typeof b?.[k] !== "string" || !b[k].trim()) throw new HttpError(400, "bad_request", `${k} is required`); return b[k]; }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, "payload_too_large", "body too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { const t = Buffer.concat(chunks).toString("utf8"); resolve(t ? JSON.parse(t) : {}); } catch { reject(new HttpError(400, "bad_json", "invalid JSON body")); } });
    req.on("error", reject);
  });
}
