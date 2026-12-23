// @ts-check
// Secret handling. Secrets are read from the DPAPI store (scripts/secret.ps1) or from an env var that is CAPTURED AND
// REMOVED from process.env at startup, so no child process (Tirion, launcher, docker, scanner) can inherit it.
// Every loaded secret is registered with the redactor; redact() is applied to errors, logs and evidence payloads.
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const registered = new Set();
const SCRIPT = join(resolve(import.meta.dirname, "..", ".."), "scripts", "secret.ps1");

/** Register a secret value for redaction (values shorter than 8 chars are refused as too weak to redact safely). */
export function registerSecret(value) {
  if (typeof value === "string" && value.length >= 8) registered.add(value);
  return value;
}

/** Replace every registered secret (and anything that looks like a Sonar token) with [REDACTED]. */
export function redact(text) {
  let s = String(text ?? "");
  for (const v of registered) s = s.split(v).join("[REDACTED]");
  return s.replace(/\b(squ|sqa|sqp)_[0-9a-f]{40}\b/g, "[REDACTED]");
}

/** True if a value (serialised) contains any registered secret or token-shaped string. */
export const containsSecret = (value) => redact(typeof value === "string" ? value : JSON.stringify(value)) !== (typeof value === "string" ? value : JSON.stringify(value));

/** Read an env secret once and delete it from process.env. */
export function takeEnvSecret(name) {
  const v = process.env[name];
  delete process.env[name];
  return v ? registerSecret(v) : null;
}

/** Read a secret from the DPAPI store. Returns null if absent. */
export function readStoredSecret(name) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "get", name],
    { encoding: "utf8", windowsHide: true, env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE } });
  if (r.status !== 0 || !r.stdout) return null;
  return registerSecret(r.stdout.trim());
}

/** Store a secret (value passed on stdin; never on the command line). */
export function storeSecret(name, value) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "set", name],
    { input: value, encoding: "utf8", windowsHide: true, env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE } });
  if (r.status !== 0) throw new Error(`could not store secret ${name}: ${redact(r.stderr).slice(0, 200)}`);
  registerSecret(value);
}
