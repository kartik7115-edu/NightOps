// OPERATOR tool for the local SonarQube Community Build (not imported by NightOps; the workflow never runs it).
//   node scripts/sonar-local.mjs up        start SonarQube on 127.0.0.1:9000 only (pinned image digest, telemetry off)
//   node scripts/sonar-local.mjs init      first-time setup: random admin password, private-by-default projects,
//                                          read-only user + token for NightOps, analysis token — all stored with DPAPI, never printed
//   node scripts/sonar-local.mjs status
//   node scripts/sonar-local.mjs analyze <projectDir> <projectKey> [--out file.json]
//                                          static analysis of a working copy in a locked-down scanner container that can reach
//                                          ONLY the SonarQube container (internal Docker network, no internet). Binds the analysis
//                                          to the working tree via sonar.projectVersion = treeHash(projectDir).
//   node scripts/sonar-local.mjs down      stop SonarQube (data volumes kept)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { readStoredSecret, storeSecret, redact } from "../src/config/secrets.js";
import { treeHash } from "../src/util/treehash.js";

export const SONAR = Object.freeze({
  IMAGE: "sonarqube@sha256:823d10b1fb7b1524c9abd339f13caefbe52a5d1e26f5b3d436099b0aa7e941dc", // 26.12.0.136340-community (Docker Official Image)
  SCANNER: "sonarsource/sonar-scanner-cli@sha256:8bb84373f00346f9a579adb7ccb2999f8cd050ab7167fa9ae08a16069de03c84",
  NAME: "nightops-sonarqube", PUB: "nightops-sonar-pub", INT: "nightops-sonar-int", URL: "http://127.0.0.1:9000",
});
const ROOT = resolve(import.meta.dirname, "..", "..");            // C:\Projects\NightShift-Prep
const DOCKER_CONFIG = join(ROOT, "nightops", "data", "docker-config-empty"); // no registry credentials for these docker calls
const inside = (p, r) => { const a = resolve(p), b = resolve(r); return a === b || a.startsWith(b + sep); };

function docker(args, { env = {}, allowFail = false } = {}) {
  mkdirSync(DOCKER_CONFIG, { recursive: true });
  const r = spawnSync("docker", args, { encoding: "utf8", windowsHide: true, maxBuffer: 32 << 20,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, DOCKER_CONFIG, ...env } });
  if (r.status !== 0 && !allowFail) throw new Error(`docker ${args[0]} failed: ${redact(r.stderr || r.stdout).slice(0, 600)}`);
  return r;
}

async function api(method, path, { auth, form } = {}) {
  const headers = { Accept: "application/json" };
  if (auth) headers.Authorization = auth.token ? `Bearer ${auth.token}` : `Basic ${Buffer.from(`${auth.user}:${auth.password}`).toString("base64")}`;
  let body;
  if (form) { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
  const res = await fetch(SONAR.URL + path, { method, headers, body, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  return { status: res.status, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

async function waitUp(maxMs = 300000) {
  const t = Date.now();
  while (Date.now() - t < maxMs) {
    try { const r = await api("GET", "/api/system/status"); if (r.json?.status === "UP") return r.json; } catch {}
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("SonarQube did not reach status UP");
}

async function up() {
  for (const [n, internal] of [[SONAR.PUB, false], [SONAR.INT, true]])
    if (docker(["network", "inspect", n], { allowFail: true }).status !== 0) docker(["network", "create", ...(internal ? ["--internal"] : []), "--label", "nightops.sonar=1", n]);
  const st = docker(["inspect", "-f", "{{.State.Status}}", SONAR.NAME], { allowFail: true });
  if (st.status !== 0) {
    docker(["run", "--detach", "--name", SONAR.NAME, "--label", "nightops.sonar=1", "--pull", "never",
      "--network", SONAR.PUB, "--publish", "127.0.0.1:9000:9000",               // loopback only: never exposed beyond this machine
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--memory", "4g", "--pids-limit", "2048",
      "--env", "SONAR_TELEMETRY_ENABLE=false", "--env", "SONAR_UPDATECENTER_ACTIVATE=false",
      "--env", "SONAR_SEARCH_JAVAADDITIONALOPTS=-Dnode.store.allow_mmap=false",     // avoids changing vm.max_map_count on the WSL2 VM
      "--mount", "type=volume,source=nightops-sonarqube-data,target=/opt/sonarqube/data",
      "--mount", "type=volume,source=nightops-sonarqube-extensions,target=/opt/sonarqube/extensions",
      "--mount", "type=volume,source=nightops-sonarqube-logs,target=/opt/sonarqube/logs",
      SONAR.IMAGE]);
    docker(["network", "connect", "--alias", "sonarqube", SONAR.INT, SONAR.NAME]);
  } else if (st.stdout.trim() !== "running") docker(["start", SONAR.NAME]);
  const s = await waitUp();
  console.log(JSON.stringify({ sonarqube: s.status, version: s.version, url: SONAR.URL }));
}

async function init() {
  await waitUp();
  let password = readStoredSecret("sonar-admin-password");
  if (!password) {
    password = `Nx-${randomBytes(18).toString("base64url")}9a!`;
    const r = await api("POST", "/api/users/change_password", { auth: { user: "admin", password: "admin" }, form: { login: "admin", previousPassword: "admin", password } });
    if (r.status !== 204) throw new Error(`could not change the default admin password (HTTP ${r.status}); was the instance initialised already?`);
    storeSecret("sonar-admin-password", password);
  }
  const admin = { user: "admin", password };
  const ok = (r, what) => { if (r.status >= 300 && r.status !== 400) throw new Error(`${what}: HTTP ${r.status}`); return r; };
  ok(await api("POST", "/api/projects/update_default_visibility", { auth: admin, form: { projectVisibility: "private" } }), "default visibility");
  ok(await api("POST", "/api/settings/set", { auth: admin, form: { key: "sonar.forceAuthentication", value: "true" } }), "force authentication");
  if (!readStoredSecret("sonar-reader-token")) {
    const pw = `Rd-${randomBytes(18).toString("base64url")}7b!`;
    ok(await api("POST", "/api/users/create", { auth: admin, form: { login: "nightops-reader", name: "NightOps reader", password: pw } }), "create reader"); // 400 if exists
    const t = await api("POST", "/api/user_tokens/generate", { auth: admin, form: { login: "nightops-reader", name: `nightops-reader-${Date.now()}`, type: "USER_TOKEN" } });
    if (t.status !== 200 || !t.json?.token) throw new Error(`reader token: HTTP ${t.status}`);
    storeSecret("sonar-reader-token", t.json.token);
  }
  if (!readStoredSecret("sonar-analysis-token")) {
    const t = await api("POST", "/api/user_tokens/generate", { auth: admin, form: { name: `nightops-analysis-${Date.now()}`, type: "GLOBAL_ANALYSIS_TOKEN" } });
    if (t.status !== 200 || !t.json?.token) throw new Error(`analysis token: HTTP ${t.status}`);
    storeSecret("sonar-analysis-token", t.json.token);
  }
  const v = await api("GET", "/api/authentication/validate", { auth: { token: readStoredSecret("sonar-reader-token") } });
  console.log(JSON.stringify({ initialised: true, readerTokenValid: v.json?.valid === true, secrets: ["sonar-admin-password", "sonar-reader-token", "sonar-analysis-token"].map((n) => `${n}: stored (DPAPI)`) }));
}

async function status() {
  const st = docker(["inspect", "-f", "{{.State.Status}} {{json .NetworkSettings.Ports}}", SONAR.NAME], { allowFail: true });
  let api_ = null; try { api_ = (await api("GET", "/api/system/status")).json; } catch {}
  console.log(JSON.stringify({ container: st.status === 0 ? st.stdout.trim() : "absent", api: api_ }));
}

async function analyze(projectDir, projectKey, outFile) {
  const dir = resolve(projectDir);
  if (!inside(dir, ROOT) || /workshop360/i.test(dir)) throw new Error("projectDir must be inside NightShift-Prep (and never Workshop360)");
  if (!/^[a-z0-9][a-z0-9._:-]{1,99}$/i.test(projectKey)) throw new Error("invalid projectKey");
  for (const f of ["sonar-project.properties", ".sonarcloud.properties", ".sonar"]) if (existsSync(join(dir, f))) throw new Error(`refusing: ${f} in the working copy could override scanner settings`);
  const token = readStoredSecret("sonar-analysis-token");
  if (!token) throw new Error("no sonar-analysis-token; run init first");
  const version = treeHash(dir);
  const name = `nightops-scan-${randomBytes(4).toString("hex")}`;
  const r = docker(["run", "--rm", "--name", name, "--label", "nightops.sonar.scan=1", "--pull", "never",
    "--network", SONAR.INT,                                         // internal network: reaches SonarQube only, no internet
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=1g", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
    "--pids-limit", "512", "--memory", "2g", "--user", "1000:1000",
    "--mount", `type=bind,source=${dir},target=/usr/src,readonly`,     // working copy read-only; no other host path
    "--env", "SONAR_TOKEN", "--env", "SONAR_HOST_URL=http://sonarqube:9000", "--env", "SONAR_USER_HOME=/tmp/.sonar",
    SONAR.SCANNER, `-Dsonar.projectKey=${projectKey}`, `-Dsonar.projectName=${projectKey}`, `-Dsonar.projectVersion=${version}`,
    "-Dsonar.projectBaseDir=/usr/src", "-Dsonar.sources=src", "-Dsonar.tests=test", "-Dsonar.working.directory=/tmp/scannerwork",
    "-Dsonar.scm.disabled=true", "-Dsonar.scanner.skipJreProvisioning=true"],
  { env: { SONAR_TOKEN: token }, allowFail: true });                    // token passed by env to the docker client, never in argv
  const log = redact(r.stdout + r.stderr);
  const taskId = /api\/ce\/task\?id=([A-Za-z0-9_-]+)/.exec(log)?.[1] ?? null;
  if (outFile) writeFileSync(outFile.replace(/\.json$/, "") + ".scanner.log", log);
  if (r.status !== 0 || !taskId) throw new Error(`scanner failed (exit ${r.status}):\n${log.split("\n").filter((l) => /ERROR|WARN|EXECUTION/.test(l)).slice(-15).join("\n")}`);
  let task;
  for (let i = 0; i < 120; i++) {
    task = (await api("GET", `/api/ce/task?id=${taskId}`, { auth: { token } })).json?.task;
    if (task && ["SUCCESS", "FAILED", "CANCELED"].includes(task.status)) break;
    await new Promise((res) => setTimeout(res, 2000));
  }
  const result = { projectKey, projectVersion: version, ceTaskId: taskId, status: task?.status ?? "UNKNOWN", analysisId: task?.analysisId ?? null,
    executedAt: task?.executedAt ?? null, scannerImage: SONAR.SCANNER, workingCopy: dir };
  if (outFile) { writeFileSync(outFile, JSON.stringify(result, null, 2)); writeFileSync(outFile.replace(/\.json$/, "") + ".scanner.log", log); }
  console.log(JSON.stringify(result));
  if (result.status !== "SUCCESS") process.exit(1);
}

const [cmd, ...a] = process.argv.slice(2);
try {
  if (cmd === "up") await up();
  else if (cmd === "init") await init();
  else if (cmd === "status") await status();
  else if (cmd === "analyze") await analyze(a[0], a[1], a[2] === "--out" ? a[3] : undefined);
  else if (cmd === "down") { docker(["stop", SONAR.NAME]); console.log("stopped"); }
  else { console.error("usage: sonar-local.mjs up|init|status|analyze <dir> <key> [--out f]|down"); process.exit(2); }
} catch (e) { console.error(redact(e.message)); process.exit(1); }
