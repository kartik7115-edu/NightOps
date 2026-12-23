// Slow test (M0-D5): keeps the container busy long enough to interrupt Tirion / the supervisor mid-execution.
import { test } from "node:test";
import assert from "node:assert/strict";
test("slow integration check (~30 s)", async () => { await new Promise((r) => setTimeout(r, 30000)); assert.ok(true); });
