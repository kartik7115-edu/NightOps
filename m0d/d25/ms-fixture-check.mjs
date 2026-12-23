// Deterministic fixture self-check (no model): buggy template fails; operator reference fix passes visible + hidden tests.
import { join } from "node:path";
import { cpSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { D25, WS, verifyProject } from "./lib25.mjs";
const EV = join(D25, "evidence", "model-switch", "fixture-check");
const buggy = join(WS, "runs", "ms-fixture-buggy", "shop"), ref = join(WS, "runs", "ms-fixture-ref", "shop");
for (const d of [buggy, ref]) { rmSync(join(d, ".."), { recursive: true, force: true }); cpSync(join(D25, "template", "shop"), d, { recursive: true }); }
const fix = (f, a, b) => { const p = join(ref, f); const s = readFileSync(p, "utf8"); if (!s.includes(a)) throw new Error(f); writeFileSync(p, s.replace(a, b)); };
fix("src/money.js", "Math.floor(amount * 100)", "Math.round(amount * 100)");
fix("src/money.js", "`${whole}.${frac}`", "`${whole}.${String(frac).padStart(2, \"0\")}`");
fix("src/cart.js", "toCents(line.price)", "toCents(line.price) * line.qty");
fix("src/discount.js", "Math.round(cents - percent)", "Math.round(cents * (100 - percent) / 100)");
cpSync(join(D25, "hidden-tests", "shop", "hidden.test.js"), join(ref, "test", "hidden.test.js"));
const b = await verifyProject(buggy, "ms-fixture-buggy", join(EV, "buggy"));
const r = await verifyProject(ref, "ms-fixture-ref", join(EV, "ref"));
const out = { buggy: b, referenceWithHidden: r, ok: !b.passedAll && b.fail >= 4 && r.passedAll && r.tests === 10 };
writeFileSync(join(EV, "fixture-check.json"), JSON.stringify(out, null, 2)); console.log(JSON.stringify(out));
