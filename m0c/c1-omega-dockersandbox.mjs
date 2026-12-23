// C1 supplement — what Omega 1.4.0's own DockerSandbox enforces on this Windows host (evidence for the root-user gap).
// Runs ONE fixed harmless command (`node -e` printing identity) with network "none". Nothing else.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { quietProcess, stateDir, reset, appendJsonl, archive } from "./lib.mjs";
import { IMAGE, docker } from "./docker.mjs";

quietProcess();
const dir = stateDir("c1-omega-dockersandbox");
reset(dir);
const ws = join(dir, "ws"); mkdirSync(ws, { recursive: true });
const omega = await import("@future-agi/omega-core");
const sb = new omega.DockerSandbox({ image: IMAGE, root: ws, network: "none", memory: "256m", cpus: 1,
  commandAllowlist: ["node"], inheritEnv: false, timeoutMs: 60000 });
const probe = "const s=require('fs').readFileSync('/proc/self/status','utf8');console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid(),CapEff:s.match(/CapEff:\\t(\\w+)/)[1],NoNewPrivs:s.match(/NoNewPrivs:\\t(\\d)/)[1],ifaces:Object.keys(require('os').networkInterfaces())}))";
const before = (await docker(["ps", "--all", "--quiet", "--filter", `ancestor=${IMAGE}`])).stdout;
let result;
try { result = await sb.run({ command: "node", args: ["-e", probe] }); }
catch (e) { result = { threw: `${e.name}: ${e.message}`.slice(0, 300) }; }
const after = (await docker(["ps", "--all", "--format", "{{.ID}} {{.Status}}", "--filter", `ancestor=${IMAGE}`])).stdout;
const row = { test: "Omega DockerSandbox on win32", platform: process.platform, hasGetuid: typeof process.getuid === "function",
  exitCode: result.exitCode, stdout: result.stdout?.trim(), stderr: result.stderr?.trim().slice(0, 300), threw: result.threw,
  containersFromImageBefore: before, containersFromImageAfter: after };
appendJsonl(join(dir, "results.jsonl"), row);
archive(join(dir, "results.jsonl"), `c1-omega-dockersandbox-${Date.now()}.jsonl`);
console.log(JSON.stringify(row, null, 2));
