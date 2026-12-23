// Opt-in integration test (NIGHTOPS_DOCKER_IT=1): runs the REAL frozen M0 launcher on a copy of the d25 "stats" template.
// No model is involved. Requires Docker Desktop and the pinned node image (already present from M0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { HardenedDockerAdapter, containerEvidence } from "../src/adapters/docker.js";
import { M0 } from "../src/adapters/m0.js";

test("hardened launcher: real container, hardened per docker inspect, failing tests observed as failing, container removed",
  { skip: process.env.NIGHTOPS_DOCKER_IT !== "1" && process.env.npm_lifecycle_event !== "test:docker" && "run with npm run test:docker (or NIGHTOPS_DOCKER_IT=1)" }, async () => {
    const id = `nightops-it-${Date.now()}`;
    const root = join(M0.D25, "ws", "nightops-it", id);
    mkdirSync(root, { recursive: true });
    try {
      cpSync(join(M0.D25, "template", "stats"), join(root, "stats"), { recursive: true }); // template has known bugs -> tests fail
      const r = await new HardenedDockerAdapter().runTests({ project: join(root, "stats"), runId: id, evDir: join(root, "ev") });
      assert.equal(r.hardened, true, "docker inspect matches the M0 hardening contract");
      assert.equal(r.security.networkMode, "none"); assert.equal(r.security.user, "1000:1000");
      assert.notEqual(r.exitCode, 0); assert.ok(r.counts.failed >= 1 && r.counts.total >= r.counts.failed);
      assert.equal(r.done?.status, r.exitCode, "done marker written inside the container agrees with the exit code");
      assert.match(r.auditSha256, /^[0-9a-f]{64}$/);
      assert.equal(containerEvidence(r, { attemptId: "a" }).kind, "container_execution");
      const left = execFileSync("docker", ["ps", "-a", "--filter", `label=nightshift.m0d.run=${id}`, "-q"], { encoding: "utf8" }).trim();
      assert.equal(left, "", "launcher removed the container");
      console.log(JSON.stringify({ container: r.container, exitCode: r.exitCode, counts: r.counts, hardened: r.hardened }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
