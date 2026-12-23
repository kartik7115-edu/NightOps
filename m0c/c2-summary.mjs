// Prints a compact per-phase summary of C2 evidence files. usage: node c2-summary.mjs <tag>
import { readFileSync, existsSync } from "node:fs";
const tag = process.argv[2] ?? "run";
for (const kase of ["req-nojournal", "req-optout", "req-baddir", "req-ok", "lost-midrun", "notapplied", "applied", "hazard-latest", "newrun"]) {
  const f = new URL(`./evidence/c2-${kase}-${tag}.jsonl`, import.meta.url);
  if (!existsSync(f)) { console.log(kase, "(no evidence)"); continue; }
  for (const r of readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) {
    const t = r.after ?? r.tally ?? {};
    const steps = (r.steps ?? []).map((s) => `${s.id}:${s.status}${s.replayed ? "(replayed)" : ""}`).join(" ");
    console.log([kase.padEnd(13), r.phase.padEnd(17),
      `status=${r.status ?? r.startup ?? r.recordStatus ?? "-"}`,
      r.durableRecordId ? `sameId=${r.sameDurableId ?? "-"}` : "",
      r.resumedFrom ? `from=${r.resumedFrom.phase}#${r.resumedFrom.superstep}` : "",
      `exec=${JSON.stringify(t.executions ?? {})}`, `eff=${JSON.stringify(t.effects ?? {})}`,
      steps ? `steps=[${steps}]` : "",
      r.guard ? `guard=${r.guard.split(":")[0]}` : "",
      r.actions ? `actions=${JSON.stringify(r.actions.map((a) => `${a.node}:${a.evidence}->${a.action}`))}` : "",
      r.indeterminate ? `indeterminate=${JSON.stringify(r.indeterminate.map((i) => `${i.node}:${i.status}`))} evidence=${JSON.stringify(r.effectEvidence)}` : "",
      r.error || r.startupError ? `err=${(r.error ?? r.startupError).slice(0, 150)}` : "",
      (r.steps ?? []).find((s) => s.error) ? `stepErr=${(r.steps.find((s) => s.error).error).slice(0, 120)}` : "",
    ].filter(Boolean).join(" "));
  }
}
