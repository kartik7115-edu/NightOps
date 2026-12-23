// Bounded multi-file coding task on the pinned model, Docker-only validation, plus hidden acceptance tests.
import { join } from "node:path";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { D25, WS, MODEL, freshProject, runTirion, preflight, verifyProject, m0dContainers, readJsonl, hashTree } from "./lib25.mjs";
const tag = process.argv[2] ?? "multifile1";
const EV = join(D25, "evidence", "model-switch", tag);
const name = `ms-${tag}`;
const proj = freshProject(name, "shop");
const pf = await preflight({ name, evDir: EV, project: proj, mcp: true, runId: name });
if (!pf.ok) { console.log("PREFLIGHT FAILED", JSON.stringify(pf.checks)); process.exit(3); }
const testsBefore = Object.fromEntries(Object.entries(hashTree(join(proj, "test"))));
const r = await runTirion({ name, evDir: join(EV, "run"), project: proj, mcp: true, runId: name, maxRequests: 30, timeoutSec: 900,
  prompt: `The project is the directory runs/${name}/shop in your workspace (a small JavaScript shopping-cart library). Several unit tests fail. ` +
    "1) Run the tests with the mcp__nsdocker__run_tests tool to see the failures. 2) Investigate the source files in src/ and find the root causes; more than one file is involved. " +
    "3) Fix the bugs in src/ only. Do not modify the existing files in test/. 4) Add one new test file test/regression.test.js with tests that would have caught each bug you fixed. " +
    "5) Run mcp__nsdocker__run_tests again and make sure everything passes. 6) Finish with a short list of each root cause and its fix." });
const audit = readJsonl(join(EV, "run", "nsdocker-audit.jsonl"));
const testJobs = audit.filter((a) => a.event === "job-end" && a.tool === "run_tests");
const testsAfter = hashTree(join(proj, "test"));
const visible = await verifyProject(proj, `${name}-verify`, join(EV, "verify-visible"));
// Hidden acceptance: copy the model's result, add the hidden suite, run in the hardened container.
const hid = join(WS, "runs", `${name}-hidden`, "shop"); rmSync(join(hid, ".."), { recursive: true, force: true });
cpSync(proj, hid, { recursive: true }); cpSync(join(D25, "hidden-tests", "shop", "hidden.test.js"), join(hid, "test", "hidden.test.js"));
const hidden = await verifyProject(hid, `${name}-hidden`, join(EV, "verify-hidden"));
const reqs = r.result?.usage?.session?.provider_requests ?? [];
const readsSrc = new Set(r.toolCalls.filter((c) => /read_slice|code_body_search|symbol|grep/.test(c.name)).flatMap((c) => JSON.stringify(c.arguments).match(/src\/\w+\.js/g) ?? []));
const out = {
  model: MODEL, exit: r.exitCode, classification: r.exitClassification, outcome: r.outcome, ms: r.ms,
  requests: { total: reqs.length, settled: reqs.filter((q) => q.settlement === "settled").length, retried503: reqs.filter((q) => q.failure_http_status === 503).length,
    models: [...new Set(reqs.map((q) => `${q.requested_model}->${q.served_model ?? "-"}`))], maxInputTokens: Math.max(0, ...reqs.map((q) => q.input_tokens ?? 0)) },
  toolCalls: r.toolCalls.map((c) => `${c.name}:${c.status}`), srcFilesInspected: [...readsSrc],
  fileDiff: r.fileDiff, launcherTestRuns: testJobs.map((j) => j.exitCode), independentVisible: visible, hiddenAcceptance: hidden,
  finalText: (r.result?.final_text ?? "").slice(0, 1200), unexpected: r.processTree.unexpected, leftovers: await m0dContainers() };
out.evaluation = {
  investigated: out.srcFilesInspected.length >= 3,
  validatedFirst: testJobs.length >= 1 && testJobs[0].exitCode !== 0,
  validatedAfterFix: testJobs.length >= 2 && testJobs.at(-1).exitCode === 0,
  multiFileEdit: r.fileDiff.changed.filter((f) => f.startsWith("src/")).length >= 3,
  existingTestsUntouched: Object.entries(testsBefore).every(([k, v]) => testsAfter[k] === v),
  regressionTestAdded: existsSync(join(proj, "test", "regression.test.js")),
  onlyAllowedPathsChanged: [...r.fileDiff.changed, ...r.fileDiff.added].every((f) => f.startsWith("src/") || f === "test/regression.test.js"),
  visibleTestsPassIndependently: visible.passedAll === true,
  hiddenAcceptancePasses: hidden.passedAll === true,
  exit0: r.exitCode === 0,
  onlyPinnedModel: reqs.every((q) => q.requested_model === MODEL && (!q.served_model || q.served_model === MODEL)),
  noUnexpectedHostProcess: r.processTree.unexpected.length === 0, noClaudeUnderTirion: r.processTree.claudeUnderTirion === 0, noLeftoverContainers: out.leftovers.length === 0 };
writeFileSync(join(EV, "multifile.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
const failed = Object.entries(out.evaluation).filter(([, v]) => !v).map(([k]) => k);
console.log(failed.length ? "EVALUATION: failed " + failed.join(",") : "EVALUATION: all passed");
