import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createMockApi } from "./adapter";
import { fixAtLeast } from "@/lib/domain/ladder";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
}
function timestamps(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => timestamps(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => timestamps(x, out));
  return out;
}

describe.each(["night", "morning"] as const)("mock scenario %s", (scenario) => {
  const api = createMockApi(scenario);

  it("maps each batch to 2–3 runs, each run to one issue, in batch order", async () => {
    for (const s of await api.listBatches()) {
      const b = (await api.getBatch(s.id))!;
      expect(b.runIds.length).toBeGreaterThanOrEqual(2);
      expect(b.runIds.length).toBeLessThanOrEqual(3);
      expect(b.runs.map((r) => r.runId)).toEqual(b.runIds);
      for (const [i, id] of b.runIds.entries()) {
        const d = (await api.getRun(id))!;
        expect(d.run.issueKey).toBe(b.issueKeys[i]);
        expect(d.issue?.key).toBe(b.issueKeys[i]);
      }
      // strictly sequential: an unsettled run is followed only by queued runs
      const first = b.runs.findIndex((r) => !r.settled);
      if (first >= 0) for (const r of b.runs.slice(first + 1)) expect(r.status).toBe("queued");
    }
  });

  it("contains no execution activity after the snapshot", async () => {
    const ctx = await api.getContext();
    const runs = await Promise.all((await api.listRuns()).map((r) => api.getRun(r.id)));
    const batches = await Promise.all((await api.listBatches()).map((b) => api.getBatch(b.id)));
    const late = timestamps([runs, batches]).filter((t) => Date.parse(t) > Date.parse(ctx.asOf));
    expect(late).toEqual([]);
  });

  it("never shows a GitHub PR or a merged state", async () => {
    for (const r of await api.listRuns()) {
      const d = (await api.getRun(r.id))!;
      for (const p of d.pullRequests) {
        expect(p.githubNumber).toBeNull();
        expect(p.dryRun).toBe(true);
        expect(p.status).not.toBe("created");
      }
      expect(JSON.stringify(d)).not.toMatch(/"merged"/);
    }
  });

  it("supports a ladder rung only with evidence that exists in the run", async () => {
    for (const r of await api.listRuns()) {
      const d = (await api.getRun(r.id))!;
      const ids = new Set(d.evidence.map((e) => e.id));
      for (const rung of Object.values(d.verificationLadder)) {
        if (rung.value) expect(rung.evidenceIds.length).toBeGreaterThan(0);
        for (const id of rung.evidenceIds) expect(ids.has(id)).toBe(true);
      }
      if (d.verificationLadder.sonarConfirmed.value) expect(fixAtLeast(d.run.fixStatus, "sonar_verified")).toBe(true);
      expect(d.evidence.every((e) => e.trust !== null && e.trustLevel !== "unknown")).toBe(true);
    }
  });

  it("covers Python, TypeScript and JavaScript issues, including a security hotspot", async () => {
    const issues = await api.listIssues();
    expect(new Set(issues.map((i) => i.language))).toEqual(new Set(["python", "typescript", "javascript"]));
    expect(issues.some((i) => i.type === "SECURITY_HOTSPOT")).toBe(true);
  });

  it("leaves unreported integration states unknown and GitHub dry-run", async () => {
    const s = await api.getSource();
    expect(s.integrations.find((i) => i.id === "github")?.state).toBe("dry_run");
    expect(s.integrations.filter((i) => i.state === "unknown").length).toBeGreaterThan(0);
  });

  it("never sends decisions or launches anything", async () => {
    await expect(api.recordDecision("run_w360d4e2dd04", { decision: "approve", reason: "simulated only" })).rejects.toMatchObject({ code: "simulated_only" });
    await expect(api.startRunPhase("run_w360d4e2dd04", "run")).rejects.toMatchObject({ code: "simulated_only" });
    await expect(api.startBatch("bat_w360_1222")).rejects.toMatchObject({ code: "simulated_only" });
    await expect(api.generateBatchReport("bat_w360_1222")).rejects.toMatchObject({ code: "simulated_only" });
    expect(await api.getRunWorkflow("run_w360d4e2dd04")).toBeNull();
  });
});

describe("scenario specifics", () => {
  it("night: batch running, run E waiting for an operator scan, no report for tonight yet", async () => {
    const api = createMockApi("night");
    const b = (await api.getBatch("bat_w360_1222"))!;
    expect(b.status).toBe("running");
    expect(b.runs[1].operatorActions.some((a) => a.kind === "sonar_scan" && a.waiting)).toBe(true);
    expect(await api.getBatchReport("bat_w360_1222")).toBeNull();
  });
  it("morning: batch paused on an indeterminate run, which is in the review queue", async () => {
    const api = createMockApi("morning");
    const b = (await api.getBatch("bat_w360_1222"))!;
    expect(b.status).toBe("paused");
    expect(b.runs[2].status).toBe("indeterminate");
    const q = await api.listReviewItems();
    expect(q.some((i) => i.type === "run" && i.status === "indeterminate")).toBe(true);
    const r = (await api.getBatchReport("bat_w360_1222"))!;
    expect(r.summary.sonarConfirmed).toBe(1);
  });
  it("a report is a snapshot: Monday's report keeps the state at generation", async () => {
    const api = createMockApi("morning");
    const r = (await api.getBatchReport("bat_w360_1221"))!;
    expect(r.items[0].status).toBe("needs_review");
    expect((await api.getRun(r.items[0].runId))!.run.fixStatus).toBe("human_approved");
  });
});

describe("source hygiene", () => {
  const root = join(__dirname, "../../..");
  const files = walk(root).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));

  it("has no retired model, hardcoded protected directory or merged status", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toContain("gemini-4-hydrogen");
      expect(src, f).not.toContain("db/migrations");
      expect(src, f).not.toMatch(/["']merged["']/);
    }
  });

  it("keeps fixtures out of components and pages, and adapters separate", () => {
    for (const f of files.filter((p) => p.includes("/components/") || p.includes("/app/"))) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/@\/mocks\/|api\/mock\/|api\/http\//);
    }
    for (const f of files.filter((p) => p.includes("/api/http/"))) expect(readFileSync(f, "utf8"), f).not.toMatch(/mocks|\/mock\//);
    for (const f of files.filter((p) => p.includes("/api/mock/"))) expect(readFileSync(f, "utf8"), f).not.toMatch(/\/http\//);
  });
});
