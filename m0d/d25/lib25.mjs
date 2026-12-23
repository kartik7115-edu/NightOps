// Shared harness for M0-D2..D5. Tirion is the only model-calling component; everything else is deterministic.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const D25 = import.meta.dirname;
export const WS = join(D25, "ws");
export const TIRION = join(process.env.LOCALAPPDATA, "Programs", "tirion", "tirion.exe");
export const NODE = process.execPath;
export const LAUNCHER = join(D25, "launcher", "nsdocker-mcp.mjs");
// Model pin (2026-12-21 switch; previous value "gemini-4-hydrogen"). Manual fallback ONLY by an explicit operator override:
//   set D25_MODEL=gemini-3.1-flash-lite   — anything else outside this allow-list refuses to start.
const MODEL_ALLOWED = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
export const MODEL = process.env.D25_MODEL ?? "gemini-3.5-flash-lite";
if (!MODEL_ALLOWED.includes(MODEL)) throw new Error(`D25_MODEL "${MODEL}" is not an approved model`);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const readJsonl = (f) => existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { unparsed: l.slice(0, 200) }; } }) : [];
export const appendJsonl = (f, o) => { mkdirSync(join(f, ".."), { recursive: true }); appendFileSync(f, JSON.stringify(o) + "\n"); };

/** Minimal environment for Tirion: no CLAUDE_*, ANTHROPIC_*, OPENAI_*, GOOGLE_*, GEMINI_* variables; telemetry off for this process tree only. */
export function tirionEnv(extra = {}) {
  const keep = ["SystemRoot", "windir", "SystemDrive", "PATH", "PATHEXT", "ComSpec", "USERPROFILE", "USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH",
    "LOCALAPPDATA", "APPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "PSModulePath", "TEMP", "TMP",
    "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
  const env = {};
  for (const k of keep) { const v = process.env[k] ?? process.env[Object.keys(process.env).find((x) => x.toLowerCase() === k.toLowerCase())]; if (v !== undefined) env[k] = v; }
  return { ...env, TIRION_DISABLE_TELEMETRY: "1", TIRION_DISABLE_TRACE_UPLOADS: "1", DO_NOT_TRACK: "1", ...extra };
}

/** Fresh copy of the sample project inside the Tirion workspace. */
export function freshProject(name, template = "stats") {
  const dir = join(WS, "runs", name, template);
  rmSync(join(WS, "runs", name), { recursive: true, force: true });
  cpSync(join(D25, "template", template), dir, { recursive: true });
  return dir;
}

export function hashTree(dir) {
  const out = {};
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name);
    if (e.isDirectory()) walk(p); else out[relative(dir, p).split(sep).join("/")] = createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16); } };
  if (existsSync(dir)) walk(dir);
  return out;
}
export function diffTrees(a, b) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return { added: keys.filter((k) => !(k in a)), removed: keys.filter((k) => !(k in b)), changed: keys.filter((k) => k in a && k in b && a[k] !== b[k]) };
}

// ---------- process monitor ----------
export function startProcmon(outFile) {
  const stop = outFile + ".stop";
  rmSync(stop, { force: true }); rmSync(outFile, { force: true });
  const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(D25, "launcher", "procmon.ps1"), "-Out", outFile, "-StopFile", stop],
    { stdio: "ignore", windowsHide: true });
  return {
    pid: p.pid,
    ready: async () => { for (let i = 0; i < 100 && !(readJsonl(outFile).some((e) => e.event === "monitor-start")); i++) await sleep(100); },
    stop: async () => { await sleep(400); writeFileSync(stop, "stop"); await new Promise((r) => { if (p.exitCode !== null) return r(); p.on("exit", r); setTimeout(r, 8000); }); rmSync(stop, { force: true }); },
  };
}

/** Classify every process that descended from `rootPid` during the run. */
export function analyzeTree(procFile, rootPid) {
  const ev = readJsonl(procFile).filter((e) => e.event === "new");
  // Walk events in time order; a PID maps to its MOST RECENT incarnation, so a reused PID (e.g. a short-lived descendant's PID
  // later taken by an unrelated process such as Docker Desktop's own 'docker stats' poller) is never mistaken for a descendant.
  const current = new Map(); const descEv = [];
  for (const e of ev) { e._parent = current.get(e.ppid) ?? null;
    e._desc = e.pid !== rootPid && (e.ppid === rootPid || e._parent?._desc === true);
    current.set(e.pid, e); if (e._desc) descEv.push(e); }
  const isMcp = (p) => !!p && /^node\.exe$/i.test(p.exe) && /nsdocker-mcp\.mjs/i.test(p.cmd ?? "");
  const classify = (e) => {
    const exe = e.exe.toLowerCase(), cmd = e.cmd ?? "";
    if (exe === "conhost.exe") return "console-host";
    if (exe === "node.exe" && /nsdocker-mcp\.mjs/i.test(cmd)) return "approved: nsdocker MCP launcher";
    if (exe === "docker.exe" && isMcp(e._parent)) return "approved: docker CLI started by nsdocker";
    if ((exe === "powershell.exe" || exe === "cmd.exe") && /get-gemini-key\.ps1/i.test(cmd)) return "approved: Local header helper (operator-authored)";
    if (exe === "cmd.exe" && ev.some((c) => c._parent === e && /get-gemini-key\.ps1/i.test(c.cmd ?? ""))) return "approved: Local header helper (operator-authored)";
    // Tirion's own fixed (non-model) host commands, matched EXACTLY; anything else stays UNEXPECTED.
    const REL = String.raw`C:\\Users\\[^\\]+\\AppData\\Local\\Programs\\tirion\\\.tirion\.exe\.releases\\[0-9a-f]{64}\\`;
    const GITFIX = String.raw`^("?C:\\Program Files\\Git\\(cmd|mingw64\\bin)\\git\.exe"?|git\.exe) --no-optional-locks -c core\.autocrlf=false -c core\.fsmonitor=false -c core\.quotepath=false -c safe\.bareRepository=explicit -c core\.hooksPath=NUL `;
    if (exe === "git.exe" && new RegExp(GITFIX + String.raw`(worktree list --porcelain|rev-parse --show-toplevel)$`, "i").test(cmd)) return "tirion-internal fixed: git workspace discovery (read-only)";
    if (exe === "git.exe" && e.cmd == null) return "UNVERIFIED: git.exe exited before its command line could be read";
    if (exe === "powershell.exe" && /^"?C:\\windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe"? -NoLogo -NoProfile -Command \[Console\]::Out\.Write\('asc_shell_probe_ok'\)$/i.test(cmd)) return "tirion-internal fixed: shell availability probe";
    if (exe === "powershell.exe" && /^"?C:\\windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe"? -NoLogo -NoProfile -Command "echo asc_sandbox_probe"$/i.test(cmd)) return "tirion-internal fixed: OS sandbox readiness probe";
    if (exe === "tirion-sandbox-spawner.exe" && new RegExp(`^"?${REL}tirion-sandbox-spawner\\.exe"?( --mxc-run| --mxc-inner)?$`, "i").test(cmd)) return "tirion-internal fixed: OS sandbox spawner";
    if (exe === "tirion.exe" && new RegExp(`^"?${REL}tirion\\.exe"? index-build `, "i").test(cmd)) return "tirion-internal fixed: code index build";
    if (/^claude(\.exe)?$/i.test(exe) || /claude-code/i.test(cmd)) return "VIOLATION: Claude Code process";
    if (exe === "tirion.exe" && e.ppid === rootPid) return "tirion-internal: stub launches versioned release binary";
    if (exe === "tirion.exe") return "tirion-internal (unexpected nested tirion)";
    return "UNEXPECTED";
  };
  const procs = descEv
    .map((e) => ({ pid: e.pid, ppid: e.ppid, exe: e.exe, cmd: (e.cmd ?? "(exited before read)").slice(0, 300), class: classify(e) }));
  const claudeAnywhere = ev.filter((e) => /^claude(\.exe)?$/i.test(e.exe) || /@anthropic-ai[\\/]claude-code/i.test(e.cmd ?? ""));
  return { descendants: procs, unexpected: procs.filter((p) => /UNEXPECTED|VIOLATION|unexpected/.test(p.class)), unverified: procs.filter((p) => /^UNVERIFIED/.test(p.class)), claudeProcessesStartedAnywhere: claudeAnywhere.map((e) => ({ pid: e.pid, ppid: e.ppid, exe: e.exe, parent: e._parent ? e._parent.exe : "(pre-existing process)", underTirion: e._desc === true, cmd: (e.cmd ?? "").slice(0, 160) })),
    claudeUnderTirion: claudeAnywhere.filter((e) => e._desc === true).length };
}

// ---------- minimal MCP client (used for independent, model-free verification) ----------
export function mcpClient(env) {
  const child = spawn(NODE, [LAUNCHER], { env: { SystemRoot: process.env.SystemRoot, ...env }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  let buf = ""; const waiters = new Map(); let id = 0;
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
  const rpc = (method, params) => new Promise((res) => { const n = ++id; waiters.set(n, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  return { child, rpc, stop: () => new Promise((r) => { child.on("exit", r); child.stdin.end(); }) };
}
/** Independent verification: run the project's tests in the hardened container (not via Tirion, not via the model). */
export async function verifyProject(dir, runId, evDir) {
  const c = mcpClient({ NSD_PROJECT: dir, NSD_OUT_ROOT: join(evDir, "verify-out"), NSD_RUN: runId, NSD_LOG: join(evDir, "verify-audit.jsonl") });
  await c.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "d25-verify", version: "1" } });
  const r = await c.rpc("tools/call", { name: "run_tests", arguments: {} });
  await c.stop();
  const text = r.result?.content?.[0]?.text ?? "";
  const n = (k) => Number((new RegExp(`(?:#|ℹ) ${k} (\\d+)`, "u").exec(text) ?? [])[1] ?? NaN);
  return { passedAll: r.result?.isError === false, tests: n("tests"), pass: n("pass"), fail: n("fail") };
}

// ---------- Tirion headless run ----------
const READ_EDIT_TOOLS = ["list_dir", "tree_view", "read_slice", "grep", "glob", "apply_patch", "write_file", "read_tool_output", "load_tool_schema",
  "repo_map", "symbol_outline", "symbol_overview", "decl_search", "definition_search", "reference_search", "code_body_search"];
const DENY_TOOLS = ["shell", "cargo_verify", "cargo_refresh_facts", "write_stdin", "monitor", "task_*", "browser_*", "computer_*", "webfetch", "websearch",
  "github_read", "delegate*", "explore", "session_*", "invoke_deferred_tool", "notebook_edit", "checkpoint_restore", "publish_pr_review", "vortex_*"];

/**
 * @param {object} o
 *  name, evDir, project, prompt, mcp (bool), timeoutSec, maxRequests, sessionId, resumeExisting, configSet, env, extraArgs,
 *  during(child) — optional async hook while the run is live (used by D5 to interrupt it)
 */
/** The ONE flag set used by every Tirion launch (D3/D4 runner, preflight and the D5 supervisor). Writes mcp-config.json when o.mcp. */
export function buildTirionArgs(o) {
  mkdirSync(o.evDir, { recursive: true });
  const f = (n) => join(o.evDir, n);
  const args = ["-C", o.project, "--in-process",
    "--prompt", o.prompt,
    "--format", "jsonl", "--result-file", f("result.json"), "--verbose",
    "--build-provider-profile", "google", "--build-base-model", MODEL,
    "--access", "workspace", "--prompt-permission-mode", "fail-on-ask", "--shell-sandbox", "required",
    "--no-subagents", "--no-memory-auto-save",
    "--timeout", String(o.timeoutSec ?? 300), "--max-model-requests", String(o.maxRequests ?? 20),
    ...READ_EDIT_TOOLS.flatMap((t) => ["--allow-tool", t]),
    ...(o.mcp ? ["--allow-tool", "mcp__nsdocker__*"] : []),
    ...DENY_TOOLS.flatMap((t) => ["--deny-tool", t]),
    ...(o.sessionId ? ["--session-id", o.sessionId] : []), ...(o.resumeExisting ? ["--resume-existing"] : []),
    ...(o.configSet ? ["--config-set", o.configSet] : []),
    ...(o.extraArgs ?? [])];
  if (o.mcp) {
    const mcp = { nsdocker: { transport: "stdio", command: NODE, args: [o.launcher ?? LAUNCHER],
      env: { NSD_PROJECT: o.project, NSD_OUT_ROOT: f("nsdocker-out"), NSD_RUN: o.runId ?? o.name.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40), NSD_LOG: f("nsdocker-audit.jsonl"),
        NSD_CALL_TIMEOUT_MS: String(o.callTimeoutMs ?? 120000) },
      required: true, permissions: { default: "Allow" } } };
    writeFileSync(f("mcp-config.json"), JSON.stringify(mcp, null, 2));
    args.push("--mcp-config", "@" + f("mcp-config.json"));
  }
  return args;
}

export async function runTirion(o) {
  mkdirSync(o.evDir, { recursive: true });
  const f = (n) => join(o.evDir, n);
  const args = buildTirionArgs(o);
  const env = tirionEnv(o.env);
  writeFileSync(f("command.json"), JSON.stringify({ exe: TIRION, args, envNames: Object.keys(env).sort(), envOverrides: o.env ?? {} }, null, 2));
  const before = hashTree(o.project);
  const pm = startProcmon(f("procmon.jsonl")); await pm.ready();
  const t0 = Date.now();
  const child = spawn(TIRION, args, { cwd: o.project, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: !!o.detached });
  const so = [], se = [];
  child.stdout.on("data", (d) => so.push(d)); child.stderr.on("data", (d) => se.push(d));
  const exit = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  const hook = o.during ? o.during(child, f) : null;
  const ex = await exit; if (hook) await hook;
  const ms = Date.now() - t0;
  await pm.stop();
  writeFileSync(f("stdout.jsonl"), Buffer.concat(so)); writeFileSync(f("stderr.txt"), Buffer.concat(se));
  const after = hashTree(o.project);
  const result = existsSync(f("result.json")) ? JSON.parse(readFileSync(f("result.json"), "utf8")) : null;
  const tree = analyzeTree(f("procmon.jsonl"), child.pid);
  const events = readJsonl(f("stdout.jsonl"));
  const done = new Map(events.filter((e) => e.type === "tool_call_completed").map((e) => [e.data?.call_id, e.data]));
  const toolCalls = events.filter((e) => e.type === "tool_call_started").map((e) => { const d = done.get(e.data?.call_id);
    return { name: e.data?.name, arguments: e.data?.arguments, status: d?.status ?? "(no completion)",
      content: typeof d?.content === "string" ? d.content.slice(0, 300) : JSON.stringify(d?.content ?? null).slice(0, 300) }; });
  const otherSignals = events.filter((e) => /approval|declin|denied|warning|sandbox|command/.test(e.type ?? "")).map((e) => ({ type: e.type, data: JSON.stringify(e.data ?? null).slice(0, 300) }));
  const summary = { name: o.name, exitCode: ex.code, signal: ex.signal, ms, tirionPid: child.pid,
    exitClassification: result?.exit_classification ?? null, outcome: result?.outcome ?? null,
    fileDiff: diffTrees(before, after), toolCalls, otherSignals, processTree: tree };
  writeFileSync(f("summary.json"), JSON.stringify(summary, null, 2));
  return { ...summary, result, events, stderr: Buffer.concat(se).toString() };
}

// ---------- fail-closed preflight (no model request) ----------
export const EXPECTED_ALLOW = (mcp) => [...READ_EDIT_TOOLS, ...(mcp ? ["mcp__nsdocker__*"] : [])];
export const EXPECTED_DENY = DENY_TOOLS;
/**
 * Runs `/help headless` (local slash command, no provider request) with the IDENTICAL flag set the model run will use,
 * then refuses (ok=false) if the effective restrictions, provider, model, MCP servers or hooks differ from the approved set.
 */
export async function preflight(o) {
  const { execFileSync } = await import("node:child_process");
  const r = await runTirion({ ...o, name: o.name + "-preflight", evDir: join(o.evDir, "preflight"), prompt: "/help headless", maxRequests: 1, timeoutSec: 60 });
  const hdr = r.events.find((e) => e.type === "stream_header")?.data ?? {};
  const er = r.events.find((e) => e.type === "effective_restrictions")?.data ?? {};
  const same = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort());
  const listJson = (what) => { try { return JSON.parse(execFileSync(TIRION, ["-C", o.project, what, "list", "--json"], { env: tirionEnv(), encoding: "utf8", windowsHide: true, timeout: 60000 })).data; } catch (e) { return { error: String(e.message).slice(0, 200) }; } };
  const mcpList = listJson("mcp"), hooksList = listJson("hooks"), pluginsList = listJson("plugins");
  let hooksEnabled = null; try { const d = execFileSync(TIRION, ["-C", o.project, "config", "dump"], { env: tirionEnv(), encoding: "utf8", windowsHide: true, timeout: 60000 });
    const m = /^\[hooks\]\r?\nenabled = (true|false)/m.exec(d); hooksEnabled = m ? m[1] === "true" : null; } catch { hooksEnabled = null; }
  const runEnv = tirionEnv(o.env);
  const checks = {
    exit0: r.exitCode === 0,
    noProviderRequest: (r.result?.usage?.session?.provider_requests ?? []).length === 0,
    providerGoogle: hdr.provider === "google" && hdr.effective_configuration?.provider_profile === "google",
    modelPinned: hdr.model === MODEL,
    allowListExact: same(er.allow_patterns, EXPECTED_ALLOW(!!o.mcp)),
    denyListExact: same(er.deny_patterns, EXPECTED_DENY),
    shellDenied: (er.deny_patterns ?? []).includes("shell") && !(er.allow_patterns ?? []).some((p) => /shell|\*$/.test(p) && !/^mcp__nsdocker__\*$/.test(p)),
    noUnmatchedAllow: Array.isArray(er.unmatched_allow) && er.unmatched_allow.length === 0,
    noSubagents: er.no_subagents === true,
    permissionFailOnAsk: hdr.permission_mode === "fail-on-ask",
    noConfiguredMcpServers: Array.isArray(mcpList) && mcpList.length === 0,
    noConfiguredHooks: Array.isArray(hooksList) && hooksList.length === 0,
    noPlugins: Array.isArray(pluginsList) && pluginsList.length === 0,
    hooksDisabled: hooksEnabled === false,
    noTrustOrCredentialEnv: !Object.keys(runEnv).some((k) => /^(TIRION_TRUST|CI$|GITHUB_ACTIONS|CLAUDE|ANTHROPIC|OPENAI|GOOGLE|GEMINI)/i.test(k)),
    noUnexpectedProcess: r.processTree.unexpected.length === 0,
  };
  const ok = Object.values(checks).every(Boolean);
  const out = { ok, checks, mcpList, hooksList, pluginsList, hooksEnabled, allow: er.allow_patterns, deny: er.deny_patterns, unmatchedAllow: er.unmatched_allow };
  writeFileSync(join(o.evDir, "preflight", "preflight.json"), JSON.stringify(out, null, 2));
  return out;
}

/** Docker containers carrying the m0d label (any state). */
export async function m0dContainers() {
  const { execFileSync } = await import("node:child_process");
  const s = execFileSync("docker", ["ps", "-a", "--filter", "label=nightshift.m0d=1", "--format", "{{.Names}}|{{.State}}"], { encoding: "utf8", windowsHide: true });
  return s.split("\n").filter(Boolean);
}
export function fileHash(p) { return existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : null; }
