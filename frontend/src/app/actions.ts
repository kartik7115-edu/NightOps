"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SCENARIO_COOKIE, dataSource, getApi } from "@/lib/api";
import type { DecisionInput, DecisionResult } from "@/lib/api/contract";
import { problemOf, type Problem } from "@/lib/api/problem";
import { DECISIONS, LIFECYCLE, type HostPhase } from "@/lib/domain/types";

/** Switches the mock data scenario. Has no effect outside mock mode. */
export async function setMockScenario(id: string) {
  if (id !== "night" && id !== "morning") return;
  const jar = await cookies();
  jar.set(SCENARIO_COOKIE, id, { path: "/", sameSite: "lax" });
  revalidatePath("/", "layout");
}

/** Outcome of a server action. "simulated" means mock mode: nothing was sent anywhere. */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; simulated: true } | { ok: false; simulated: false; problem: Problem };

const RUN_ID = /^run_[A-Za-z0-9_-]{4,64}$/;
const BATCH_ID = /^bat_[A-Za-z0-9_-]{4,64}$/;
const PR_ID = /^pr_[A-Za-z0-9_-]{4,64}$/;
const PR_STATUSES = ["proposed", "approved_for_creation", "created", "rejected", "closed"];
const bad = (message: string): ActionResult<never> => ({ ok: false, simulated: false, problem: { kind: "rejected", status: 400, code: "bad_request", title: "Invalid request", message } });

/**
 * Runs a backend write on the Next.js server and refreshes every page that shows backend state.
 * Pages are revalidated after failures too: a 409 usually means the state the user saw is stale.
 */
async function write<T>(op: () => Promise<T>): Promise<ActionResult<T>> {
  if (dataSource() !== "http") return { ok: false, simulated: true };
  try {
    const data = await op();
    return { ok: true, data };
  } catch (e) {
    const problem = problemOf(e);
    if (!problem) throw e;
    return { ok: false, simulated: false, problem };
  } finally {
    revalidatePath("/", "layout");
  }
}

/** POST /api/runs/:id/decisions. The backend records its own operator label; no actor is sent. */
export async function recordDecisionAction(runId: string, input: DecisionInput): Promise<ActionResult<DecisionResult>> {
  if (dataSource() !== "http") return { ok: false, simulated: true };
  if (!RUN_ID.test(runId)) return bad("invalid run id");
  if (!(DECISIONS as readonly string[]).includes(input.decision)) return bad("unknown decision");
  if (typeof input.reason !== "string" || input.reason.trim().length < 8) return bad("a reason of at least 8 characters is required");
  const subjectType = input.subjectType === "pr" ? "pr" : "run";
  if (subjectType === "pr" && !(input.subjectId && PR_ID.test(input.subjectId))) return bad("invalid pull request id");
  if (input.expectedStatus && ![...LIFECYCLE, ...PR_STATUSES].includes(input.expectedStatus)) return bad("invalid expected status");
  return write(async () => (await getApi()).recordDecision(runId, {
    decision: input.decision, reason: input.reason.trim(), subjectType, subjectId: subjectType === "pr" ? input.subjectId : undefined, expectedStatus: input.expectedStatus,
  }));
}

/** POST /api/runs/:id/workflow — launches a workflow host phase. The host enforces its own guards. */
export async function startRunPhaseAction(runId: string, phase: HostPhase) {
  if (dataSource() !== "http") return { ok: false, simulated: true } as const;
  if (!RUN_ID.test(runId)) return bad("invalid run id");
  if (!["run", "resolve", "guarded"].includes(phase)) return bad("unknown phase");
  return write(async () => (await getApi()).startRunPhase(runId, phase));
}

/** POST /api/batches/:id/start — starts a queued batch or continues a paused one. */
export async function startBatchAction(batchId: string) {
  if (dataSource() !== "http") return { ok: false, simulated: true } as const;
  if (!BATCH_ID.test(batchId)) return bad("invalid batch id");
  return write(async () => (await getApi()).startBatch(batchId));
}

/** POST /api/batches/:id/report — creates a new report version; earlier versions are kept unchanged. */
export async function regenerateReportAction(batchId: string) {
  if (dataSource() !== "http") return { ok: false, simulated: true } as const;
  if (!BATCH_ID.test(batchId)) return bad("invalid batch id");
  return write(async () => {
    const r = await (await getApi()).generateBatchReport(batchId);
    return { id: r.id, previousReportId: r.previousReportId, generatedAt: r.generatedAt };
  });
}
