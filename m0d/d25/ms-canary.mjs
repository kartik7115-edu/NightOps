// Model-switch canary: preflight (no model), then one small real run on the pinned model with tool calls.
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { D25, MODEL, freshProject, runTirion, preflight, m0dContainers, readJsonl } from "./lib25.mjs";
const tag = process.argv[2] ?? "canary1";
const EV = join(D25, "evidence", "model-switch", tag);
const name = `ms-${tag}`;
const proj = freshProject(name);
const pf = await preflight({ name, evDir: EV, project: proj, mcp: true, runId: name });
if (!pf.ok) { console.log("PREFLIGHT FAILED", JSON.stringify(pf.checks)); writeFileSync(join(EV, "canary.json"), JSON.stringify({ preflight: pf }, null, 2)); process.exit(3); }
const r = await runTirion({ name, evDir: join(EV, "run"), project: proj, mcp: true, runId: name, maxRequests: 5, timeoutSec: 300,
  prompt: `The project is the directory runs/${name}/stats in your workspace. Read src/stats.js, then call the mcp__nsdocker__run_tests tool exactly once and report the pass and fail counts. Do not modify any files.` });
const reqs = r.result?.usage?.session?.provider_requests ?? [];
const hdr = r.events.find((e) => e.type === "stream_header")?.data ?? {};
const audit = readJsonl(join(EV, "run", "nsdocker-audit.jsonl"));
const out = {
  exit: r.exitCode, classification: r.exitClassification, ms: r.ms,
  header: `${hdr.provider}/${hdr.model}`, requests: reqs.map((q) => ({ provider: q.requested_provider, profile: q.provider_profile, requested: q.requested_model, served: q.served_model, settlement: q.settlement, http: q.failure_http_status ?? null, in: q.input_tokens, out: q.output_tokens })),
  toolCalls: r.toolCalls.map((c) => `${c.name}:${c.status}`), warnings: r.otherSignals.filter((s) => s.type === "warning").map((s) => s.data),
  launcherJobs: audit.filter((a) => a.event === "job-end").map((a) => ({ c: a.container, exit: a.exitCode })),
  leftovers: await m0dContainers(), unexpected: r.processTree.unexpected, claudeUnderTirion: r.processTree.claudeUnderTirion,
  fileDiff: r.fileDiff, finalText: (r.result?.final_text ?? "").slice(0, 300), stderrTail: r.stderr.split("\n").filter((l) => l && !/shell-escape|^\s{5,}|local config/.test(l)).slice(-4) };
out.checks = {
  authOk: !reqs.some((q) => q.failure_http_status === 401 || q.failure_http_status === 403) && reqs.some((q) => q.settlement === "settled"),
  exactModelRequested: reqs.length > 0 && reqs.every((q) => q.requested_model === MODEL), servedModelMatches: reqs.filter((q) => q.served_model).every((q) => q.served_model === MODEL),
  noHydrogen: !JSON.stringify(reqs).includes("hydrogen"), googleOnly: reqs.every((q) => q.requested_provider === "google" && q.provider_profile === "google"),
  generationSucceeded: r.exitCode === 0 && r.exitClassification === "success",
  readToolWorked: r.toolCalls.some((c) => /read_slice|list_dir|tree_view/.test(c.name) && /success/i.test(c.status)),
  launcherToolCalled: r.toolCalls.some((c) => c.name === "mcp__nsdocker__run_tests") && audit.some((a) => a.event === "job-end"),
  noFileChanges: !r.fileDiff.changed.length && !r.fileDiff.added.length, noUnexpectedHostProcess: r.processTree.unexpected.length === 0,
  noClaudeUnderTirion: r.processTree.claudeUnderTirion === 0, noLeftoverContainers: out.leftovers.length === 0 };
writeFileSync(join(EV, "canary.json"), JSON.stringify({ model: MODEL, preflight: pf.checks, ...out }, null, 2));
console.log(JSON.stringify(out, null, 1));
const failed = Object.entries(out.checks).filter(([, v]) => !v).map(([k]) => k);
console.log(failed.length ? "CANARY FAILED: " + failed.join(",") : "CANARY PASSED " + Object.keys(out.checks).length + "/" + Object.keys(out.checks).length);
process.exit(failed.length ? 1 : 0);
