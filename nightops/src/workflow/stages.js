// @ts-check
// The NightOps crew stages. Each stage is executed as one Omega tool step (see host.js). Stages never write state directly:
// every change goes through the RunService with the evidence that justifies it. Model output is recorded as ai_claim only.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { S, FIX } from "../domain/states.js";
import { containerEvidence } from "../adapters/docker.js";
import { tirionEvidence } from "../adapters/tirion.js";
import { fileHashes, diffHashes, treeHash } from "../util/treehash.js";
import { newId, now } from "../persistence/db.js";

export class StageStop extends Error {
  /** A stage ended the run's progress deliberately (already recorded in the RunService). */
  constructor(message, outcome) { super(message); this.name = "StageStop"; this.outcome = outcome; }
}

/**
 * @param {{ app: import("../services/app.js").NightOps, runId:string, actor:string, paths: ReturnType<typeof import("./context.js").runPaths>,
 *   continuation?: { decisionId:string, evidenceId:string, decision:string } | null, reanalysisWaitSec?: number, pollMs?: number }} ctx
 */
export function createStages(ctx) {
  const { app, runId, actor, paths } = ctx;
  const R = app.runs, store = app.store;
  const run = () => R.must("Run", runId);
  const repo = () => R.must("Repository", run().repositoryId);
  const issue = () => R.must("SonarIssue", run().issueKey);
  const stage = (kind) => store.list("RunStage", { runId }).find((s) => s.kind === kind);
  const obs = (subjectType, subjectId, summary, payload = {}) =>
    R.addEvidence(runId, { subjectType, subjectId, kind: "system_observation", source: "nightops.workflow", summary, payload, recordedBy: actor }).id;
  const latest = (kind, pred = () => true) => store.evidenceFor({ runId }).filter((e) => e.kind === kind && pred(e)).at(-1) ?? null;

  /** Move a stage to running (from queued; or from failed/blocked only with the human decision that authorised the continuation). */
  function begin(kind) {
    let st = stage(kind);
    const c = ctx.continuation;
    if (st.status === S.BLOCKED && c) st = R.transition("stage", st.id, S.QUEUED, [c.evidenceId], actor);
    if (st.status === S.FAILED && c?.decision === "retry") return R.transition("stage", st.id, S.RUNNING, [c.evidenceId], actor);
    if (st.status === S.QUEUED) return R.transition("stage", st.id, S.RUNNING, [obs("stage", st.id, `${kind} stage started`, { hostPid: process.pid })], actor);
    if (st.status === S.RUNNING) return st;
    throw new Error(`stage ${kind} is ${st.status}; it cannot start without a matching human decision`);
  }
  /** Stop the run: stage + run move to an outcome citing evidence, then the Omega step fails. */
  function stop(kind, runTo, reason, evidenceIds, stageTo = S.FAILED) {
    const st = stage(kind);
    if (st.status === S.RUNNING) R.transition("stage", st.id, stageTo, evidenceIds, actor);
    if (run().status === S.RUNNING) R.transition("run", runId, runTo, evidenceIds, actor, reason);
    throw new StageStop(reason, runTo);
  }

  // ---------------------------------------------------------------- 1. investigate (deterministic, no model)
  async function investigate() {
    if (run().status === S.QUEUED) R.transition("run", runId, S.RUNNING, [obs("run", runId, "workflow started", { hostPid: process.pid, slug: paths.slug })], actor);
    const st = begin("investigate");
    const r = repo(), i = issue();
    if (!existsSync(paths.workDir)) {
      if (!paths.sourceDir || !existsSync(paths.sourceDir)) stop("investigate", S.BLOCKED, "repository source is not available locally", [obs("stage", st.id, "source missing", { sourcePath: r.sourcePath ?? null })]);
      mkdirSync(paths.workRoot, { recursive: true });
      cpSync(paths.sourceDir, paths.workDir, { recursive: true, filter: (p) => !/[\\/](node_modules|\.git|\.scannerwork)([\\/]|$)/.test(p) });
      rmSync(paths.baseDir, { recursive: true, force: true });
      cpSync(paths.workDir, paths.baseDir, { recursive: true });
    }
    const baseTree = treeHash(paths.baseDir);
    if (r.origin === "live") {
      // live issues are only meaningful for the exact code SonarQube analysed: the baseline analysis version must equal this tree
      const p = await app.adapters.sonar.getProject(r.sonarProjectKey);
      if (p.version !== baseTree) stop("investigate", S.BLOCKED, "SonarQube baseline analysis does not match the repository code; re-analyse the baseline first",
        [obs("stage", st.id, "baseline mismatch", { baselineVersion: p.version, codeTreeHash: baseTree })]);
    }
    const rule = await app.adapters.sonar.getRule(i.rule);
    const lines = readFileSync(join(paths.workDir, i.filePath), "utf8").split(/\r?\n/);
    const at = (i.line ?? 1) - 1;
    const snippet = lines.slice(Math.max(0, at - 3), at + 4).map((l, k) => `${Math.max(0, at - 3) + k + 1}: ${l}`).join("\n");
    const ev = obs("stage", st.id, `investigated ${i.key} (${i.rule}) from SonarQube data and source`, { issue: { key: i.key, rule: i.rule, message: i.message, filePath: i.filePath, line: i.line ?? null, origin: i.origin },
      rule: { name: rule.name, description: rule.description }, snippet, baseTreeHash: baseTree, workspace: paths.workspaceRel });
    const inv = store.insert("Investigation", { id: newId("inv"), runId, issueKey: i.key, summary: `${rule.name}: ${i.message} (${i.filePath}:${i.line ?? "?"})`,
      rootCause: rule.description.slice(0, 400), affectedFiles: [i.filePath], risk: i.severity === "BLOCKER" || i.severity === "CRITICAL" ? "high" : i.severity === "MAJOR" ? "medium" : "low",
      method: "deterministic", evidenceId: ev, createdAt: now() });
    R.transition("stage", st.id, S.SUCCEEDED, [ev], actor);
    return { investigationId: inv.id, baseTreeHash: baseTree };
  }

  // ---------------------------------------------------------------- 2. plan (deterministic, no free-form commands)
  async function plan() {
    const st = begin("plan");
    const inv = store.list("Investigation", { runId }).at(-1);
    const p = store.insert("ExecutionPlan", { id: newId("pln"), runId, investigationId: inv.id, allowedFiles: inv.affectedFiles, testTool: "run_tests", createdAt: now(),
      steps: [{ order: 1, description: `Edit only ${inv.affectedFiles.join(", ")} to resolve ${inv.issueKey}`, stage: "develop" },
        { order: 2, description: "Run the project's tests in the hardened container (run_tests, no arguments)", stage: "test" },
        { order: 3, description: "Re-analyse the tested working copy with SonarQube and compare issues", stage: "verify" },
        { order: 4, description: "Prepare a dry-run pull request proposal for human review", stage: "pull_request" }] });
    R.transition("stage", st.id, S.SUCCEEDED, [obs("stage", st.id, "execution plan created", { planId: p.id, allowedFiles: p.allowedFiles })], actor);
    return { planId: p.id };
  }

  // ---------------------------------------------------------------- 3. develop (Tirion via the frozen M0 flag set)
  function prompt() {
    const i = issue(), p = store.list("ExecutionPlan", { runId }).at(-1);
    return `The project is the directory ${paths.workspaceRel} in your workspace. SonarQube reported this issue in ${i.filePath} at line ${i.line ?? "?"}: ` +
      `rule ${i.rule}, message: "${i.message}". Fix ONLY this issue, editing ONLY ${p.allowedFiles.join(", ")}. Keep behaviour unchanged. ` +
      "Do not modify, add or delete any other file (in particular, no test files). Then run the tests with the mcp__nsdocker__run_tests tool and report the result.";
  }

  /** Idempotent: record the observed change of the working copy and advance the fix (safe to call again after a replay). */
  function finalizeDevelop(attemptId) {
    const st = stage("develop");
    if (st.status === S.SUCCEEDED && run().fixStatus !== FIX.NONE) return;
    const d = diffHashes(fileHashes(paths.baseDir), fileHashes(paths.workDir));
    const changed = [...d.added, ...d.removed, ...d.changed];
    const allowed = new Set(store.list("ExecutionPlan", { runId }).at(-1).allowedFiles);
    const violations = changed.filter((f) => !allowed.has(f) || /(^|\/)test\//.test(f) || /\.test\.[cm]?js$/.test(f));
    const ev = latest("system_observation", (e) => e.subjectId === attemptId && e.payload?.event === "observed_diff")?.id
      ?? obs("attempt", attemptId, `observed working-copy change: ${changed.length} file(s)`, { event: "observed_diff", changedFiles: changed, ...d, violations, patch: patchOf(d.changed) });
    if (violations.length) stop("develop", S.FAILED, `developer changed files outside the plan: ${violations.join(", ")}`, [ev]);
    if (!changed.length) stop("develop", S.FAILED, "developer run produced no change", [ev]);
    if (run().fixStatus === FIX.NONE) R.advanceFix(runId, FIX.GENERATED, [ev], actor);
    if (stage("develop").status === S.RUNNING) R.transition("stage", st.id, S.SUCCEEDED, [ev], actor);
  }
  function patchOf(files) {
    return files.map((f) => {
      const a = readFileSync(join(paths.baseDir, f), "utf8").split(/\r?\n/), b = readFileSync(join(paths.workDir, f), "utf8").split(/\r?\n/);
      let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
      let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
      return `--- a/${f}\n+++ b/${f}\n@@ -${s + 1},${a.length - s - e} +${s + 1},${b.length - s - e} @@\n` +
        [...a.slice(s, a.length - e).map((l) => `-${l}`), ...b.slice(s, b.length - e).map((l) => `+${l}`)].join("\n");
    }).join("\n").slice(0, 20000);
  }

  async function develop() {
    const st = begin("develop");
    const prior = store.list("ExecutionAttempt", { runId }).filter((a) => a.stageId === st.id);
    // an attempt that reconciliation proved successful is never re-executed (replay = record, not re-run)
    if (prior.at(-1)?.status === S.SUCCEEDED) { finalizeDevelop(prior.at(-1).id); return { attemptId: prior.at(-1).id, replayed: true }; }
    const retry = prior.length ? ctx.continuation : null;
    const att = R.createAttempt(runId, st.id, "tirion", retry ? { retryDecisionId: retry.decisionId } : {});
    if (att.attemptNo > 1) {
      // a retry never builds on an earlier attempt's leftovers: record them, then reset the working copy to the pristine base
      const d = diffHashes(fileHashes(paths.baseDir), fileHashes(paths.workDir));
      obs("attempt", att.id, "previous attempt leftovers discarded before retry", { event: "reset_before_retry", ...d });
      rmSync(paths.workDir, { recursive: true, force: true }); cpSync(paths.baseDir, paths.workDir, { recursive: true });
    }
    const name = `${paths.slug}-a${att.attemptNo}`, evDir = join(paths.stateDir, `tirion-a${att.attemptNo}`);
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(join(paths.stateDir, `attempt-${att.id}.json`), JSON.stringify({ attemptId: att.id, executor: "tirion", launcherRun: name, evDir, hostPid: process.pid, at: now() }));
    R.transition("attempt", att.id, S.RUNNING, [obs("attempt", att.id, "Tirion developer run launched", { sessionId: name, evDir, hostPid: process.pid, model: run().model })], actor);
    let t;
    try { t = await app.adapters.tirion.develop({ name, project: paths.workDir, prompt: prompt(), evDir, sessionId: name, model: run().model, issueKey: run().issueKey }); }
    catch (e) { // e.g. preflight failed closed, model not pinned: nothing was executed by the model
      const ev = obs("attempt", att.id, `developer run could not start: ${String(e.message).slice(0, 300)}`, { event: "adapter_error", error: String(e.message).slice(0, 1000) });
      R.transition("attempt", att.id, S.FAILED, [ev], actor);
      stop("develop", S.BLOCKED, "developer run could not start (fail closed)", [ev]);
    }
    for (const e of tirionEvidence(t, { attemptId: att.id })) R.addEvidence(runId, { ...e, recordedBy: actor });
    R.noteContainers(att.id, t.containerJobs.map((j) => j.container));
    const exitEv = obs("attempt", att.id, `Tirion process exited ${t.exitCode} (${t.classification})`, { processExit: t.exitCode, classification: t.classification,
      providerRequests: t.providerRequests, model: t.model, resultFile: t.resultFile });
    if (t.exitCode !== 0) {
      R.transition("attempt", att.id, S.FAILED, [exitEv], actor);
      stop("develop", S.BLOCKED, `developer run ended ${t.classification} (exit ${t.exitCode}); a human may retry or reject`, [exitEv]);
    }
    R.transition("attempt", att.id, S.SUCCEEDED, [exitEv], actor);
    finalizeDevelop(att.id);
    return { attemptId: att.id, exitCode: t.exitCode };
  }

  // ---------------------------------------------------------------- 4+5. test in the hardened container, collect evidence
  async function test() {
    const devAtt = store.list("ExecutionAttempt", { runId }).filter((a) => a.stageId === stage("develop").id).at(-1);
    if (devAtt?.status === S.SUCCEEDED) finalizeDevelop(devAtt.id); // completes post-processing if a replay skipped it
    if (run().fixStatus === FIX.NONE) throw new Error("no generated fix to test");
    const st = begin("test");
    const prior = store.list("ExecutionAttempt", { runId }).filter((a) => a.stageId === st.id);
    const att = R.createAttempt(runId, st.id, "hardened_docker", prior.length && ctx.continuation ? { retryDecisionId: ctx.continuation.decisionId } : {});
    const name = `${paths.slug}-t${att.attemptNo}`, evDir = join(paths.stateDir, `test-${att.attemptNo}`);
    writeFileSync(join(paths.stateDir, `attempt-${att.id}.json`), JSON.stringify({ attemptId: att.id, executor: "hardened_docker", launcherRun: name, evDir, hostPid: process.pid, at: now() }));
    const tree = treeHash(paths.workDir);
    R.transition("attempt", att.id, S.RUNNING, [obs("attempt", att.id, "hardened test container requested", { launcherRun: name, treeHash: tree })], actor);
    let r;
    try { r = await app.adapters.docker.runTests({ project: paths.workDir, runId: name, evDir }); }
    catch (e) {
      const ev = obs("attempt", att.id, `hardened test run failed to start: ${String(e.message).slice(0, 300)}`, { event: "adapter_error", error: String(e.message).slice(0, 1000) });
      R.transition("attempt", att.id, S.FAILED, [ev], actor);
      stop("test", S.BLOCKED, "hardened test run could not complete (fail closed)", [ev]);
    }
    const draft = containerEvidence(r, { attemptId: att.id });
    const ce = R.addEvidence(runId, { ...draft, payload: { ...draft.payload, treeHash: tree }, recordedBy: actor });
    R.noteContainers(att.id, r.container ? [r.container] : []);
    R.transition("attempt", att.id, r.exitCode === 0 ? S.SUCCEEDED : S.FAILED, [ce.id], actor);
    if (!r.hardened) stop("test", S.FAILED, "test container did not pass the M0 hardening check", [ce.id]);
    const { evidence: te, testResult } = R.recordTestResult(runId, att.id, ce.id, r.counts, actor);
    if (!testResult.passedAll) stop("test", S.FAILED, `tests failed in the hardened container (${r.counts.failed}/${r.counts.total})`, [te.id]);
    R.advanceFix(runId, FIX.TESTS_PASSED, [te.id], actor);
    R.transition("stage", st.id, S.SUCCEEDED, [ce.id], actor);
    return { treeHash: tree, passed: r.counts.passed, total: r.counts.total };
  }

  // ---------------------------------------------------------------- 6. coordinate a genuine SonarQube re-analysis (read-only wait)
  const testedTree = () => store.evidenceFor({ runId }).filter((e) => e.kind === "container_execution" && e.payload?.treeHash).at(-1)?.payload.treeHash;
  async function reanalysis() {
    const st = begin("verify");
    const tree = testedTree();
    if (!tree || treeHash(paths.workDir) !== tree) stop("verify", S.FAILED, "working copy changed after the tested state; verification would not refer to tested code",
      [obs("stage", st.id, "tree mismatch", { tested: tree ?? null, current: treeHash(paths.workDir) })]);
    const request = { projectDir: paths.workDir, projectKey: paths.runProjectKey, projectVersion: tree,
      operatorCommand: `node nightops/scripts/sonar-local.mjs analyze "${paths.workDir}" ${paths.runProjectKey}` };
    mkdirSync(paths.runDir, { recursive: true });
    writeFileSync(join(paths.runDir, "reanalysis-request.json"), JSON.stringify(request, null, 2));
    if (!latest("system_observation", (e) => e.payload?.event === "reanalysis_requested" && e.payload?.projectVersion === tree))
      obs("stage", st.id, "SonarQube re-analysis of the tested working copy requested", { event: "reanalysis_requested", ...request });
    const deadline = Date.now() + (ctx.reanalysisWaitSec ?? 1800) * 1000;
    let analysis = null;
    for (;;) {
      analysis = await app.adapters.sonar.findAnalysis(paths.runProjectKey, tree).catch((e) => (e.code === "not_found" ? null : Promise.reject(e)));
      if (analysis || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, ctx.pollMs ?? 10000));
    }
    if (!analysis) stop("verify", S.BLOCKED, "awaiting SonarQube re-analysis of the tested working copy",
      [obs("stage", st.id, "no matching analysis yet", { event: "reanalysis_pending", projectKey: paths.runProjectKey, projectVersion: tree })], S.BLOCKED);
    obs("stage", st.id, `SonarQube analysis ${analysis.key} found for the tested tree`, { event: "reanalysis_found", analysisId: analysis.key, date: analysis.date, projectVersion: analysis.projectVersion });
    return { analysisId: analysis.key };
  }

  // ---------------------------------------------------------------- 7. compare issues, record verification evidence
  async function verify() {
    const st = stage("verify").status === S.RUNNING ? stage("verify") : begin("verify");
    const tree = testedTree();
    const { evidence: se, verification: v } = await app.verifyWithSonar(runId, actor, { runProjectKey: paths.runProjectKey, version: tree });
    if (v.issueResolved && v.newIssues === 0) R.advanceFix(runId, FIX.SONAR_VERIFIED, [se.id], actor);
    R.transition("stage", st.id, S.SUCCEEDED, [se.id], actor);
    return { issueResolved: v.issueResolved, newIssues: v.newIssues, analysisId: v.analysisId };
  }

  // ---------------------------------------------------------------- 8. dry-run PR proposal + hand over to a human
  async function proposePr() {
    const st = begin("pull_request");
    const verified = run().fixStatus === FIX.SONAR_VERIFIED;
    const diffEv = latest("system_observation", (e) => e.payload?.event === "observed_diff");
    const tr = store.list("TestResult", { runId }).at(-1), vr = store.list("VerificationResult", { runId }).at(-1), i = issue();
    let pr = null;
    if (verified) {
      const body = [`Automated NightOps proposal for SonarQube issue ${i.key} (${i.rule}).`, "",
        `- Tests (hardened container): ${tr.passed}/${tr.total} passed`, `- SonarQube analysis ${vr.analysisId}: issue resolved, ${vr.newIssues} new issue(s)`,
        "- Model statements are attached to the run as unverified claims.", "", "```diff", diffEv.payload.patch, "```"].join("\n");
      pr = R.proposePullRequest(runId, { title: `fix: ${i.message.slice(0, 60)} (${i.rule})`, body, branch: `nightops/${i.key.slice(0, 8).toLowerCase()}-${paths.slug}` });
      writeFileSync(join(paths.stateDir, "proposal.patch"), diffEv.payload.patch);
    }
    const ev = obs("stage", st.id, verified ? `dry-run PR proposal ${pr.id} prepared (nothing sent to GitHub)` : "no PR proposed: SonarQube did not confirm the fix",
      { pullRequestId: pr?.id ?? null, dryRun: true, verified });
    R.transition("stage", st.id, S.SUCCEEDED, [ev], actor);
    const te = latest("test_result", (e) => e.payload?.passedAll === true);
    R.transition("run", runId, S.NEEDS_REVIEW, [te.id, ev], actor, verified ? "fix passed hardened tests and SonarQube re-analysis; awaiting human review"
      : "tests pass but SonarQube did not confirm the fix; review required");
    return { pullRequestId: pr?.id ?? null, verified };
  }

  return { investigate, plan, develop, test, reanalysis, verify, proposePr, finalizeDevelop };
}
