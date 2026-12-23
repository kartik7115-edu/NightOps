// @ts-check
// GitHub adapter. M1-A ships ONLY a dry-run implementation: it validates that a human approved this exact PR and returns
// the request it WOULD send. It performs no network access and creates nothing. A live adapter needs explicit user approval.

export class GitHubApprovalError extends Error { constructor(m) { super(m); this.name = "GitHubApprovalError"; this.code = "approval_required"; } }

/** Shared guard: a PR may be created only with a recorded human "approve" decision on this PR, after it was approved for creation. */
export function assertApproved(pr, approval) {
  if (!approval || approval.decision !== "approve" || approval.subjectType !== "pr" || approval.subjectId !== pr.id || approval.runId !== pr.runId)
    throw new GitHubApprovalError("creating a pull request requires a human 'approve' decision for this exact PR");
  if (pr.status !== "approved_for_creation") throw new GitHubApprovalError(`PR is ${pr.status}, not approved_for_creation`);
}

export class DryRunGitHubAdapter {
  origin = "fixture";
  /** @param {{ owner?:string, repo?:string }} [o] */
  constructor(o = {}) { this.owner = o.owner ?? "OWNER"; this.repo = o.repo ?? "REPO"; this.requests = []; }
  async createPullRequest(pr, approval) {
    assertApproved(pr, approval);
    const request = { method: "POST", path: `/repos/${this.owner}/${this.repo}/pulls`, body: { title: pr.title, head: pr.branch, base: pr.baseBranch, body: pr.body, draft: true } };
    this.requests.push(request);
    return { created: false, dryRun: true, request };
  }
}
