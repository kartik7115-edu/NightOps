// @ts-check
// SonarQube Web API adapter — READ-ONLY (GET requests only; no method creates, publishes or changes anything).
// The token is held in a non-enumerable field, sent only as an Authorization header, and redacted from every error.
// Verification is NEVER inferred from issue retrieval: it needs a completed analysis bound to the tested working tree.
import { redact, registerSecret } from "../config/secrets.js";

export class SonarError extends Error {
  constructor(code, message, details = {}) { super(redact(message)); this.name = "SonarError"; this.code = code; this.details = details; }
}
const IMPACT_SEVERITY = { BLOCKER: "BLOCKER", HIGH: "CRITICAL", MEDIUM: "MAJOR", LOW: "MINOR", INFO: "INFO" };
const QUALITY_TYPE = { RELIABILITY: "BUG", SECURITY: "VULNERABILITY", MAINTAINABILITY: "CODE_SMELL" };
const ISSUE_STATUS = { OPEN: "OPEN", CONFIRMED: "CONFIRMED", REOPENED: "REOPENED", FIXED: "CLOSED", ACCEPTED: "RESOLVED", FALSE_POSITIVE: "RESOLVED", RESOLVED: "RESOLVED", CLOSED: "CLOSED" };
const MAX_RESULTS = 10000; // SonarQube search window; beyond it results would be silently incomplete -> error instead

export class SonarQubeHttpAdapter {
  origin = "live";
  /** @param {{ baseUrl:string, token?:string|null, repositoryId:string, fetchImpl?:typeof fetch, timeoutMs?:number, maxRetries?:number, sleep?:(ms:number)=>Promise<void> }} o */
  constructor(o) {
    const u = new URL(o.baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new SonarError("config", "SonarQube baseUrl must be http(s)");
    this.base = u.origin + u.pathname.replace(/\/$/, "");
    this.repositoryId = o.repositoryId;
    this.fetch = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 15000;
    this.maxRetries = o.maxRetries ?? 3;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    Object.defineProperty(this, "_token", { value: o.token ? registerSecret(o.token) : "", enumerable: false });
  }
  toJSON() { return { implementation: "SonarQubeHttpAdapter", base: this.base, authenticated: !!/** @type {any} */ (this)._token }; }

  /** GET with typed errors. Only rate limiting (429) and 502/503/504 are retried: reads are side-effect free. */
  async get(path, params = {}, { auth = true } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    const headers = { Accept: "application/json" };
    if (auth && /** @type {any} */ (this)._token) headers.Authorization = `Bearer ${/** @type {any} */ (this)._token}`;
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await this.fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(this.timeoutMs) }); }
      catch (e) { throw new SonarError("unavailable", `SonarQube unreachable at ${this.base} (${e?.name === "TimeoutError" ? "timeout" : e?.cause?.code ?? e?.name ?? "network error"})`); }
      if (res.status === 401) throw new SonarError("auth", `SonarQube rejected the credentials (HTTP 401) for GET ${path}`);
      if (res.status === 403) throw new SonarError("forbidden", `SonarQube denied GET ${path} (HTTP 403): the token lacks permission`);
      if (res.status === 404) throw new SonarError("not_found", `SonarQube GET ${path}: not found (HTTP 404)`);
      if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
        if (attempt >= this.maxRetries) throw new SonarError(res.status === 429 ? "rate_limited" : "unavailable", `SonarQube GET ${path}: HTTP ${res.status} after ${attempt + 1} attempts`);
        const ra = Number(res.headers.get("retry-after"));
        await this.sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 500 * 2 ** attempt, 30000));
        continue;
      }
      if (!res.ok) throw new SonarError("http", `SonarQube GET ${path} failed: HTTP ${res.status}`);
      const text = await res.text();
      try { return JSON.parse(text); } catch { throw new SonarError("malformed", `SonarQube GET ${path}: response is not JSON`); }
    }
  }

  async status() {
    const j = await this.get("/api/system/status", {}, { auth: false });
    if (typeof j?.status !== "string") throw new SonarError("malformed", "system/status has no status");
    return { status: j.status, version: j.version ?? null };
  }
  async validateAuth() {
    const j = await this.get("/api/authentication/validate");
    if (j?.valid !== true) throw new SonarError("auth", "SonarQube token is not valid");
    return true;
  }

  async getProject(projectKey) {
    const j = await this.get("/api/components/show", { component: projectKey });
    if (!j?.component?.key) throw new SonarError("malformed", "components/show has no component");
    return { key: j.component.key, name: j.component.name, lastAnalysisAt: j.component.analysisDate ?? null, version: j.component.version ?? null };
  }

  /** Rule metadata for an investigation (name + plain-text description, truncated). */
  async getRule(key) {
    const j = await this.get("/api/rules/show", { key });
    if (!j?.rule?.key) throw new SonarError("malformed", "rules/show has no rule");
    const html = j.rule.descriptionSections?.map((s) => s.content).join("\n") ?? j.rule.htmlDesc ?? "";
    return { key: j.rule.key, name: j.rule.name, description: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1500) };
  }

  /** All unresolved issues of a project (paginated). Errors instead of returning a truncated list. */
  async listIssues(projectKey, { types, severities } = {}) {
    const out = [];
    for (let page = 1; ; page++) {
      const j = await this.get("/api/issues/search", { components: projectKey, resolved: "false", types, severities, ps: 100, p: page, additionalFields: "_all" });
      if (!j || !Array.isArray(j.issues)) throw new SonarError("malformed", "issues/search has no issues array");
      const total = j.paging?.total ?? j.total;
      if (!Number.isInteger(total)) throw new SonarError("malformed", "issues/search has no paging.total");
      if (total > MAX_RESULTS) throw new SonarError("too_many", `project has ${total} unresolved issues; narrow the query (types/severities)`);
      out.push(...j.issues.map((i) => this.mapIssue(i)));
      if (page * 100 >= total || j.issues.length === 0) break;
    }
    return out;
  }

  mapIssue(i) {
    if (typeof i?.key !== "string" || typeof i?.rule !== "string" || typeof i?.component !== "string") throw new SonarError("malformed", "issue without key/rule/component");
    const component = i.component;
    const impact = i.impacts?.[0];
    const status = ISSUE_STATUS[i.issueStatus] ?? ISSUE_STATUS[i.status] ?? "OPEN";
    return {
      key: i.key, repositoryId: this.repositoryId, rule: i.rule, severity: IMPACT_SEVERITY[impact?.severity] ?? i.severity ?? "MAJOR",
      type: i.type ?? QUALITY_TYPE[impact?.softwareQuality] ?? "CODE_SMELL", message: String(i.message ?? ""), component,
      filePath: component.includes(":") ? component.slice(component.indexOf(":") + 1) : component,
      ...(Number.isInteger(i.line) ? { line: i.line } : {}), ...(parseEffort(i.effort) !== undefined ? { effortMinutes: parseEffort(i.effort) } : {}),
      status, tags: Array.isArray(i.tags) ? i.tags : [], origin: "live", fetchedAt: new Date().toISOString(),
    };
  }

  /** Background task (analysis) state. */
  async ceTask(taskId) {
    const j = await this.get("/api/ce/task", { id: taskId });
    if (!j?.task?.status) throw new SonarError("malformed", "ce/task has no task.status");
    return { id: j.task.id, status: j.task.status, analysisId: j.task.analysisId ?? null, componentKey: j.task.componentKey ?? null, submittedAt: j.task.submittedAt ?? null, executedAt: j.task.executedAt ?? null };
  }

  /** The most recent analysis of a project whose projectVersion equals `version` (NightOps binds version = working-tree hash). */
  async findAnalysis(projectKey, version) {
    const j = await this.get("/api/project_analyses/search", { project: projectKey, ps: 100 });
    if (!Array.isArray(j?.analyses)) throw new SonarError("malformed", "project_analyses/search has no analyses array");
    return j.analyses.find((a) => a.projectVersion === version) ?? null;
  }

  /**
   * Compare a target issue (from the baseline project) against the unresolved issues of the analysed run project.
   * Returns the evidence for verification; it does not decide anything by itself.
   */
  async verifyIssue(baselineProjectKey, issueKey, { runProjectKey, version }) {
    const analysis = await this.findAnalysis(runProjectKey, version);
    if (!analysis) throw new SonarError("no_analysis", `no SonarQube analysis of ${runProjectKey} for version ${version}; verification impossible`);
    // issues/search reflects the LATEST analysis: it must be the tested tree, or the comparison would describe other code
    const latest = await this.getProject(runProjectKey);
    if (latest.version !== version) throw new SonarError("stale_analysis", `latest analysis of ${runProjectKey} is version ${latest.version}, not the tested tree ${version}; re-scan the tested working copy`);
    const baseline = await this.listIssues(baselineProjectKey);
    const target = baseline.find((i) => i.key === issueKey);
    if (!target) throw new SonarError("not_found", `issue ${issueKey} is not an unresolved issue of ${baselineProjectKey}`);
    const after = await this.listIssues(runProjectKey);
    return { ...compareIssues(baseline, after, target), analysisId: analysis.key, analysisDate: analysis.date, projectVersion: analysis.projectVersion };
  }
}

/** Signature used to match the same finding across two SonarQube projects (line numbers may move after a fix). */
export const issueSignature = (i) => `${i.rule}|${i.filePath}|${i.message}`;

/** Pure comparison: is the target's finding gone, and did anything new appear? */
export function compareIssues(baseline, after, target) {
  const sig = issueSignature(target);
  const remaining = after.filter((i) => issueSignature(i) === sig);
  const baseCount = new Map(); for (const i of baseline) baseCount.set(issueSignature(i), (baseCount.get(issueSignature(i)) ?? 0) + 1);
  const afterCount = new Map(); for (const i of after) afterCount.set(issueSignature(i), (afterCount.get(issueSignature(i)) ?? 0) + 1);
  const introduced = [...afterCount].filter(([s, n]) => n > (baseCount.get(s) ?? 0)).map(([s, n]) => ({ signature: s, count: n - (baseCount.get(s) ?? 0) }));
  const fixedOthers = [...baseCount].filter(([s, n]) => s !== sig && n > (afterCount.get(s) ?? 0)).map(([s]) => s);
  return {
    issueResolved: remaining.length === 0, newIssues: introduced.reduce((a, x) => a + x.count, 0),
    raw: { target: { key: target.key, signature: sig }, remainingMatches: remaining.map((i) => i.key), introduced, alsoResolved: fixedOthers,
      baselineOpen: baseline.length, afterOpen: after.length, matching: "rule|filePath|message (line-independent)" },
  };
}

function parseEffort(s) {
  if (!s) return undefined;
  const m = /^(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)min)?$/.exec(String(s).trim());
  return m && m[0] ? Number(m[1] ?? 0) * 480 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : undefined;
}
