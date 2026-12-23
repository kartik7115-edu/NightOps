import { join } from "node:path";
import { D25, freshProject, preflight } from "./lib25.mjs";
const proj = freshProject("pf-smoke");
const ok = await preflight({ name: "pf-smoke", evDir: join(D25, "evidence", "D4", "pf-smoke", "good"), project: proj, mcp: true });
const bad = await preflight({ name: "pf-smoke-bad", evDir: join(D25, "evidence", "D4", "pf-smoke", "tampered"), project: proj, mcp: true, extraArgs: ["--allow-tool", "shell"] });
console.log(JSON.stringify({ good: ok, tampered: { ok: bad.ok, failed: Object.entries(bad.checks).filter(([, v]) => !v).map(([k]) => k), allow: bad.allow } }, null, 1));
