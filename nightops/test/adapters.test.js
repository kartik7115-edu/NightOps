import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertPort } from "../src/adapters/ports.js";
import { SonarQubeHttpAdapter, compareIssues } from "../src/adapters/sonarqube.js";
import { registerSecret, redact, containsSecret, takeEnvSecret } from "../src/config/secrets.js";
import { HardenedDockerAdapter, isHardened, parseNodeTestCounts, containerEvidence } from "../src/adapters/docker.js";
import { TirionHeadlessAdapter, tirionEvidence, toTirionResult } from "../src/adapters/tirion.js";
import { DryRunGitHubAdapter } from "../src/adapters/github.js";
import { MarkdownReportRenderer } from "../src/adapters/report.js";
import { SonarFixtureAdapter, FakeDockerAdapter, FakeTirionAdapter } from "../src/adapters/fixtures/index.js";
import { M0 } from "../src/adapters/m0.js";
import { Store } from "../src/persistence/db.js";
import { NightOps } from "../src/services/app.js";

const SEC = { user: "1000:1000", networkMode: "none", privileged: false, readonlyRootfs: true, capDrop: ["ALL"], capAdd: null, securityOpt: ["no-new-privileges:true"],
  pidsLimit: 64, memory: 268435456, memorySwap: 268435456, devices: [], mounts: [{ destination: "/ws/in", rw: false }, { destination: "/ws/out", rw: true }] };

test("every adapter satisfies its port and declares its origin", () => {
  const pairs = [["sonar", new SonarQubeHttpAdapter({ baseUrl: "http://127.0.0.1:9", repositoryId: "r" })], ["sonar", new SonarFixtureAdapter()],
    ["docker", new HardenedDockerAdapter()], ["docker", new FakeDockerAdapter()], ["tirion", new TirionHeadlessAdapter()], ["tirion", new FakeTirionAdapter()],
    ["github", new DryRunGitHubAdapter()], ["report", new MarkdownReportRenderer()]];
  for (const [p, a] of pairs) assert.doesNotThrow(() => assertPort(p, a), `${p}/${a.constructor.name}`);
  assert.throws(() => assertPort("docker", { runTests() {} }), /origin/);
  assert.throws(() => assertPort("sonar", { origin: "live", listIssues() {} }), /missing: status, getProject, getRule, findAnalysis, verifyIssue/);
});

test("live mode refuses fixture adapters (except the dry-run GitHub adapter)", () => {
  const base = { sonar: new SonarQubeHttpAdapter({ baseUrl: "http://127.0.0.1:9", repositoryId: "r" }), tirion: new TirionHeadlessAdapter(), docker: new HardenedDockerAdapter(),
    github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() };
  assert.doesNotThrow(() => new NightOps({ store: new Store(":memory:"), mode: "live", adapters: base }));
  assert.throws(() => new NightOps({ store: new Store(":memory:"), mode: "live", adapters: { ...base, docker: new FakeDockerAdapter() } }), /fixture docker/);
  assert.throws(() => new NightOps({ store: new Store(":memory:"), mode: "live", adapters: { ...base, sonar: new SonarFixtureAdapter() } }), /fixture sonar/);
});

const TOKEN = "squ_" + "0123456789abcdef".repeat(2) + "01234567"; // token-shaped test value (not a real credential)
const jsonRes = (status, body, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

test("SonarQube adapter: GET only, bearer token never leaks or serialises, issues mapped, pagination, analysis-bound verification", async () => {
  const seen = [];
  const mk = (i, extra = {}) => ({ key: `K${i}`, rule: "javascript:S6679", message: "Use 'Number.isNaN()'", component: "proj:src/a.js", line: i + 1, effort: "1h 5min",
    issueStatus: "OPEN", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }], tags: ["t"], ...extra });
  const base = Array.from({ length: 130 }, (_, i) => mk(i, i === 0 ? {} : { rule: `javascript:S${1000 + i}`, message: `m${i}` }));
  const after = base.slice(1).map((i) => ({ ...i, component: "proj-run:" + i.component.split(":")[1] })); // K0's finding gone, nothing new
  let runVersion = "tree1";
  const srv = createServer((req, res) => {
    const u = new URL(req.url, "http://x"); seen.push({ method: req.method, path: u.pathname, auth: req.headers.authorization, q: Object.fromEntries(u.searchParams) });
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/api/issues/search") { const all = u.searchParams.get("components") === "proj" ? base : after; const p = Number(u.searchParams.get("p"));
      return res.end(JSON.stringify({ issues: all.slice((p - 1) * 100, p * 100), paging: { total: all.length } })); }
    if (u.pathname === "/api/project_analyses/search") return res.end(JSON.stringify({ analyses: [{ key: "AN-old", projectVersion: "other" }, { key: "AN1", date: "d", projectVersion: "tree1" }] }));
    if (u.pathname === "/api/components/show") { const c = u.searchParams.get("component");
      return res.end(JSON.stringify({ component: { key: c, name: "Proj", analysisDate: "2026-12-21T00:00:00+0000", version: c === "proj" ? "tree0" : c === "proj-run" ? runVersion : "x" } })); }
    if (u.pathname === "/api/rules/show") return res.end(JSON.stringify({ rule: { key: "javascript:S6679", name: "NaN check", descriptionSections: [{ content: "<p>Use <code>Number.isNaN</code></p>" }] } }));
    res.statusCode = 403; res.end("{}");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = new SonarQubeHttpAdapter({ baseUrl: url, token: TOKEN, repositoryId: "repo1" });
    assert.ok(!JSON.stringify(a).includes(TOKEN) && !Object.keys(a).some((k) => String(a[k]).includes(TOKEN)), "token not serialisable or enumerable");
    const list = await a.listIssues("proj");
    assert.equal(list.length, 130, "all pages fetched");
    assert.deepEqual(seen.filter((x) => x.path === "/api/issues/search").map((x) => x.q.p), ["1", "2"]);
    assert.deepEqual({ ...list[0], fetchedAt: "x" }, { key: "K0", repositoryId: "repo1", rule: "javascript:S6679", severity: "MAJOR", type: "CODE_SMELL", message: "Use 'Number.isNaN()'",
      component: "proj:src/a.js", filePath: "src/a.js", line: 1, effortMinutes: 65, status: "OPEN", tags: ["t"], origin: "live", fetchedAt: "x" });
    assert.deepEqual(await a.getRule("javascript:S6679"), { key: "javascript:S6679", name: "NaN check", description: "Use Number.isNaN" });
    assert.equal((await a.getProject("proj")).version, "tree0");
    const v = await a.verifyIssue("proj", "K0", { runProjectKey: "proj-run", version: "tree1" });
    assert.equal(v.issueResolved, true); assert.equal(v.newIssues, 0); assert.equal(v.analysisId, "AN1"); assert.equal(v.projectVersion, "tree1");
    await assert.rejects(a.verifyIssue("proj", "K0", { runProjectKey: "proj-run", version: "untested-tree" }), (e) => e.code === "no_analysis",
      "issues alone never verify: an analysis of the tested tree is required");
    runVersion = "later-scan-of-other-code";
    await assert.rejects(a.verifyIssue("proj", "K0", { runProjectKey: "proj-run", version: "tree1" }), (e) => e.code === "stale_analysis",
      "a later scan of different code makes the issue list unusable for this verification");
    assert.ok(seen.every((x) => x.method === "GET"), "read-only");
    assert.ok(seen.every((x) => x.auth === `Bearer ${TOKEN}`));
    await assert.rejects(a.get("/api/forbidden"), (e) => e.code === "forbidden" && !e.message.includes(TOKEN));
  } finally { srv.close(); }
});

test("SonarQube adapter: unavailable, 401, rate limiting (Retry-After, bounded), 5xx, malformed and truncated responses are typed errors", async () => {
  const calls = [], slept = [];
  const seq = (...responses) => async (u, init) => { calls.push({ u: String(u), init }); const r = responses.shift(); if (r instanceof Error) throw r; return r; };
  const mk = (fetchImpl) => new SonarQubeHttpAdapter({ baseUrl: "http://127.0.0.1:9000", token: TOKEN, repositoryId: "r", fetchImpl, sleep: async (ms) => { slept.push(ms); } });
  const conn = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  await assert.rejects(mk(seq(conn)).status(), (e) => e.code === "unavailable" && /ECONNREFUSED/.test(e.message));
  await assert.rejects(mk(seq(jsonRes(401, {}))).listIssues("p"), (e) => e.code === "auth" && !e.message.includes(TOKEN));
  // 429 with Retry-After is retried, then succeeds
  const ok = await mk(seq(jsonRes(429, {}, { "Retry-After": "2" }), jsonRes(200, { issues: [], paging: { total: 0 } }))).listIssues("p");
  assert.deepEqual(ok, []); assert.deepEqual(slept, [2000]);
  // persistent 429 -> bounded retries then rate_limited
  await assert.rejects(mk(seq(...Array.from({ length: 4 }, () => jsonRes(429, {})))).listIssues("p"), (e) => e.code === "rate_limited");
  await assert.rejects(mk(seq(...Array.from({ length: 4 }, () => jsonRes(503, {})))).status(), (e) => e.code === "unavailable");
  await assert.rejects(mk(seq(jsonRes(500, {}))).status(), (e) => e.code === "http");
  await assert.rejects(mk(seq(jsonRes(200, "<html>proxy login</html>"))).status(), (e) => e.code === "malformed");
  await assert.rejects(mk(seq(jsonRes(200, { issues: [] }))).listIssues("p"), (e) => e.code === "malformed" && /paging/.test(e.message));
  await assert.rejects(mk(seq(jsonRes(200, { issues: [{ key: 1 }], paging: { total: 1 } }))).listIssues("p"), (e) => e.code === "malformed");
  await assert.rejects(mk(seq(jsonRes(200, { issues: [], paging: { total: 20000 } }))).listIssues("p"), (e) => e.code === "too_many");
  await assert.rejects(mk(seq(jsonRes(200, {}))).findAnalysis("p", "v"), (e) => e.code === "malformed");
  assert.ok(calls.every((c) => c.init.method === "GET"));
  assert.throws(() => new SonarQubeHttpAdapter({ baseUrl: "file:///etc/passwd", repositoryId: "r" }), (e) => e.code === "config");
});

test("compareIssues: line-independent match, introduced issues counted, unrelated fixes reported", () => {
  const i = (key, rule, filePath, message) => ({ key, rule, filePath, message });
  const base = [i("A", "r1", "f.js", "m1"), i("B", "r2", "f.js", "m2"), i("C", "r3", "g.js", "m3")];
  assert.deepEqual(compareIssues(base, [i("x", "r2", "f.js", "m2"), i("y", "r3", "g.js", "m3")], base[0]).issueResolved, true);
  const still = compareIssues(base, [i("x", "r1", "f.js", "m1"), i("y", "r2", "f.js", "m2")], base[0]);
  assert.equal(still.issueResolved, false); assert.deepEqual(still.raw.remainingMatches, ["x"]); assert.deepEqual(still.raw.alsoResolved, ["r3|g.js|m3"]);
  const worse = compareIssues(base, [i("x", "r2", "f.js", "m2"), i("y", "r3", "g.js", "m3"), i("z", "r9", "f.js", "new")], base[0]);
  assert.equal(worse.issueResolved, true); assert.equal(worse.newIssues, 1);
});

test("secrets: redaction of registered values and token-shaped strings; env secrets are removed from process.env", () => {
  registerSecret("my-admin-password-xyz");
  assert.equal(redact("pw=my-admin-password-xyz tok=" + TOKEN), "pw=[REDACTED] tok=[REDACTED]");
  assert.equal(containsSecret({ a: TOKEN }), true); assert.equal(containsSecret({ a: "harmless" }), false);
  process.env.NIGHTOPS_TEST_SECRET = "value-for-test-12345";
  assert.equal(takeEnvSecret("NIGHTOPS_TEST_SECRET"), "value-for-test-12345");
  assert.equal(process.env.NIGHTOPS_TEST_SECRET, undefined, "not inherited by child processes");
  assert.equal(redact("value-for-test-12345"), "[REDACTED]");
});

test("fixture/live separation: fixture issues are origin fixture and cannot enter a live repository; live never falls back", async () => {
  const live = new NightOps({ store: new Store(":memory:"), mode: "live", adapters: { sonar: Object.assign(new SonarFixtureAdapter(), { origin: "live" }), tirion: new TirionHeadlessAdapter(),
    docker: new HardenedDockerAdapter(), github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() } });
  live.addRepository({ id: "repo_live", name: "s", provider: "local", defaultBranch: "main", sonarProjectKey: "k", language: "javascript", origin: "live", codeProvenance: "fixture-sample", createdAt: "2026-12-21T00:00:00.000Z" });
  await assert.rejects(live.syncIssues("repo_live"), /issue origin fixture does not match repository origin live/);
  assert.throws(() => live.addRepository({ id: "repo_fx", name: "s", provider: "local", defaultBranch: "main", language: "javascript", origin: "fixture", createdAt: "2026-12-21T00:00:00.000Z" }), /does not match server mode/);
  // a live SonarQube outage is an error, not a silent switch to fixture data
  const down = new NightOps({ store: new Store(":memory:"), mode: "live", adapters: { sonar: new SonarQubeHttpAdapter({ baseUrl: "http://127.0.0.1:9", repositoryId: "repo_live",
    fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); } }),
    tirion: new TirionHeadlessAdapter(), docker: new HardenedDockerAdapter(), github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() } });
  down.addRepository({ id: "repo_live", name: "s", provider: "local", defaultBranch: "main", sonarProjectKey: "k", language: "javascript", origin: "live", createdAt: "2026-12-21T00:00:00.000Z" });
  await assert.rejects(down.syncIssues("repo_live"), (e) => e.code === "unavailable");
  assert.equal(down.store.list("SonarIssue").length, 0);
});

test("Docker adapter refuses paths outside the launcher boundary without spawning anything", async () => {
  const harness = { mcpClient: () => { throw new Error("must not spawn"); } };
  const a = new HardenedDockerAdapter({ harness });
  await assert.rejects(a.runTests({ project: "C:\\Windows", runId: "x", evDir: join(M0.D25, "ws", "e") }), /launcher boundary/);
  await assert.rejects(a.runTests({ project: join(M0.D25, "ws", "p"), runId: "x", evDir: tmpdir() }), /launcher boundary/);
  await assert.rejects(a.runTests({ project: join(M0.D25, "ws", "p"), runId: "Bad Id; rm", evDir: join(M0.D25, "ws", "e") }), /runId/);
});

test("Docker adapter maps launcher audit + MCP result into container evidence (fake harness)", async () => {
  const evDir = join(M0.D25, "ws", "nightops-unit-" + process.pid); // path inside the boundary; nothing is executed
  const harness = { mcpClient: (env) => ({
    rpc: async (method) => {
      if (method !== "tools/call") return {};
      const { mkdirSync, appendFileSync } = await import("node:fs"); mkdirSync(evDir, { recursive: true });
      appendFileSync(env.NSD_LOG, JSON.stringify({ event: "job-start", container: "nsd-x-001" }) + "\n" + JSON.stringify({ event: "job-end", container: "nsd-x-001", exitCode: 0, timedOut: false, done: { status: 0 }, security: SEC }) + "\n");
      return { result: { isError: false, content: [{ type: "text", text: "exit 0 in container nsd-x-001\nℹ tests 5\nℹ pass 5\nℹ fail 0" }] } };
    }, stop: async () => {} }) };
  try {
    const r = await new HardenedDockerAdapter({ harness }).runTests({ project: join(M0.D25, "template", "stats"), runId: "nightops-unit", evDir });
    assert.equal(r.container, "nsd-x-001"); assert.equal(r.hardened, true); assert.deepEqual(r.counts, { total: 5, passed: 5, failed: 0 }); assert.match(r.auditSha256, /^[0-9a-f]{64}$/);
    const e = containerEvidence(r, { attemptId: "att1" });
    assert.equal(e.kind, "container_execution"); assert.equal(e.payload.hardened, true);
  } finally { rmSync(evDir, { recursive: true, force: true }); }
});

test("isHardened rejects any weakened setting; node:test counts parsed", () => {
  assert.equal(isHardened(SEC), true);
  for (const weaken of [{ networkMode: "bridge" }, { user: "0:0" }, { privileged: true }, { readonlyRootfs: false }, { capDrop: [] }, { capAdd: ["NET_ADMIN"] },
    { securityOpt: [] }, { pidsLimit: 0 }, { memory: 0 }, { mounts: [...SEC.mounts, { destination: "/host", rw: true }] }])
    assert.equal(isHardened({ ...SEC, ...weaken }), false, JSON.stringify(weaken));
  assert.equal(isHardened(null), false);
  assert.deepEqual(parseNodeTestCounts("# tests 4\n# pass 3\n# fail 1"), { total: 4, passed: 3, failed: 1 });
  assert.equal(parseNodeTestCounts("All 4 tests pass!"), null, "free text is not a test result");
});

test("Tirion adapter: pinned model (no automatic fallback), preflight fails closed, claims separated from observations", async () => {
  let ran = false;
  const harness = { MODEL: "gemini-3.5-flash-lite", preflight: async () => ({ ok: false, checks: { shellDenied: false, exit0: true } }), runTirion: async () => { ran = true; } };
  const a = new TirionHeadlessAdapter({ harness });
  const o = { name: "n", project: "p", prompt: "x", evDir: "e", sessionId: "s" };
  await assert.rejects(a.develop({ ...o, model: "gemini-3.1-flash-lite" }), /never automatic/);
  await assert.rejects(a.develop({ ...o, model: "gpt-x" }), /not approved/);
  await assert.rejects(a.develop({ ...o, model: "gemini-3.5-flash-lite" }), /preflight failed.*shellDenied/);
  assert.equal(ran, false, "no model run after a failed preflight");

  const dir = mkdtempSync(join(tmpdir(), "nightops-t-"));
  try {
    writeFileSync(join(dir, "nsdocker-audit.jsonl"), JSON.stringify({ event: "job-end", container: "nsd-a-001", exitCode: 0, done: { status: 0 }, security: SEC }) + "\n");
    const t = toTirionResult({ exitCode: 0, exitClassification: "success", finalText: "All tests pass, issue fixed!", toolCalls: [{ name: "mcp__nsdocker__run_tests", status: "Success" }],
      events: [{ type: "stream_header", data: { provider: "google", model: "gemini-3.5-flash-lite" } }], result: { usage: { session: { provider_requests: [{}, {}] } } } }, dir);
    assert.equal(t.providerRequests, 2); assert.equal(t.model, "gemini-3.5-flash-lite");
    const [claim, container] = tirionEvidence(t, { attemptId: "a1" });
    assert.equal(claim.kind, "ai_claim"); assert.match(claim.summary, /unverified/);
    assert.equal(container.kind, "container_execution"); assert.equal(container.payload.hardened, true);
    assert.ok(!("passedAll" in claim.payload), "model text carries no test verdict");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("GitHub dry-run: refuses without an approval for this exact PR; never creates anything", async () => {
  const gh = new DryRunGitHubAdapter({ owner: "o", repo: "r" });
  const pr = { id: "pr1", runId: "run1", status: "approved_for_creation", title: "t", body: "b", branch: "nightops/x", baseBranch: "main" };
  const approval = { decision: "approve", subjectType: "pr", subjectId: "pr1", runId: "run1" };
  await assert.rejects(gh.createPullRequest(pr, undefined), /requires a human 'approve'/);
  await assert.rejects(gh.createPullRequest(pr, { ...approval, subjectId: "pr2" }), /requires/);
  await assert.rejects(gh.createPullRequest(pr, { ...approval, decision: "retry" }), /requires/);
  await assert.rejects(gh.createPullRequest({ ...pr, status: "proposed" }, approval), /not approved_for_creation/);
  const r = await gh.createPullRequest(pr, approval);
  assert.equal(r.created, false); assert.equal(r.dryRun, true); assert.equal(r.request.body.draft, true);
});
