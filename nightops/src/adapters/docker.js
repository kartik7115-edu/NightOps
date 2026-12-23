// @ts-check
// Hardened Docker execution adapter. It does NOT build its own docker command: it drives the frozen M0 launcher
// (m0d/d25/launcher/nsdocker-mcp.mjs, which uses m0c/docker.mjs hardenedRunArgs) through its MCP interface, exactly as the
// D4/D5-tested verification path does. Evidence comes from the launcher's audit log and docker inspect, never from model text.
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { M0, loadHarness } from "./m0.js";

/** The M0 hardening contract, checked against `docker inspect` of every container (same predicate as D4). */
export function isHardened(s) {
  return !!s && s.user === "1000:1000" && s.networkMode === "none" && s.privileged === false && s.readonlyRootfs === true &&
    (s.capDrop ?? []).includes("ALL") && !s.capAdd && (s.securityOpt ?? []).includes("no-new-privileges:true") && s.pidsLimit === 64 &&
    s.memory === 268435456 && s.memorySwap === 268435456 && (s.devices ?? []).length === 0 && s.mounts?.length === 2 &&
    s.mounts.some((m) => m.destination === "/ws/in" && m.rw === false) && s.mounts.some((m) => m.destination === "/ws/out" && m.rw === true);
}

/** Parse node:test summary counts from container output. */
export function parseNodeTestCounts(text) {
  const n = (k) => Number((new RegExp(`(?:#|ℹ) ${k} (\\d+)`, "u").exec(text) ?? [])[1] ?? NaN);
  const total = n("tests"), pass = n("pass"), fail = n("fail");
  return Number.isFinite(total) && Number.isFinite(pass) && Number.isFinite(fail) ? { total, passed: pass, failed: fail } : null;
}

const inside = (p, root) => { const a = resolve(p), b = resolve(root); return a === b || a.startsWith(b + sep); };

export class HardenedDockerAdapter {
  origin = "live";
  /** @param {{ harness?: any }} [o] inject a harness module for tests; defaults to the frozen m0d/d25/lib25.mjs */
  constructor(o = {}) { this.harness = o.harness ?? null; }

  /** @param {{ project:string, runId:string, evDir:string }} o @returns {Promise<import("./ports.js").ContainerRunResult>} */
  async runTests({ project, runId, evDir }) {
    // The launcher fails closed outside the d25 tree; checked here too so the error is explicit and nothing is spawned.
    for (const [k, p] of Object.entries({ project, evDir })) if (!inside(p, M0.D25)) throw new Error(`${k} must be inside ${M0.D25} (launcher boundary)`);
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(runId)) throw new Error("runId must match [a-z0-9-]{1,41}");
    const h = this.harness ?? (await loadHarness());
    const auditFile = join(evDir, "docker-audit.jsonl");
    const c = h.mcpClient({ NSD_PROJECT: project, NSD_OUT_ROOT: join(evDir, "docker-out"), NSD_RUN: runId, NSD_LOG: auditFile });
    let r;
    try {
      await c.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "nightops", version: "0.1" } });
      r = await c.rpc("tools/call", { name: "run_tests", arguments: {} });
    } finally { await c.stop(); }
    const text = r?.result?.content?.[0]?.text ?? "";
    const audit = existsSync(auditFile) ? readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    const end = audit.filter((a) => a.event === "job-end").at(-1) ?? null;
    if (!end) throw new Error(`launcher produced no job-end record (${audit.find((a) => a.configErrors?.length)?.configErrors?.join("; ") ?? text.slice(0, 200)})`);
    return {
      container: end.container, exitCode: end.exitCode, timedOut: !!end.timedOut, done: end.done ?? null, security: end.security ?? null,
      hardened: isHardened(end.security), output: text.slice(0, 20000), counts: parseNodeTestCounts(text) ?? { total: 0, passed: 0, failed: 0 },
      auditFile, auditSha256: createHash("sha256").update(readFileSync(auditFile)).digest("hex"),
    };
  }
}

/** Map a container run to a container_execution evidence draft. A non-hardened container is recorded but flagged. */
export function containerEvidence(result, { attemptId }) {
  return {
    subjectType: "attempt", subjectId: attemptId, kind: "container_execution", source: "hardened-docker",
    summary: `${result.container}: exit ${result.exitCode}${result.timedOut ? " (timed out)" : ""}${result.hardened ? "" : " — NOT HARDENED"}`,
    payload: { container: result.container, exitCode: result.exitCode, timedOut: result.timedOut, done: result.done, hardened: result.hardened,
      security: result.security, counts: result.counts, auditFile: result.auditFile, auditSha256: result.auditSha256 },
  };
}
