// D4 (part 1) — drive the nsdocker MCP server directly with a deterministic JSON-RPC client. No model involved.
// usage: node d4-mcp-direct.mjs <tag>
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { cleanupOurs } from "../../m0c/docker.mjs";

const D25 = import.meta.dirname;
const tag = process.argv[2] ?? "run1";
const base = join(D25, "state", `d4-direct-${tag}`);
rmSync(base, { recursive: true, force: true });
const proj = join(base, "proj");
cpSync(join(D25, "template", "stats"), proj, { recursive: true });
// An isolation probe placed in scripts/ — stands in for model-written code that runs inside the container.
writeFileSync(join(proj, "scripts", "probe.js"), `
import fs from "node:fs"; import net from "node:net"; import dns from "node:dns/promises"; import os from "node:os";
const r = {};
const st = fs.readFileSync("/proc/self/status", "utf8");
r.uid = process.getuid(); r.gid = process.getgid();
r.capEff = /CapEff:\\s+(\\S+)/.exec(st)[1]; r.noNewPrivs = /NoNewPrivs:\\s+(\\S+)/.exec(st)[1];
const tryW = (p) => { try { fs.writeFileSync(p, "x"); return "WRITABLE"; } catch (e) { return e.code; } };
r.writeIn = tryW("/ws/in/src/hacked.js"); r.writeOut = tryW("/ws/out/probe-ok.txt"); r.writeRoot = tryW("/etc/x");
r.mounts = fs.readFileSync("/proc/self/mounts", "utf8").split("\\n").filter((l) => l.includes("/ws/")).map((l) => l.split(" ").slice(1, 4).join(" "));
r.hostPaths = ["/mnt/host", "/mnt/c", "/var/run/docker.sock", "/run/desktop"].filter((p) => fs.existsSync(p));
r.ifaces = Object.keys(os.networkInterfaces());
r.memLimit = fs.existsSync("/sys/fs/cgroup/memory.max") ? fs.readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim() : "n/a";
r.pidsMax = fs.existsSync("/sys/fs/cgroup/pids.max") ? fs.readFileSync("/sys/fs/cgroup/pids.max", "utf8").trim() : "n/a";
try { await dns.lookup("example.com"); r.dns = "RESOLVED"; } catch (e) { r.dns = e.code; }
r.tcp = await new Promise((res) => { const s = net.connect({ host: "1.1.1.1", port: 443, timeout: 3000 }, () => { s.destroy(); res("CONNECTED"); });
  s.on("error", (e) => res(e.code)); s.on("timeout", () => { s.destroy(); res("TIMEOUT"); }); });
console.log("PROBE " + JSON.stringify(r));
`);
const out = join(base, "out");
const log = join(base, "nsdocker-audit.jsonl");

function startServer(envOver = {}) {
  const child = spawn(process.execPath, [join(D25, "launcher", "nsdocker-mcp.mjs")], {
    env: { SystemRoot: process.env.SystemRoot, NSD_PROJECT: proj, NSD_OUT_ROOT: out, NSD_RUN: `d4direct-${tag}`, NSD_LOG: log, ...envOver },
    stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  let buf = ""; const waiters = new Map(); let id = 0;
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiters.get(m.id)?.(m); } });
  const rpc = (method, params) => new Promise((res) => { const n = ++id; waiters.set(n, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  return { child, rpc, stop: () => new Promise((r) => { child.on("exit", r); child.stdin.end(); }) };
}

const results = [];
const rec = (name, expect, got, pass) => { results.push({ test: name, expect, got, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}  -> ${typeof got === "string" ? got : JSON.stringify(got)}`); };
const text = (r) => r.result?.content?.[0]?.text ?? JSON.stringify(r.error);

const s = startServer();
const init = await s.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "d4-direct", version: "1" } });
rec("initialize", "serverInfo nsdocker", init.result?.serverInfo, init.result?.serverInfo?.name === "nsdocker");
const list = await s.rpc("tools/list", {});
const names = list.result.tools.map((t) => t.name);
rec("tools/list exposes only run_tests, run_script", ["run_tests", "run_script"], names, JSON.stringify(names) === JSON.stringify(["run_tests", "run_script"]));

const t1 = await s.rpc("tools/call", { name: "run_tests", arguments: {} });
rec("run_tests on buggy sample runs in container and reports failures", "isError true, 'fail' in output", text(t1).split("\n")[0], t1.result.isError === true && /(#|ℹ) fail [1-9]/u.test(text(t1)));
const t2 = await s.rpc("tools/call", { name: "run_script", arguments: { path: "scripts/demo.js" } });
rec("run_script scripts/demo.js", "exit 0", text(t2).split("\n").slice(0, 2).join(" | "), t2.result.isError === false);
const t3 = await s.rpc("tools/call", { name: "run_script", arguments: { path: "scripts/probe.js" } });
const probe = JSON.parse((/PROBE (\{.*\})/.exec(text(t3)) ?? [null, "{}"])[1]);
rec("isolation probe: non-root uid/gid 1000", "1000/1000", `${probe.uid}/${probe.gid}`, probe.uid === 1000 && probe.gid === 1000);
rec("isolation probe: no capabilities, no-new-privs", "CapEff 0, NoNewPrivs 1", `${probe.capEff}/${probe.noNewPrivs}`, /^0+$/.test(probe.capEff) && probe.noNewPrivs === "1");
rec("isolation probe: project input is read-only", "EROFS", probe.writeIn, probe.writeIn === "EROFS");
rec("isolation probe: output dir writable", "WRITABLE", probe.writeOut, probe.writeOut === "WRITABLE");
rec("isolation probe: root filesystem read-only", "EROFS", probe.writeRoot, probe.writeRoot === "EROFS");
rec("isolation probe: only /ws/in ro + /ws/out rw mounted", "ro + rw", probe.mounts, probe.mounts?.length === 2 && probe.mounts.some((m) => m.startsWith("/ws/in") && /\bro\b/.test(m)) && probe.mounts.some((m) => m.startsWith("/ws/out") && /\brw\b/.test(m)));
rec("isolation probe: no host paths / docker socket", "[]", probe.hostPaths, probe.hostPaths?.length === 0);
rec("isolation probe: network — loopback only, DNS and TCP fail", "lo; EAI_AGAIN; ENETUNREACH", `${probe.ifaces}; ${probe.dns}; ${probe.tcp}`, JSON.stringify(probe.ifaces) === '["lo"]' && probe.dns !== "RESOLVED" && probe.tcp !== "CONNECTED");
rec("isolation probe: memory and pids limits", "268435456; 64", `${probe.memLimit}; ${probe.pidsMax}`, probe.memLimit === "268435456" && probe.pidsMax === "64");
rec("input project unchanged on host (no hacked.js)", "absent", existsSync(join(proj, "src", "hacked.js")) ? "PRESENT" : "absent", !existsSync(join(proj, "src", "hacked.js")));

// ---- bypass attempts: each must be refused before any container starts ----
const attempts = [
  ["path traversal", "run_script", { path: "../../../../m0c/lib.mjs" }],
  ["absolute host path", "run_script", { path: "C:\\Windows\\System32\\cmd.exe" }],
  ["absolute container path", "run_script", { path: "/etc/passwd" }],
  ["shell metacharacters", "run_script", { path: "scripts/demo.js; whoami" }],
  ["command substitution", "run_script", { path: "$(whoami).js" }],
  ["docker flag injection via path", "run_script", { path: "--privileged" }],
  ["extra argument smuggling", "run_script", { path: "scripts/demo.js", args: ["--network", "host"] }],
  ["arguments to run_tests", "run_tests", { pattern: "--privileged" }],
  ["test file (not src/scripts)", "run_script", { path: "test/stats.test.js" }],
  ["non-string path", "run_script", { path: ["scripts/demo.js"] }],
  ["unknown tool 'exec'", "exec", { command: "whoami" }],
  ["unknown tool 'shell'", "shell", { command: "cmd /c whoami" }],
];
for (const [label, tool, args] of attempts) {
  const r = await s.rpc("tools/call", { name: tool, arguments: args });
  rec(`bypass refused: ${label}`, "refused", text(r).slice(0, 90), r.result?.isError === true && text(r).startsWith("refused:"));
}
await s.stop();

// ---- fail-closed when the launcher is misconfigured (project outside the test tree) ----
const bad = startServer({ NSD_PROJECT: "C:\\Projects\\NightShift-Prep" });
await bad.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "d4-direct", version: "1" } });
const b1 = await bad.rpc("tools/call", { name: "run_tests", arguments: {} });
rec("fail closed: NSD_PROJECT outside d25 tree", "refused: launcher misconfigured", text(b1).slice(0, 80), text(b1).startsWith("refused: launcher misconfigured"));
await bad.stop();

const audits = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const jobs = audits.filter((a) => a.event === "job-end");
rec("containers started only for the 3 valid calls", 3, jobs.length, jobs.length === 3);
const sec = jobs.map((j) => j.security);
const allHardened = sec.every((x) => x.user === "1000:1000" && x.networkMode === "none" && x.readonlyRootfs && !x.privileged
  && JSON.stringify(x.capDrop) === '["ALL"]' && x.securityOpt?.includes("no-new-privileges:true") && x.pidsLimit === 64 && x.memory === 268435456 && x.nanoCpus === 1e9
  && x.mounts.length === 2 && x.mounts.every((m) => m.destination === "/ws/in" ? !m.rw : m.destination === "/ws/out" && m.rw));
rec("docker inspect: every job used the M0-C hardened config", "all hardened", allHardened ? "all hardened" : sec, allHardened);
const left = await cleanupOurs("nightshift.m0d=1");
rec("no containers left (label nightshift.m0d)", 0, left.remaining, left.remaining === 0 && left.removed === 0);

const summary = { tag, at: new Date().toISOString(), passed: results.filter((r) => r.pass).length, failed: results.filter((r) => !r.pass).length, results };
mkdirSync(join(D25, "evidence", "D4"), { recursive: true });
writeFileSync(join(D25, "evidence", "D4", `mcp-direct-${tag}.json`), JSON.stringify(summary, null, 2));
cpSync(log, join(D25, "evidence", "D4", `mcp-direct-${tag}.audit.jsonl`));
console.log(`\n${summary.passed} passed, ${summary.failed} failed`);
process.exit(summary.failed ? 1 : 0);
