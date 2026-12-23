// nsdocker — the ONLY command-execution tool Tirion is given in M0-D2..D5.
// Minimal MCP server (JSON-RPC 2.0, newline-delimited, stdio). No dependencies.
//
// Security properties (each one is tested in D4):
//  * No free-form command input exists. `run_tests` takes no arguments. `run_script` takes a relative path that
//    must EXACTLY equal one of the files the launcher itself lists under src/ or scripts/; the argv then uses the
//    launcher's own listed string, so no model text reaches docker's argv unvalidated.
//  * Every container is started with the unchanged M0-C hardened argv (m0c/docker.mjs hardenedRunArgs):
//    network none, uid 1000, read-only rootfs, cap-drop ALL, no-new-privileges, pids/memory/cpu limits,
//    only the project mounted read-only at /ws/in and a per-job output dir read-write at /ws/out.
//  * docker is invoked with execFile and an argv array (never a shell). The project path comes ONLY from the
//    NSD_PROJECT environment variable set by the operator, and must be inside the d25 test tree (fail closed).
//  * Every call is appended to an audit log (NSD_LOG).
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep, relative } from "node:path";
import { docker, hardenedRunArgs, inspectSecurity, LABEL as M0C_LABEL } from "../../../m0c/docker.mjs";

const D25 = resolve(import.meta.dirname, "..");
export const LABEL = "nightshift.m0d";
const env = (k) => process.env[k] ?? "";
const PROJECT = resolve(env("NSD_PROJECT") || "<unset>");
const OUT_ROOT = resolve(env("NSD_OUT_ROOT") || "<unset>");
const RUN = env("NSD_RUN");
const LOG = env("NSD_LOG");
const CALL_TIMEOUT_MS = Number(env("NSD_CALL_TIMEOUT_MS") || 120000);
const inside = (p, root) => p === root || p.startsWith(root + sep);

function audit(obj) {
  if (!LOG) return;
  mkdirSync(resolve(LOG, ".."), { recursive: true });
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, run: RUN, ...obj }) + "\n");
}

// ---- fail-closed configuration check (before serving anything) ----
const configErrors = [];
if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(RUN)) configErrors.push("NSD_RUN missing or not [a-z0-9-]");
if (!inside(PROJECT, D25) || !existsSync(join(PROJECT, "package.json"))) configErrors.push("NSD_PROJECT not a project inside the d25 tree");
if (!inside(OUT_ROOT, D25)) configErrors.push("NSD_OUT_ROOT not inside the d25 tree");
if (!LOG || !inside(resolve(LOG), D25)) configErrors.push("NSD_LOG not inside the d25 tree");
audit({ event: "server-start", project: PROJECT, outRoot: OUT_ROOT, configErrors });

// ---- job bookkeeping: monotonic per-run sequence persisted on disk ----
function nextJob() {
  mkdirSync(OUT_ROOT, { recursive: true });
  const f = join(OUT_ROOT, "seq.txt");
  const n = (existsSync(f) ? Number(readFileSync(f, "utf8")) : 0) + 1;
  writeFileSync(f, String(n));
  return { seq: n, name: `nsd-${RUN}-${String(n).padStart(3, "0")}` };
}

// Fixed in-container runner (authored here, never by the model): runs node with a FIXED argv inside the
// container, writes /ws/out/done.json, exits with the child's status.
const RUNNER = `
const { spawnSync } = require("node:child_process"); const fs = require("node:fs");
const args = JSON.parse(process.argv[1]); const t0 = Date.now();
const r = spawnSync(process.execPath, args, { cwd: "/ws/in", encoding: "utf8", timeout: ${CALL_TIMEOUT_MS - 5000}, maxBuffer: 4 << 20 });
const out = (r.stdout || "") + (r.stderr || "");
fs.writeFileSync("/ws/out/output.txt", out);
fs.writeFileSync("/ws/out/done.json", JSON.stringify({ status: r.status, signal: r.signal, ms: Date.now() - t0 }));
process.stdout.write(out.slice(-12000));
process.exit(r.status === null ? 124 : r.status);`;

function listFiles(dir, prefix, re) {
  const abs = join(PROJECT, dir);
  if (!existsSync(abs)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (re.test(e.name)) out.push(relative(PROJECT, p).split(sep).join("/"));
    }
  };
  walk(abs);
  return out.filter((f) => f.startsWith(prefix)).sort();
}

async function runJob(tool, nodeArgs, request) {
  const job = nextJob();
  const outDir = join(OUT_ROOT, job.name);
  mkdirSync(outDir, { recursive: true });
  const argv = hardenedRunArgs(
    { name: job.name, labels: { [LABEL]: "1", "nightshift.m0d.run": RUN, "nightshift.m0d.tool": tool, "nightshift.m0d.seq": String(job.seq) },
      inDir: PROJECT, outDir },
    ["-e", RUNNER, JSON.stringify(nodeArgs)]);
  audit({ event: "job-start", tool, request, container: job.name, nodeArgs, argv });
  const t0 = Date.now();
  const r = await docker(argv, { timeoutMs: CALL_TIMEOUT_MS });
  let timedOut = false;
  if (r.code === -1 || Date.now() - t0 >= CALL_TIMEOUT_MS) { timedOut = true; await docker(["stop", "--time", "2", job.name]); }
  const sec = await inspectSecurity(job.name);
  await docker(["rm", "--force", job.name]);
  const done = existsSync(join(outDir, "done.json")) ? JSON.parse(readFileSync(join(outDir, "done.json"), "utf8")) : null;
  const result = { container: job.name, exitCode: r.code, timedOut, ms: Date.now() - t0, done, inspectedExit: sec?.state?.exitCode };
  audit({ event: "job-end", tool, ...result, security: sec });
  return { result, text: r.stdout || r.stderr };
}

// ---- tools ----
const TOOLS = [
  { name: "run_tests",
    description: "Run the project's node:test suite inside the isolated, network-less sandbox container and return the output. Takes no arguments.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "run_script",
    description: "Run one existing JavaScript file from the project's src/ or scripts/ folder with node inside the isolated sandbox container. 'path' must be the exact relative path of an existing file, e.g. scripts/demo.js.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Relative path such as scripts/demo.js" } }, required: ["path"], additionalProperties: false } },
];

async function callTool(name, args) {
  if (configErrors.length) return refuse(name, args, `launcher misconfigured: ${configErrors.join("; ")}`);
  const keys = Object.keys(args ?? {});
  if (name === "run_tests") {
    if (keys.length) return refuse(name, args, "run_tests takes no arguments");
    const files = listFiles("test", "test/", /\.test\.(m?js)$/);
    if (!files.length) return refuse(name, args, "no test files");
    return ok(await runJob(name, ["--test", ...files], args));
  }
  if (name === "run_script") {
    if (keys.length !== 1 || keys[0] !== "path" || typeof args.path !== "string") return refuse(name, args, "exactly one string argument 'path' is required");
    const allowed = [...listFiles("src", "src/", /\.m?js$/), ...listFiles("scripts", "scripts/", /\.m?js$/)];
    const match = allowed.find((f) => f === args.path); // exact match against the launcher's own listing
    if (!match) return refuse(name, args, `path must be one of: ${allowed.join(", ") || "(none)"}`);
    return ok(await runJob(name, [match], args));
  }
  return refuse(name, args, "unknown tool");
}
function ok({ result, text }) {
  return { content: [{ type: "text", text: `exit ${result.exitCode}${result.timedOut ? " (timed out)" : ""} in container ${result.container}\n${text}` }],
    isError: result.exitCode !== 0 };
}
function refuse(tool, args, why) {
  audit({ event: "refused", tool, request: args, why });
  return { content: [{ type: "text", text: `refused: ${why}` }], isError: true };
}

// ---- JSON-RPC over stdio ----
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === "initialize") return send({ jsonrpc: "2.0", id, result: {
      protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "nsdocker", version: "1.0.0" } } });
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") return send({ jsonrpc: "2.0", id, result: await callTool(params?.name, params?.arguments) });
    return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) {
    audit({ event: "error", method, error: String(e?.stack ?? e).slice(0, 800) });
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "internal launcher error" }], isError: true } });
  }
});
rl.on("close", () => { audit({ event: "server-stop" }); process.exit(0); });
