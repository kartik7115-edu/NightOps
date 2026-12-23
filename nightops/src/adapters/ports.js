// @ts-check
// Adapter contracts. Every external system sits behind one of these so it can be replaced or faked independently.
// Production adapters live next to this file; fixture/fake adapters live in ./fixtures and are never loaded in live mode.

export const PORTS = {
  /**
   * SonarQube (read-only).
   * getProject(projectKey) -> { key, name, lastAnalysisAt? }
   * listIssues(projectKey, { types?, severities?, statuses? }) -> SonarIssue-like raw objects
   * verifyIssue(projectKey, issueKey) -> { issueResolved, issueStatus, newIssues, analysisId?, raw }
   */
  sonar: ["status", "getProject", "getRule", "listIssues", "findAnalysis", "verifyIssue"],
  /**
   * Tirion headless developer run. Only command tool available to the model is the hardened Docker launcher (MCP).
   * develop({ name, project, prompt, evDir, sessionId, model }) -> TirionRunResult
   */
  tirion: ["develop"],
  /**
   * Hardened Docker execution (model-free). runTests({ project, runId, evDir }) -> ContainerRunResult
   */
  docker: ["runTests"],
  /**
   * GitHub. createPullRequest(pr, approval) -> { created, dryRun, number?, url?, request }
   * Must refuse without a human "approve" decision for that PR.
   */
  github: ["createPullRequest"],
  /** Report rendering. render(reportModel) -> string */
  report: ["render"],
};

/** Throw if `impl` does not provide every method of `port`. */
export function assertPort(port, impl) {
  const missing = PORTS[port].filter((m) => typeof impl?.[m] !== "function");
  if (missing.length) throw new Error(`adapter for ${port} is missing: ${missing.join(", ")}`);
  if (impl.origin !== "live" && impl.origin !== "fixture") throw new Error(`adapter for ${port} must declare origin "live" or "fixture"`);
  return impl;
}

/**
 * @typedef {{ exitCode:number|null, classification:string|null, finalText:string, model:string|null, provider:string|null,
 *   providerRequests:number, toolCalls:{name:string,status:string}[], containerJobs:{container:string,exitCode:number|null,done:any,security:any}[],
 *   auditFile:string|null, auditSha256:string|null, resultFile:string|null }} TirionRunResult
 * @typedef {{ container:string|null, exitCode:number|null, timedOut:boolean, done:any, security:any, hardened:boolean, output:string,
 *   counts:{total:number,passed:number,failed:number}, auditFile:string, auditSha256:string|null }} ContainerRunResult
 */
