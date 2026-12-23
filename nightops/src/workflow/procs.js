// @ts-check
// Liveness from systems of record (OS process table, Docker), shared by the workflow host and the batch runner.
// Read-only: nothing here starts, stops or signals a process or container.
import { execFileSync, spawnSync } from "node:child_process";

/** All processes with their command lines (Windows CIM). Throws if the query fails: callers must fail closed. */
export function processTable() {
  if (process.platform !== "win32") return [];
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"],
  { encoding: "utf8", windowsHide: true, env: { SystemRoot: process.env.SystemRoot }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error("process query failed; refusing to decide without it");
  return [].concat(JSON.parse(r.stdout || "[]")).filter((p) => p.CommandLine);
}

/** NightOps host processes executing a run (or any run when runId is omitted), and Tirion processes of a run slug. */
export function liveRunProcesses({ runId, slug } = {}, table = processTable()) {
  const hostRe = new RegExp(`host\\.js"?\\s+(run|guarded)\\s.*${runId ?? "run_"}`);
  const tirionRe = slug ? new RegExp(`${slug}-a\\d+`) : null;
  return table.filter((p) => p.ProcessId !== process.pid && (hostRe.test(p.CommandLine) || (tirionRe && tirionRe.test(p.CommandLine) && /tirion/i.test(p.CommandLine))))
    .map((p) => ({ pid: p.ProcessId, kind: hostRe.test(p.CommandLine) ? "host" : "tirion" }));
}

/** Batch runner processes other than this one. */
export const liveBatchRunners = (table = processTable()) =>
  table.filter((p) => p.ProcessId !== process.pid && /batch\.js"?\s+(start|continue)\s/.test(p.CommandLine)).map((p) => ({ pid: p.ProcessId, kind: "batch" }));

/** Containers started by the frozen launcher for a run slug (names nsd-<slug>-...). Live mode only. */
export function slugContainers(slug) {
  return execFileSync("docker", ["ps", "-a", "--filter", `name=nsd-${slug}-`, "--format", "{{.Names}}|{{.State}}"], { encoding: "utf8", windowsHide: true })
    .split("\n").filter(Boolean).map((l) => { const [name, state] = l.split("|"); return { name, state }; });
}
