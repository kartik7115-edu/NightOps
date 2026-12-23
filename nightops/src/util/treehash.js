// @ts-check
// Deterministic content hash of a source tree. Used to bind a SonarQube analysis (sonar.projectVersion) and a test run to
// the exact working copy NightOps tested, so verification evidence cannot refer to different code.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SKIP = new Set(["node_modules", ".scannerwork", ".git", ".tirion"]);

export function listFiles(root) {
  const out = [];
  const walk = (d) => { for (const n of readdirSync(d).sort()) { if (SKIP.has(n)) continue; const p = join(d, n); statSync(p).isDirectory() ? walk(p) : out.push(p); } };
  walk(root);
  return out;
}

/** sha256 over "relpath\0sha256(file)\n" lines, sorted; CRLF normalised so Windows checkouts hash like Linux. */
export function treeHash(root) {
  const h = createHash("sha256");
  for (const f of listFiles(root).map((p) => relative(root, p).split(sep).join("/")).sort())
    h.update(`${f}\0${createHash("sha256").update(readFileSync(join(root, f)).toString("utf8").replace(/\r\n/g, "\n")).digest("hex")}\n`);
  return h.digest("hex");
}

/** Per-file hashes, for diffing a working copy before/after the developer step. */
export function fileHashes(root) {
  return Object.fromEntries(listFiles(root).map((p) => [relative(root, p).split(sep).join("/"), createHash("sha256").update(readFileSync(p)).digest("hex")]));
}

export function diffHashes(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const d = { added: [], removed: [], changed: [] };
  for (const k of [...keys].sort()) {
    if (!(k in before)) d.added.push(k); else if (!(k in after)) d.removed.push(k); else if (before[k] !== after[k]) d.changed.push(k);
  }
  return d;
}
