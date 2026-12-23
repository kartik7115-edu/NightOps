// @ts-check
// Per-run locations. Launcher-bound evidence lives under m0d/d25/state (inside the frozen launcher's allowed tree, OUTSIDE the
// Tirion workspace so the model can never read or alter its own audit trail). The working copy lives in the Tirion workspace.
import { join, resolve } from "node:path";
import { M0 } from "../adapters/m0.js";

export const NIGHTOPS_ROOT = resolve(import.meta.dirname, "..", "..");

/** Short, launcher-safe slug ([a-z0-9-]) derived from a run id. */
export const runSlug = (runId) => `no-${runId.replace(/^run_/, "").slice(0, 12).toLowerCase()}`;

/**
 * @param {string} runId
 * @param {{ dataDir:string, repo:{name:string, sourcePath?:string, sonarProjectKey?:string}, live:boolean }} o
 * Live runs must use the M0 launcher tree (the frozen launcher refuses anything else). Fixture runs use a private root
 * under the data dir so tests never write into m0d/.
 */
export function runPaths(runId, { dataDir, repo, live }) {
  const slug = runSlug(runId);
  const execRoot = live ? M0.D25 : join(dataDir, "fixture-exec");
  const stateDir = join(execRoot, "state", `nightops-${slug}`);
  const workRoot = join(execRoot, "ws", "runs", `nightops-${slug}`);
  return {
    slug, stateDir, workRoot,
    runDir: join(dataDir, "runs", runId),                  // Omega store + journal + host lock (NightOps data, not reachable by the model)
    workDir: join(workRoot, repo.name),                    // Tirion edits here; hardened tests mount it read-only
    baseDir: join(stateDir, "base"),                       // pristine snapshot for diffs and retry resets
    sourceDir: repo.sourcePath ? resolve(NIGHTOPS_ROOT, repo.sourcePath) : null,
    runProjectKey: repo.sonarProjectKey ? `${repo.sonarProjectKey}-${slug}` : null, // per-run local Sonar project for re-analysis
    workspaceRel: `runs/nightops-${slug}/${repo.name}`,    // path as Tirion sees it inside its workspace
  };
}
