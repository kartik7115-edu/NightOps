// @ts-check
// Tirion headless developer adapter. Reuses the frozen M0 flag set (lib25.buildTirionArgs / runTirion / preflight):
// shell denied, fail-on-ask, workspace access, no subagents, the hardened Docker launcher as the ONLY command tool.
// The model is pinned: the run's model must equal the harness model. There is no automatic fallback.
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadHarness } from "./m0.js";
import { APPROVED_MODELS } from "../domain/models.js";
import { isHardened } from "./docker.js";

export class TirionHeadlessAdapter {
  origin = "live";
  /** @param {{ harness?: any }} [o] */
  constructor(o = {}) { this.harness = o.harness ?? null; }

  /** @param {{ name:string, project:string, prompt:string, evDir:string, sessionId:string, model:string, timeoutSec?:number, maxRequests?:number }} o */
  async develop(o) {
    const h = this.harness ?? (await loadHarness());
    if (!APPROVED_MODELS.includes(o.model)) throw new Error(`model ${o.model} is not approved`);
    if (h.MODEL !== o.model) throw new Error(`run model ${o.model} != pinned harness model ${h.MODEL}; switching models is a manual operator action (D25_MODEL), never automatic`);
    const base = { name: o.name, evDir: o.evDir, project: o.project, mcp: true, runId: o.name };
    const pf = await h.preflight(base);                      // same flags, no model request; fail closed
    if (!pf.ok) throw new Error(`Tirion preflight failed (fail closed): ${Object.entries(pf.checks).filter(([, v]) => !v).map(([k]) => k).join(", ")}`);
    const r = await h.runTirion({ ...base, prompt: o.prompt, sessionId: o.sessionId, timeoutSec: o.timeoutSec ?? 600, maxRequests: o.maxRequests ?? 14 });
    return toTirionResult(r, o.evDir);
  }
}

/** Normalise a lib25.runTirion result. */
export function toTirionResult(r, evDir) {
  const auditFile = join(evDir, "nsdocker-audit.jsonl");
  const audit = existsSync(auditFile) ? readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const hdr = (r.events ?? []).find((e) => e.type === "stream_header")?.data ?? {};
  const reqs = r.result?.usage?.session?.provider_requests ?? [];
  return {
    exitCode: r.exitCode ?? null, classification: r.exitClassification ?? r.result?.exit_classification ?? null, finalText: String(r.finalText ?? "").slice(0, 20000),
    model: hdr.model ?? null, provider: hdr.provider ?? null, providerRequests: reqs.length,
    toolCalls: (r.toolCalls ?? []).map((t) => ({ name: t.name, status: t.status })),
    containerJobs: audit.filter((a) => a.event === "job-end").map((a) => ({ container: a.container, exitCode: a.exitCode, done: a.done ?? null, security: a.security ?? null })),
    auditFile: existsSync(auditFile) ? auditFile : null,
    auditSha256: existsSync(auditFile) ? createHash("sha256").update(readFileSync(auditFile)).digest("hex") : null,
    resultFile: existsSync(join(evDir, "result.json")) ? join(evDir, "result.json") : null,
  };
}

/**
 * Split one Tirion run into evidence drafts: what the MODEL SAID (ai_claim) vs what the LAUNCHER OBSERVED (container_execution).
 * The model's final text is never turned into a test result.
 */
export function tirionEvidence(t, { attemptId }) {
  return [
    { subjectType: "attempt", subjectId: attemptId, kind: "ai_claim", source: `tirion/${t.provider}/${t.model}`,
      summary: `developer run ${t.classification} (exit ${t.exitCode}); model statement attached, unverified`,
      payload: { finalText: t.finalText, toolCalls: t.toolCalls, providerRequests: t.providerRequests, model: t.model, exitCode: t.exitCode, classification: t.classification } },
    ...t.containerJobs.map((j) => ({ subjectType: "attempt", subjectId: attemptId, kind: "container_execution", source: "hardened-docker (via tirion launcher)",
      summary: `${j.container}: exit ${j.exitCode}`, payload: { ...j, hardened: isHardened(j.security), auditFile: t.auditFile, auditSha256: t.auditSha256 } })),
  ];
}
