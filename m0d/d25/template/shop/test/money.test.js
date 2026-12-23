import { test } from "node:test";
import assert from "node:assert/strict";
import { toCents, formatCents } from "../src/money.js";
test("toCents handles binary rounding", () => { assert.equal(toCents(0.29), 29); assert.equal(toCents(1.15), 115); });
test("formatCents pads to two decimals", () => { assert.equal(formatCents(105), "1.05"); assert.equal(formatCents(250), "2.50"); });
