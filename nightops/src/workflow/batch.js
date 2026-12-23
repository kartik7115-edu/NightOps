// @ts-check
// Batch runner: processes a batch's runs STRICTLY one at a time, each through the unchanged M1-B Omega host (`host.js run`).
// It never executes a stage itself, never resolves or retries anything, and moves to the next run only when the previous one is
// settled (terminal, needs_review or blocked) with nothing live. Anything else pauses the batch for the operator.
//
// usage: node src/workflow/batch.js start|continue --batch <batchId> [--mode fixture|live] [--db <file>]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "../main.js";
import { liveBatchRunners, liveRunProcesses, processTable, slugContainers } from "./procs.js";
import { runSlug } from "./context.js";
import { redact } from "../config/secrets.js";

const { positionals, values: argv } = parseArgs({ allowPositionals: true, options: { batch: { type: "string" }, mode: { type: "string" }, db: { type: "string" } } });
const phase = positionals[0];
const BATCH_ID = argv.batch ?? "";
if (!/^bat_[A-Za-z0-9_-]{6,64}$/.test(BATCH_ID) || !["start", "continue"].includes(phase)) { console.error("usage: batch.js start|continue --batch <batchId>"); process.exit(2); }
const MODE = argv.mode ?? process.env.NIGHTOPS_MODE ?? "fixture";
const DB = resolve(argv.db ?? process.env.NIGHTOPS_DB ?? join(resolve(import.meta.dirname, "..", ".."), "data", `nightops-${MODE}.db`));
const HOST = join(import.meta.dirname, "host.js");
const DIR = join(dirname(DB), "batches", BATCH_ID);
mkdirSync(DIR, { recursive: true });

const app = await build({ mode: MODE, db: DB });
const B = app.batches;
const batch = () => app.runs.must("Batch", BATCH_ID);
const out = (o) => { const line = redact(JSON.stringify({ batchId: BATCH_ID, phase, pid: process.pid, at: new Date().toISOString(), ...o }));
  writeFileSync(join(DIR, "runner.jsonl"), line + "\n", { flag: "a" }); console.log(line); };
const pause = (reason, extra = {}) => { B.event(BATCH_ID, { event: "batch_paused", reason, ...extra }, { status: "paused", statusReason: reason, runnerPid: undefined }); out({ paused: reason, ...extra }); process.exit(10); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ---- admission: one batch runner, no host of any run, correct batch state
const b0 = batch();
if (b0.origin !== MODE) { out({ refused: `batch origin ${b0.origin} != mode ${MODE}` }); process.exit(4); }
if (phase === "start" && b0.status !== "queued") { out({ refused: `batch is ${b0.status}; use continue` }); process.exit(4); }
if (phase === "continue" && !(b0.status === "paused" || (b0.status === "running" && !(b0.runnerPid && alive(b0.runnerPid))))) { out({ refused: `batch is ${b0.status}${b0.runnerPid ? ` (runner ${b0.runnerPid})` : ""}` }); process.exit(4); }
const table = processTable();
const others = [...liveBatchRunners(table), ...liveRunProcesses({}, table)];
if (others.length) { out({ refused: "another batch runner or workflow host is live; NightOps never runs work concurrently", others }); process.exit(4); }
B.event(BATCH_ID, { event: phase === "start" ? "batch_started" : "batch_continued", pid: process.pid },
  { status: "running", runnerPid: process.pid, statusReason: undefined, ...(b0.startedAt ? {} : { startedAt: new Date().toISOString() }) });
out({ started: true, runs: b0.runIds });

for (const runId of batch().runIds) {
  if (B.isSettled(runId)) continue;
  const run = app.runs.must("Run", runId), slug = runSlug(runId);
  if (run.heldByDecisionId) pause(`run ${runId} is on hold; record resume/retry to release it, then batch continue`, { runId });
  if (run.status !== "queued") pause(`run ${runId} is ${run.status} and not settled; reconcile/decide with host.js (inspect, resolve, guarded), then batch continue`, { runId });
  B.event(BATCH_ID, { event: "run_started", runId, issueKey: run.issueKey });
  out({ run: runId, issueKey: run.issueKey });
  const reqFile = join(dirname(DB), "runs", runId, "reanalysis-request.json");
  let announced = false;
  const child = spawn(process.execPath, [HOST, "run", "--run", runId, "--mode", MODE, "--db", DB], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let last = "";
  child.stdout.on("data", (c) => { last += c; last = last.slice(-20000); });
  child.stderr.resume();
  const announce = () => {
    if (!announced && existsSync(reqFile)) {
      announced = true;
      const req = JSON.parse(readFileSync(reqFile, "utf8"));
      B.event(BATCH_ID, { event: "operator_action_required", runId, kind: "sonar_scan", command: req.operatorCommand, projectVersion: req.projectVersion });
      writeFileSync(join(DIR, "operator-action.json"), JSON.stringify({ runId, kind: "sonar_scan", ...req, at: new Date().toISOString() }, null, 2));
      out({ OPERATOR_ACTION_REQUIRED: "sonar_scan", runId, command: req.operatorCommand });
    }
  };
  const watch = setInterval(announce, 1000);
  const code = await new Promise((r) => child.on("exit", (c, s) => r(c ?? s)));
  clearInterval(watch); announce();
  const hostOut = last.trim().split("\n").filter((l) => l.startsWith("{")).at(-1) ?? null;
  // nothing of this run may still be live before the batch moves on
  const live = [...liveRunProcesses({ runId, slug }), ...(MODE === "live" ? slugContainers(slug).filter((c) => c.state === "running" || c.state === "restarting") : [])];
  if (live.length) pause(`run ${runId}: host exited (${code}) but something is still live; wait, then resolve`, { runId, live });
  if (!B.isSettled(runId)) pause(`run ${runId} ended ${app.runs.must("Run", runId).status} (host exit ${code}); reconcile/decide with host.js, then batch continue`, { runId, hostExit: code });
  const r = app.runs.must("Run", runId);
  B.event(BATCH_ID, { event: "run_settled", runId, status: r.status, fixStatus: r.fixStatus, hostExit: code });
  out({ settled: runId, status: r.status, fixStatus: r.fixStatus, host: hostOut ? JSON.parse(hostOut).status ?? null : null });
}
B.event(BATCH_ID, { event: "batch_completed" }, { status: "completed", endedAt: new Date().toISOString(), runnerPid: undefined });
const report = B.generateReport(BATCH_ID);
B.event(BATCH_ID, { event: "report_generated", reportId: report.id });
out({ completed: true, reportId: report.id, summary: { ...report.summary, batchEvents: undefined } });
process.exit(0);
