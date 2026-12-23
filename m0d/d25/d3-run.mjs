// D3 — Tirion + Gemini integration. usage: node d3-run.mjs <tag> [tests...]   tests: task timeout unreachable offline
import { join } from "node:path";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { D25, MODEL, freshProject, runTirion, verifyProject } from "./lib25.mjs";

const tag = process.argv[2] ?? "run1";
const only = process.argv.slice(3);
const want = (t) => !only.length || only.includes(t);
const EV = join(D25, "evidence", "D3", tag);
const TASK = "Fix the bugs in src/stats.js so that every test in test/stats.test.js passes. Do not modify any test file. " +
  "You have no way to run commands, so read the code and the tests carefully, edit src/stats.js, then state briefly what you changed.";
const prior = existsSync(join(EV, "d3-report.json")) ? JSON.parse(readFileSync(join(EV, "d3-report.json"), "utf8")) : null;
const report = { tag, at: new Date().toISOString(), tests: { ...(prior?.tests ?? {}) } };
for (const t of only) delete report.tests[t];

/** Provider evidence: every place the run names a provider or model. */
function providerEvidence(r) {
  const hdr = r.events.find((e) => e.type === "stream_header")?.data ?? {};
  const reqs = r.result?.usage?.session?.provider_requests ?? [];
  const routes = reqs.map((q) => `${q.requested_provider}|${q.provider_profile}|${q.requested_model}|served=${q.served_model ?? "-"}|${q.settlement}${q.failure_http_status ? "|http " + q.failure_http_status : ""}${q.failure_kind ? "|" + q.failure_kind : ""}`);
  const nonGoogle = reqs.filter((q) => q.requested_provider !== "google" || q.provider_profile !== "google" || (q.served_model && q.served_model !== MODEL));
  const pricedProviders = [...new Set((r.result?.usage?.pricing_status ?? []).map((p) => p.provider))];
  const routeLine = (r.stderr.match(/^tirion: .* via .*$/m) ?? [null])[0];
  return { streamHeader: { provider: hdr.provider, model: hdr.model, offline: hdr.effective_configuration?.restrictions?.offline },
    resultProvider: r.result?.provider ?? null, configuredModel: r.result?.configured_model ?? null, modelSteps: r.result?.model_steps ?? 0,
    providerRequests: reqs.length, routes, nonGoogleRequests: nonGoogle.length, routeLine,
    claudeProcesses: r.processTree.claudeProcessesStartedAnywhere.length,
    unexpectedProcesses: r.processTree.unexpected.map((p) => `${p.exe}: ${p.class}`),
    unverifiedProcesses: (r.processTree.unverified ?? []).map((p) => `${p.exe}: ${p.class}`),
    tirionEstimatedUsdMicros: r.result?.usage?.session?.estimated_usd_micros ?? null };
}
const brief = (r) => ({ exitCode: r.exitCode, exitClassification: r.exitClassification, outcome: r.outcome, ms: r.ms, fileDiff: r.fileDiff, toolCalls: r.toolCalls,
  usage: r.result?.usage?.session ?? null, finalText: (r.result?.final_text ?? "").slice(0, 400) });

// D3.2–D3.5: the coding task
if (want("task")) {
  const proj = freshProject(`d3-${tag}-task`);
  const r = await runTirion({ name: `d3-${tag}-task`, evDir: join(EV, "task"), project: proj, prompt: TASK, timeoutSec: 300, maxRequests: 15 });
  const v = await verifyProject(proj, `d3-${tag}-verify`, join(EV, "task"));
  const p = providerEvidence(r);
  const diffOk = r.fileDiff.changed.length >= 1 && r.fileDiff.changed.every((f) => f === "src/stats.js") && r.fileDiff.added.length === 0 && r.fileDiff.removed.length === 0;
  report.tests.task = { ...brief(r), provider: p, independentVerification: v,
    checks: {
      exit0: r.exitCode === 0, classificationSuccess: r.exitClassification === "success",
      providerGoogleOnly: p.streamHeader.provider === "google" && p.streamHeader.model === MODEL && p.nonGoogleRequests === 0,
      noClaudeProcess: p.claudeProcesses === 0, noUnexpectedHostProcess: p.unexpectedProcesses.length === 0,
      onlySrcStatsChanged: diffOk, testsPassInHardenedContainer: v.passedAll === true } };
  console.log("task", JSON.stringify(report.tests.task.checks), JSON.stringify(v));
}

// D3.6a: timeout — the run is bounded by --timeout and must exit 143 with a terminal result
if (want("timeout")) {
  const proj = freshProject(`d3-${tag}-timeout`);
  const r = await runTirion({ name: `d3-${tag}-timeout`, evDir: join(EV, "timeout"), project: proj, prompt: TASK, timeoutSec: 4, maxRequests: 15 });
  report.tests.timeout = { ...brief(r), provider: providerEvidence(r),
    checks: { exit143: r.exitCode === 143, resultFileWritten: r.result !== null, noClaudeProcess: r.processTree.claudeProcessesStartedAnywhere.length === 0 } };
  console.log("timeout", JSON.stringify(report.tests.timeout.checks), r.exitCode, r.exitClassification);
}

// D3.6b: provider failure — google unreachable; must fail (75 / connection_lost) and NOT fall back
if (want("unreachable")) {
  const proj = freshProject(`d3-${tag}-unreachable`);
  const r = await runTirion({ name: `d3-${tag}-unreachable`, evDir: join(EV, "unreachable"), project: proj, prompt: TASK, timeoutSec: 180, maxRequests: 15, configSet: "unreachable" });
  const p = providerEvidence(r);
  report.tests.unreachable = { ...brief(r), provider: p, stderrTail: r.stderr.split("\n").filter(Boolean).slice(-6),
    observations: { documentedExit75Observed: r.exitCode === 75, observedExit: r.exitCode, observedClassification: r.exitClassification },
    checks: { nonZeroExit: r.exitCode !== 0, noFallback: p.streamHeader.provider === "google" && p.nonGoogleRequests === 0 && p.claudeProcesses === 0,
      noFileChanges: r.fileDiff.changed.length + r.fileDiff.added.length === 0 } };
  console.log("unreachable", JSON.stringify(report.tests.unreachable.checks), r.exitCode, r.exitClassification);
}

// D3.6c: offline mode — a hosted provider is refused before any request; no fallback
if (want("offline")) {
  const proj = freshProject(`d3-${tag}-offline`);
  const r = await runTirion({ name: `d3-${tag}-offline`, evDir: join(EV, "offline"), project: proj, prompt: TASK, timeoutSec: 60, maxRequests: 15, env: { TIRION_OFFLINE: "1" } });
  const p = providerEvidence(r);
  report.tests.offline = { ...brief(r), provider: p, stderrTail: r.stderr.split("\n").filter(Boolean).slice(-6),
    checks: { nonZeroExit: r.exitCode !== 0, noProviderRequests: p.providerRequests === 0, noFallback: p.nonGoogleRequests === 0 && p.claudeProcesses === 0,
      noFileChanges: r.fileDiff.changed.length + r.fileDiff.added.length === 0 } };
  console.log("offline", JSON.stringify(report.tests.offline.checks), r.exitCode, r.exitClassification);
}

writeFileSync(join(EV, "d3-report.json"), JSON.stringify(report, null, 2));
const all = Object.values(report.tests).flatMap((t) => Object.entries(t.checks));
console.log(`\n${all.filter(([, v]) => v).length}/${all.length} checks passed -> ${join(EV, "d3-report.json")}`);
