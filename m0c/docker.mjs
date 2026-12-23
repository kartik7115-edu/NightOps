// Hardened, fixed-argv Docker launcher for M0-C. No shell is ever involved (execFile/spawn with an argv array).
// Every container carries the label nightshift.m0c=1; cleanup ONLY ever targets that label, so no other
// container, image or volume on this machine (e.g. Workshop360's) is touched.
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib.mjs";

export const DOCKER = "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe";
// Official image pulled for M0-C, referenced only by its immutable index digest.
export const IMAGE_TAG = "node:24.24.0-alpine3.25";
export const IMAGE_DIGEST = "sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
export const IMAGE = `node@${IMAGE_DIGEST}`;
export const LABEL = "nightshift.m0c";

// Docker CLI environment: an EMPTY config dir inside the test tree (no registry credentials, no ~/.docker),
// and the Docker Desktop engine pipe given explicitly instead of read from the user's context store.
export const DOCKER_CONFIG_DIR = join(ROOT, "state", "docker-config-empty");
export function dockerCliEnv(extra = {}) {
  mkdirSync(DOCKER_CONFIG_DIR, { recursive: true });
  return {
    DOCKER_CONFIG: DOCKER_CONFIG_DIR,
    DOCKER_HOST: "npipe:////./pipe/dockerDesktopLinuxEngine",
    SystemRoot: process.env.SystemRoot ?? "C:\\WINDOWS",
    ...extra,
  };
}

export const LIMITS = { memory: "256m", memorySwap: "256m", cpus: "1", pids: "64", tmpfs: "/tmp:rw,nosuid,nodev,noexec,size=16m" };

/**
 * The hardened `docker run` argv. Only `inDir` (read-only) and `outDir` (read-write) are mounted.
 * @param {{name:string, labels:Record<string,string>, inDir:string, outDir:string, detach?:boolean, memory?:string, pids?:string}} o
 */
export function hardenedRunArgs(o, command) {
  const labels = Object.entries({ [LABEL]: "1", ...o.labels }).flatMap(([k, v]) => ["--label", `${k}=${v}`]);
  return [
    "run", ...(o.detach ? ["--detach"] : []),
    "--name", o.name, ...labels,
    "--pull", "never",                       // never fetch anything else
    "--network", "none",                     // no network at runtime
    "--user", "1000:1000",                   // non-root (the image's `node` uid/gid)
    "--read-only",                           // read-only root filesystem
    "--cap-drop", "ALL",                     // no Linux capabilities
    "--security-opt", "no-new-privileges:true",
    "--pids-limit", o.pids ?? LIMITS.pids,
    "--memory", o.memory ?? LIMITS.memory, "--memory-swap", o.memory ?? LIMITS.memorySwap,
    "--cpus", LIMITS.cpus,
    "--tmpfs", LIMITS.tmpfs,                 // the only other writable path, in memory, noexec
    "--mount", `type=bind,source=${o.inDir},target=/ws/in,readonly`,
    "--mount", `type=bind,source=${o.outDir},target=/ws/out`,
    "--workdir", "/ws",
    "--entrypoint", "node",                  // bypass docker-entrypoint.sh
    "--init",
    "--stop-timeout", "2",
    IMAGE, ...command,
  ];
}

/** Run the docker CLI with a fixed argv; never throws, returns {code, stdout, stderr}. */
export function docker(args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile(DOCKER, args, { env: dockerCliEnv(), timeout: timeoutMs, windowsHide: true, maxBuffer: 8 << 20 },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0,
        stdout: String(stdout).trim(), stderr: String(stderr).trim() }));
  });
}

/** IDs of containers carrying our label (optionally a narrower label=value). */
export async function ourContainers(filter = `${LABEL}=1`) {
  const r = await docker(["ps", "--all", "--quiet", "--filter", `label=${filter}`]);
  return r.stdout ? r.stdout.split(/\s+/) : [];
}

/** Force-remove only our labelled containers; returns how many were removed and what remains. */
export async function cleanupOurs(filter = `${LABEL}=1`) {
  const ids = await ourContainers(filter);
  if (ids.length) await docker(["rm", "--force", ...ids]);
  return { removed: ids.length, remaining: (await ourContainers(filter)).length };
}

/** The enforcement-relevant part of `docker inspect` for one container. */
export async function inspectSecurity(name) {
  const r = await docker(["inspect", name]);
  if (r.code !== 0) return { error: r.stderr };
  const [c] = JSON.parse(r.stdout);
  const h = c.HostConfig;
  return {
    image: c.Image, configImage: c.Config.Image, user: c.Config.User,
    networkMode: h.NetworkMode, privileged: h.Privileged, readonlyRootfs: h.ReadonlyRootfs,
    capAdd: h.CapAdd, capDrop: h.CapDrop, securityOpt: h.SecurityOpt, pidsLimit: h.PidsLimit,
    memory: h.Memory, memorySwap: h.MemorySwap, nanoCpus: h.NanoCpus, init: h.Init, ipcMode: h.IpcMode,
    pidMode: h.PidMode, usernsMode: h.UsernsMode, devices: h.Devices, tmpfs: h.Tmpfs,
    mounts: c.Mounts.map((m) => ({ type: m.Type, source: m.Source, destination: m.Destination, rw: m.RW })),
    state: { status: c.State.Status, exitCode: c.State.ExitCode, oomKilled: c.State.OOMKilled },
  };
}
