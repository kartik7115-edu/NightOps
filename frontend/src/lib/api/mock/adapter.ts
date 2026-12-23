import type { NightOpsApi } from "../contract";
import { ApiError } from "../errors";
import type { Repository, Severity } from "@/lib/domain/types";
import { ISSUES, ISSUE_BY_KEY, REPO, SCENARIOS, scenarioData, type ScenarioId } from "@/mocks/fixtures";

async function simulatedOnly(): Promise<never> {
  throw new ApiError(409, "simulated_only", "Mock mode: writes are simulated in the browser and never sent anywhere.");
}

/** Serves fixtures through the same contract as the HTTP adapter. Never writes anything. */
export function createMockApi(scenario: ScenarioId): NightOpsApi {
  const data = scenarioData(scenario);
  const repo = (): Repository => {
    const open = ISSUES.filter((i) => i.status === "OPEN" || i.status === "CONFIRMED" || i.status === "REOPENED");
    const bySev = open.reduce<Partial<Record<Severity, number>>>((m, i) => ((m[i.severity] = (m[i.severity] ?? 0) + 1), m), {});
    return { ...REPO, issueCount: open.length, issuesBySeverity: bySev };
  };

  const api: NightOpsApi = {
    async getContext() {
      return {
        dataSource: "mock", scenario, scenarios: SCENARIOS, asOf: data.asOf, source: data.source, repositories: [repo()],
        reviewCount: data.reviewQueue.length,
        activeBatch: ((b) => (b ? { id: b.id, status: b.status as "running" | "paused" } : null))(data.batches.find((b) => b.status === "running" || b.status === "paused")),
      };
    },
    getSource: async () => data.source,
    getRepository: async (id) => (id === REPO.id ? repo() : null),
    listIssues: async () => ISSUES,
    async getIssue(key) {
      const issue = ISSUE_BY_KEY[key];
      if (!issue) return null;
      return { issue, runs: data.runs.filter((d) => d.run.issueKey === key).map((d) => ({ id: d.run.id, status: d.run.status, fixStatus: d.run.fixStatus })) };
    },
    listRuns: async () => data.runs.map((d) => d.run).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    getRun: async (id) => data.runs.find((d) => d.run.id === id) ?? null,
    listBatches: async () => data.batches.map(({ id, status, origin, issueKeys, runIds, createdAt, startedAt, endedAt, statusReason }) => ({ id, status, origin, issueKeys, runIds, createdAt, startedAt, endedAt, statusReason })),
    getBatch: async (id) => data.batches.find((b) => b.id === id) ?? null,
    listReviewItems: async () => data.reviewQueue,
    listReports: async () => data.reports.map((r) => ({ id: r.id, batchId: r.batchId, generatedAt: r.generatedAt, periodStart: r.periodStart, periodEnd: r.periodEnd, origin: r.origin, itemCount: r.items.length })),
    getBatchReport: async (batchId) => data.reports.find((r) => r.batchId === batchId) ?? null,
    getReport: async (id) => data.reports.find((r) => r.id === id) ?? null,
    // The fixtures hold no workflow-host records; pages show this as unavailable.
    getRunWorkflow: async () => null,
    // Mock mode never writes anything; the UI keeps simulated decisions in the browser tab.
    recordDecision: simulatedOnly,
    startRunPhase: simulatedOnly,
    startBatch: simulatedOnly,
    generateBatchReport: simulatedOnly,
  };
  return api;
}
