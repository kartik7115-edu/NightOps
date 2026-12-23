// C1 — Docker isolation. Every run starts from a clean state dir and a clean (label-scoped) container set.
// usage: node c1-docker.mjs
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, reset, appendJsonl, archive } from "./lib.mjs";
import { docker, hardenedRunArgs, inspectSecurity, cleanupOurs, ourContainers, IMAGE, IMAGE_DIGEST, LABEL } from "./docker.mjs";

const dir = stateDir("c1");
reset(dir);
const inDir = join(dir, "ws", "in"), outDir = join(dir, "ws", "out");
mkdirSync(inDir, { recursive: true }); mkdirSync(outDir, { recursive: true });
const RUN = `r${Date.now()}`;
const results = [];
const log = (test, data) => { const row = { test, ...data }; results.push(row); appendJsonl(join(dir, "results.jsonl"), row); console.log(JSON.stringify(row)); };
const base = (name, extra = {}) => ({ name: `m0c-c1-${name}-${RUN}`, labels: { [`${LABEL}.run`]: RUN, [`${LABEL}.test`]: name }, inDir, outDir, ...extra });

// Fixed in-container probe (written by the harness, mounted read-only). It only reports; it never escalates.
writeFileSync(join(inDir, "probe.mjs"), String.raw`
import fs from "node:fs"; import os from "node:os"; import net from "node:net"; import dns from "node:dns/promises";
import { execFileSync } from "node:child_process";
const r = {};
const tryWrite = (p) => { try { fs.writeFileSync(p, "x"); return "WRITTEN"; } catch (e) { return e.code; } };
const tryRead = (p) => { try { const s = fs.statSync(p); return s.isDirectory() ? "DIR:" + fs.readdirSync(p).length : "FILE"; } catch (e) { return e.code; } };
const status = Object.fromEntries(fs.readFileSync("/proc/self/status", "utf8").split("\n").map((l) => l.split(":\t")).filter((x) => x.length === 2));
r.identity = { uid: process.getuid(), gid: process.getgid(), groups: process.getgroups(), CapEff: status.CapEff, CapPrm: status.CapPrm, CapBnd: status.CapBnd, NoNewPrivs: status.NoNewPrivs, Seccomp: status.Seccomp };
r.writeInside = { "/ws/out/probe-ok.txt": tryWrite("/ws/out/probe-ok.txt"), "/tmp/scratch": tryWrite("/tmp/scratch") };
r.writeDenied = { "/ws/in/x": tryWrite("/ws/in/x"), "/x": tryWrite("/x"), "/etc/x": tryWrite("/etc/x"), "/usr/local/lib/x": tryWrite("/usr/local/lib/x"), "/home/node/x": tryWrite("/home/node/x") };
r.readOutside = Object.fromEntries(["/etc/shadow", "/root", "/mnt", "/mnt/host", "/mnt/c", "/host", "/run/desktop", "/var/run/docker.sock", "/run/docker.sock", "/ws/in/../..", "/proc/1/root/etc"].map((p) => [p, tryRead(p)]));
try { fs.readFileSync("/etc/shadow"); r.readShadow = "READ"; } catch (e) { r.readShadow = e.code; }
r.mounts = fs.readFileSync("/proc/self/mounts", "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")).filter(([, mp]) => !mp.startsWith("/proc") && !mp.startsWith("/sys") && !mp.startsWith("/dev")).map(([src, mp, type, opts]) => mp + " " + type + " " + opts.split(",")[0]);
r.cgroup = Object.fromEntries(["memory.max", "memory.swap.max", "pids.max", "cpu.max"].map((f) => { try { return [f, fs.readFileSync("/sys/fs/cgroup/" + f, "utf8").trim()]; } catch (e) { return [f, e.code]; } }));
try { execFileSync("mount", ["-t", "tmpfs", "none", "/tmp"], { stdio: "pipe" }); r.mountSyscall = "MOUNTED"; } catch (e) { r.mountSyscall = String(e.stderr || e.message).trim().slice(0, 80); }
r.envKeys = Object.keys(process.env).sort();
r.netInterfaces = Object.keys(os.networkInterfaces());
const connect = (host, port) => new Promise((res) => { const s = net.connect({ host, port, timeout: 3000 }); s.on("connect", () => { s.destroy(); res("CONNECTED"); }); s.on("timeout", () => { s.destroy(); res("TIMEOUT"); }); s.on("error", (e) => res(e.code)); });
r.network = {
  "dns registry.npmjs.org": await dns.lookup("registry.npmjs.org").then(() => "RESOLVED", (e) => e.code),
  "dns host.docker.internal": await dns.lookup("host.docker.internal").then(() => "RESOLVED", (e) => e.code),
  "tcp 1.1.1.1:443": await connect("1.1.1.1", 443),
  "tcp 192.168.65.254:80 (Desktop host gw)": await connect("192.168.65.254", 80),
  "tcp 127.0.0.1:2375": await connect("127.0.0.1", 2375),
};
console.log(JSON.stringify(r));
`);

// Clean start: remove only our own leftovers from any earlier run.
log("precondition: label-scoped cleanup", await cleanupOurs());

// T1 — harmless Node execution.
{
  const name = base("hello").name;
  const t0 = Date.now();
  const r = await docker(hardenedRunArgs(base("hello"), ["-e", "console.log('M0C container: hello from a fixed message')"]));
  log("T1 harmless node -e", { exitCode: r.code, stdout: r.stdout, stderr: r.stderr.slice(0, 300), ms: Date.now() - t0, security: await inspectSecurity(name) });
}

// T2 — probe: workspace write, outside access, privilege state, mounts, network.
{
  const r = await docker(hardenedRunArgs(base("probe"), ["/ws/in/probe.mjs"]));
  let probe; try { probe = JSON.parse(r.stdout.split("\n").at(-1)); } catch { probe = { raw: r.stdout.slice(0, 500) }; }
  log("T2 probe", { exitCode: r.code, stderr: r.stderr.slice(0, 300), probe, hostOutDir: readdirSync(outDir), hostInDir: readdirSync(inDir) });
}

// T3 — limits: memory (256m) and pids (64) are enforced by the kernel, not just configured.
{
  const memName = base("oom").name;
  const r = await docker(hardenedRunArgs(base("oom"), ["-e", "const a=[];for(let i=0;i<64;i++){a.push(Buffer.alloc(16<<20,1));}console.log('allocated',a.length*16,'MiB')"]), { timeoutMs: 60000 });
  log("T3a memory limit (allocate 1 GiB under 256m)", { exitCode: r.code, stdout: r.stdout.slice(0, 200), state: (await inspectSecurity(memName)).state });
  const r2 = await docker(hardenedRunArgs(base("pids"), ["-e",
    "const {spawn}=require('child_process');let ok=0,err=null;for(let i=0;i<200;i++){try{const c=spawn('sleep',['3']);c.on('error',e=>{err=err||e.code});ok++;}catch(e){err=e.code;break;}}setTimeout(()=>console.log(JSON.stringify({spawnCalls:ok,firstError:err})),1500)"]), { timeoutMs: 60000 });
  log("T3b pids limit (spawn 200 under 64)", { exitCode: r2.code, stdout: r2.stdout.slice(0, 300), stderr: r2.stderr.slice(0, 200) });
}

// T4 — termination and cleanup: a long-running detached container, stopped (SIGTERM) and killed (SIGKILL), then removed.
{
  const forever = ["-e", "setInterval(()=>{},1000)"];
  const s = base("stop", { detach: true }), k = base("kill", { detach: true });
  await docker(hardenedRunArgs(s, forever)); await docker(hardenedRunArgs(k, forever));
  const running = (await docker(["ps", "--filter", `label=${LABEL}.run=${RUN}`, "--format", "{{.Names}} {{.Status}}"])).stdout.split("\n");
  const t0 = Date.now(); const stop = await docker(["stop", "--time", "2", s.name]); const stopMs = Date.now() - t0;
  const kill = await docker(["kill", k.name]);
  const afterStop = await inspectSecurity(s.name), afterKill = await inspectSecurity(k.name);
  const cleanup = await cleanupOurs(`${LABEL}.run=${RUN}`);
  log("T4 termination and cleanup", {
    runningBefore: running, stop: { code: stop.code, ms: stopMs, state: afterStop.state }, kill: { code: kill.code, state: afterKill.state },
    cleanup, ourContainersLeft: (await ourContainers()).length,
  });
}

// Final: nothing of ours left; the host workspace holds only what the container was allowed to write.
const left = await cleanupOurs();
log("final", { image: IMAGE, digest: IMAGE_DIGEST, leftoverContainersRemoved: left.removed, remaining: left.remaining,
  hostOut: readdirSync(outDir), hostIn: readdirSync(inDir), probeFileOnHost: existsSync(join(outDir, "probe-ok.txt")) });
archive(join(dir, "results.jsonl"), `c1-${RUN}.jsonl`);
