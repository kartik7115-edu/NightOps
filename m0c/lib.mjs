// Shared helpers for M0-C. Deterministic local tools only; no model provider, no API keys.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = dirname(fileURLToPath(import.meta.url));
export const stateDir = (name) => join(ROOT, "state", name);

// Telemetry off for this process only (no global config change).
export function quietProcess() {
  process.env.OMEGA_TELEMETRY = "0";
  process.env.DO_NOT_TRACK = "1";
}

export function reset(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

export const readJsonl = (f) => existsSync(f)
  ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
export const appendJsonl = (f, obj) => { mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, JSON.stringify(obj) + "\n"); };
export const countBy = (rows, key) => rows.reduce((m, r) => ((m[r[key]] = (m[r[key]] ?? 0) + 1), m), {});

/**
 * A deterministic, NON-idempotent step tool (every effect is a plain append).
 * - every call appends to executions.jsonl (raw count; reveals re-execution)
 * - its side effect appends to effects.jsonl
 * - crash: "before-effect" | "after-effect" — hard exit inside execute when crashStep === step and the flag file is absent
 */
export function stepTool(omega, dir, step, { crashStep, crash } = {}) {
  const execLog = join(dir, "executions.jsonl");
  const effects = join(dir, "effects.jsonl");
  const crashFlag = join(dir, `crashed-${step}.flag`);
  const maybeCrash = (where) => {
    if (crashStep === step && crash === where && !existsSync(crashFlag)) {
      appendFileSync(crashFlag, String(process.pid));
      console.log(`[crash] hard exit inside execute(${step}) ${where} (pid ${process.pid})`);
      process.exit(137);
    }
  };
  return omega.tool({
    name: `m0c_${step}`,
    description: `Deterministic non-idempotent M0-C step ${step}`,
    annotations: { idempotent: false },
    execute: () => {
      appendJsonl(execLog, { step, pid: process.pid, at: new Date().toISOString() });
      maybeCrash("before-effect");
      appendJsonl(effects, { key: `effect:${step}`, step, pid: process.pid });
      maybeCrash("after-effect");
      return { step, value: `${step}-done` };
    },
  });
}

export function tally(dir) {
  return {
    executions: countBy(readJsonl(join(dir, "executions.jsonl")), "step"),
    effects: countBy(readJsonl(join(dir, "effects.jsonl")), "step"),
  };
}

export function stepSummary(out) {
  return (out?.steps ?? []).filter((s) => s.kind === "tool").map((s) => ({
    id: s.nodeId, status: s.status,
    ...(s.error ? { error: String(s.error).slice(0, 240) } : {}),
    ...(s.toolResult?.metadata?.replayed ? { replayed: true } : {}),
  }));
}

/** Keep a run's results after the next clean reset: copies a results file to m0c/evidence/<name>. */
import { copyFileSync } from "node:fs";
export function archive(file, name) {
  const dest = join(ROOT, "evidence");
  mkdirSync(dest, { recursive: true });
  if (existsSync(file)) copyFileSync(file, join(dest, name));
}
