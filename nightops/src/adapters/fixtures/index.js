// @ts-check
// FIXTURE / FAKE adapters. Every result they return is marked origin "fixture" and must never be presented as a real execution.
// They exist for tests and for frontend development. Fault injection (tests only) via env: NIGHTOPS_FAKE_TIRION_DELAY_MS,
// NIGHTOPS_FAKE_TIRION_EXIT, NIGHTOPS_FAKE_TEST_FAIL, NIGHTOPS_FAKE_NO_ANALYSIS.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareIssues } from "../sonarqube.js";

export const FIXTURE_FILE = resolve(import.meta.dirname, "..", "..", "..", "fixtures", "sample-repository.json");
export const loadFixture = (file = FIXTURE_FILE) => JSON.parse(readFileSync(file, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SonarFixtureAdapter {
  origin = "fixture";
  constructor(file = FIXTURE_FILE) { this.data = loadFixture(file); }
  async status() { return { status: "UP", version: "fixture" }; }
  async getProject(projectKey) { return { key: projectKey, name: this.data.repository.name, lastAnalysisAt: null, version: null }; }
  async getRule(key) { return { key, name: `fixture rule ${key}`, description: "fixture rule description" }; }
  async listIssues() {
    const t = new Date().toISOString();
    return this.data.issues.map((i) => ({ ...i, repositoryId: this.data.repository.id, origin: "fixture", fetchedAt: t }));
  }
  async findAnalysis(_projectKey, version) {
    return process.env.NIGHTOPS_FAKE_NO_ANALYSIS === "1" ? null : { key: `FX-ANALYSIS-${version.slice(0, 8)}`, date: new Date().toISOString(), projectVersion: version };
  }
  async verifyIssue(_baselineKey, issueKey, { version } = {}) {
    const v = this.data.verification?.[issueKey] ?? { issueResolved: false, newIssues: 0 };
    return { ...v, analysisId: `FX-ANALYSIS-${String(version ?? "").slice(0, 8)}`, projectVersion: version, raw: { fixture: true, issueKey } };
  }
}

/** Fake hardened-docker runner: returns a scripted result. Never starts a container. */
export class FakeDockerAdapter {
  origin = "fixture";
  /** @param {Partial<import("../ports.js").ContainerRunResult>[]} script results returned in order */
  constructor(script = []) { this.script = [...script]; this.calls = []; }
  async runTests(o) {
    this.calls.push(o);
    const fail = process.env.NIGHTOPS_FAKE_TEST_FAIL === "1";
    const s = this.script.shift() ?? {};
    return { container: `fixture-${o.runId}`, exitCode: fail ? 1 : 0, timedOut: false, done: { status: fail ? 1 : 0 }, security: null, hardened: true,
      output: "fixture: no container was started", counts: fail ? { total: 7, passed: 6, failed: 1 } : { total: 7, passed: 7, failed: 0 },
      auditFile: join(o.evDir, "fixture-audit.jsonl"), auditSha256: null, ...s };
  }
}

/** Fake Tirion: applies the fixture patch for the issue (if any) to the working copy. Never spawns Tirion or calls a model. */
export class FakeTirionAdapter {
  origin = "fixture";
  constructor(script = []) { this.script = [...script]; this.calls = []; this.data = loadFixture(); }
  async develop(o) {
    this.calls.push(o);
    const delay = Number(process.env.NIGHTOPS_FAKE_TIRION_DELAY_MS ?? 0);
    if (o.evDir) { mkdirSync(o.evDir, { recursive: true }); writeFileSync(join(o.evDir, "fake-started.json"), JSON.stringify({ at: new Date().toISOString(), pid: process.pid })); }
    if (delay) await sleep(delay);
    const exit = Number(process.env.NIGHTOPS_FAKE_TIRION_EXIT ?? 0);
    const patch = o.issueKey ? this.data.patches?.[o.issueKey] : null;
    if (exit === 0 && patch && o.project && existsSync(join(o.project, patch.file))) {
      const f = join(o.project, patch.file); const src = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
      if (src.includes(patch.search)) writeFileSync(f, src.replace(patch.search, patch.replace));
    }
    if (o.evDir) writeFileSync(join(o.evDir, "result.json"), JSON.stringify({ exit_code: exit, exit_classification: exit === 0 ? "success" : "failure", fixture: true }));
    const s = this.script.shift() ?? {};
    return { exitCode: exit, classification: exit === 0 ? "success" : "failure", finalText: "I fixed the issue and all tests pass.", model: o.model, provider: "fixture",
      providerRequests: 0, toolCalls: [], containerJobs: [], auditFile: null, auditSha256: null, resultFile: o.evDir ? join(o.evDir, "result.json") : null, ...s };
  }
}

export { compareIssues };
