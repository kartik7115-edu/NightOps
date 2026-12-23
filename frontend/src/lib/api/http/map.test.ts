import { describe, expect, it } from "vitest";
import runDetail from "./__fixtures__/run-detail.json";
import batchReport from "./__fixtures__/batch-report.json";
import { mapBatch, mapIssue, mapList, mapReport, mapReviewItem, mapRunDetail, mapSource } from "./map";
import { ContractError } from "../errors";

// Fixtures are trimmed copies of responses recorded from the real backend (nightops/evidence/m1b, m1c).

describe("mapRunDetail (GET /api/runs/:id)", () => {
  const d = mapRunDetail(runDetail);

  it("maps the run, its JavaScript issue and Sonar field names", () => {
    expect(d.run.status).toBe("needs_review");
    expect(d.run.fixStatus).toBe("sonar_verified");
    expect(d.issue?.rule).toBe("javascript:S6679");
    expect(d.issue?.language).toBe("javascript");
    expect(d.issue?.filePath).toBe("src/money.js");
    expect(d.issue?.component).toBe("nightops-sample-service:src/money.js");
    expect(d.repository?.codeProvenance).toBe("fixture-sample");
  });

  it("keeps every evidence id, timestamp, source and backend trust label", () => {
    expect(d.evidence).toHaveLength(runDetail.evidence.length);
    for (const [i, e] of d.evidence.entries()) {
      expect(e.id).toBe(runDetail.evidence[i].id);
      expect(e.createdAt).toBe(runDetail.evidence[i].createdAt);
      expect(e.source).toBe(runDetail.evidence[i].source);
    }
    const claim = d.evidence.find((e) => e.kind === "ai_claim")!;
    expect(claim.trust).toBe("claim (unverified model output)");
    expect(claim.trustLevel).toBe("claim");
    expect(d.evidence.find((e) => e.kind === "test_result")!.trustLevel).toBe("observed");
  });

  it("maps the verification ladder with its evidence ids", () => {
    expect(d.verificationLadder.sonarConfirmed.value).toBe(true);
    expect(d.verificationLadder.sonarConfirmed.evidenceIds).toEqual(runDetail.verificationLadder.sonarConfirmed.evidenceIds);
    expect(d.verificationLadder.humanApproved).toEqual({ value: false, evidenceIds: [] });
  });

  it("treats a PR without a GitHub number as a dry-run proposal", () => {
    expect(d.pullRequests[0].status).toBe("proposed");
    expect(d.pullRequests[0].githubNumber).toBeNull();
    expect(d.pullRequests[0].dryRun).toBe(true);
    expect(d.pullRequests[0].url).toBeNull();
  });

  it("refuses a malformed response instead of guessing", () => {
    expect(() => mapRunDetail({ ...runDetail, run: { ...runDetail.run, fixStatus: "merged" } })).toThrow(ContractError);
    expect(() => mapRunDetail({ ...runDetail, evidence: [{ ...runDetail.evidence[0], kind: "rumour" }] })).toThrow(ContractError);
  });
});

describe("mapIssue", () => {
  const base = runDetail.issue;
  it("represents missing line and effort as null, not zero", () => {
    const { line: _l, effortMinutes: _e, ...rest } = base;
    void _l; void _e;
    const i = mapIssue(rest);
    expect(i.line).toBeNull();
    expect(i.effortMinutes).toBeNull();
  });
  it("accepts SECURITY_HOTSPOT and rejects unknown types", () => {
    expect(mapIssue({ ...base, type: "SECURITY_HOTSPOT" }).type).toBe("SECURITY_HOTSPOT");
    expect(() => mapIssue({ ...base, type: "STYLE" })).toThrow(ContractError);
  });
  it("derives python, typescript, javascript and unknown from the rule prefix", () => {
    expect(mapIssue({ ...base, rule: "python:S1854" }).language).toBe("python");
    expect(mapIssue({ ...base, rule: "typescript:S3358" }).language).toBe("typescript");
    expect(mapIssue({ ...base, rule: "javascript:S6679" }).language).toBe("javascript");
    expect(mapIssue({ ...base, rule: "kotlin:S100" }).language).toBe("unknown");
  });
  it("reads list envelopes", () => {
    expect(mapList({ items: [base], count: 1 }, "issues", mapIssue)).toHaveLength(1);
    expect(() => mapList([base], "issues", mapIssue)).toThrow(ContractError);
  });
});

describe("batch, review queue and report", () => {
  const batchRaw = {
    id: "bat_b995049ea5d548cf9ffb", repositoryId: "repo_live_sample", issueKeys: ["k1", "k2"], runIds: ["run_a", "run_b"], status: "paused", origin: "live",
    rationale: "", createdBy: "night-desk (operator)", createdAt: "2026-12-22T06:16:16.720Z", startedAt: "2026-12-22T06:16:25.006Z",
    events: [{ at: "2026-12-22T06:16:25.006Z", event: "batch_started", pid: 4628 }],
    runs: [
      { runId: "run_a", issueKey: "k1", status: "needs_review", fixStatus: "sonar_verified", reason: null, settled: true, operatorActions: [{ kind: "review", required: true, options: ["approve", "reject", "request_changes"], reason: null }] },
      { runId: "run_b", issueKey: "k2", status: "indeterminate", fixStatus: "none", reason: null, settled: false, operatorActions: [{ kind: "reconcile", required: true, command: "node src/workflow/host.js resolve --run run_b", then: "record a fresh retry/resume decision" }] },
    ],
    current: "run_b", operatorActionRequired: true, reports: [],
  };

  it("maps a batch to its ordered runs and operator actions", () => {
    const b = mapBatch(batchRaw);
    expect(b.runIds).toEqual(["run_a", "run_b"]);
    expect(b.runs.map((r) => r.runId)).toEqual(b.runIds);
    expect(b.current).toBe("run_b");
    expect(b.runs[1].operatorActions[0].kind).toBe("reconcile");
    expect(b.endedAt).toBeNull();
  });

  it("maps both review queue item types", () => {
    expect(mapReviewItem({ type: "run", runId: "run_a", issueKey: "k1", status: "needs_review", fixStatus: "sonar_verified", reason: null, held: false, changesRequested: false, requiredDecision: ["approve", "reject"], since: "2026-12-22T06:18:15Z" }).type).toBe("run");
    const pr = mapReviewItem({ type: "pull_request", runId: "run_a", pullRequestId: "pr_1", status: "proposed", title: "fix", requiredDecision: ["approve", "reject"], since: "2026-12-22T06:18:15Z" });
    expect(pr.type === "pull_request" && pr.pullRequestId).toBe("pr_1");
  });

  it("maps the recorded batch Morning Report", () => {
    const r = mapReport(batchReport);
    expect(r.batchId).toBe(batchReport.batchId);
    expect(r.summary.sonarConfirmed).toBe(3);
    expect(r.items).toHaveLength(3);
    expect(r.items.every((i) => i.pullRequest?.dryRun === true)).toBe(true);
    expect(r.items[0].aiClaims[0].trust).toBe("claim (unverified model output)");
    expect(r.items[0].sonar.status).toBe("confirmed");
  });
});

describe("mapSource", () => {
  it("keeps unreported integration states unknown and marks GitHub dry-run", () => {
    const s = mapSource({ mode: "live", sonar: { reachable: true, implementation: "SonarQubeHttpAdapter", origin: "live" }, github: { implementation: "DryRunGitHubAdapter", dryRun: true }, repositories: [] }, null);
    expect(s.integrations.find((i) => i.id === "sonarqube")?.state).toBe("connected");
    expect(s.integrations.find((i) => i.id === "github")?.state).toBe("dry_run");
    expect(s.integrations.find((i) => i.id === "tirion")?.state).toBe("unknown");
    expect(s.evidenceIntegrity).toBeNull();
    expect(s.approvedModels).toBeNull();
  });
  it("reports an unreachable SonarQube as unreachable", () => {
    const s = mapSource({ mode: "live", sonar: { reachable: false, error: { code: "unavailable" } }, github: {} }, null);
    expect(s.integrations.find((i) => i.id === "sonarqube")?.state).toBe("unreachable");
    expect(s.integrations.find((i) => i.id === "github")?.state).toBe("unknown");
  });
});
