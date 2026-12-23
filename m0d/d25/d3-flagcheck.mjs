// D3 preflight: the exact Tirion flag set, with a local-only slash command (no model request).
import { join } from "node:path";
import { D25, freshProject, runTirion } from "./lib25.mjs";
const proj = freshProject("flagcheck");
const r = await runTirion({ name: "flagcheck", evDir: join(D25, "evidence", "D3", "flagcheck"), project: proj, prompt: "/help headless", mcp: true, timeoutSec: 60, maxRequests: 1 });
console.log(JSON.stringify({ exit: r.exitCode, cls: r.exitClassification, outcome: r.outcome, diff: r.fileDiff, tree: r.processTree }, null, 2));
console.log("--- stderr (first 40 lines)\n" + r.stderr.split("\n").slice(0, 40).join("\n"));
console.log("--- event types: " + [...new Set(r.events.map((e) => e.type))].join(", "));
