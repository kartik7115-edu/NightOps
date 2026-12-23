// @ts-check
// Location of the frozen M0 security baseline. NightOps imports it read-only and never modifies it.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const M0 = Object.freeze({
  ROOT,
  D25: join(ROOT, "m0d", "d25"),
  LIB25: join(ROOT, "m0d", "d25", "lib25.mjs"),
  LAUNCHER: join(ROOT, "m0d", "d25", "launcher", "nsdocker-mcp.mjs"),
  DOCKER: join(ROOT, "m0c", "docker.mjs"),
});

/** Lazy import so unit tests and fixture mode never load the live harness. */
export const loadHarness = () => import(pathToFileURL(M0.LIB25).href);
