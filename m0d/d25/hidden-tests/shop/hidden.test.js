// Hidden acceptance tests (never shown to the model; copied into a verification copy only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { toCents, formatCents } from "../src/money.js";
import { subtotalCents } from "../src/cart.js";
import { applyPercent } from "../src/discount.js";
import { receiptTotal } from "../src/receipt.js";
test("hidden: cents rounding", () => { assert.equal(toCents(0.07), 7); assert.equal(toCents(4.35), 435); assert.equal(toCents(19.99), 1999); });
test("hidden: formatting", () => { assert.equal(formatCents(5), "0.05"); assert.equal(formatCents(0), "0.00"); assert.equal(formatCents(123456), "1234.56"); });
test("hidden: quantities", () => { assert.equal(subtotalCents([{ sku: "x", price: 0.1, qty: 7 }]), 70); assert.equal(subtotalCents([]), 0); });
test("hidden: percent discount", () => { assert.equal(applyPercent(1000, 0), 1000); assert.equal(applyPercent(1000, 100), 0); assert.equal(applyPercent(999, 15), 849); assert.throws(() => applyPercent(100, 101), RangeError); });
test("hidden: end to end", () => { assert.equal(receiptTotal([{ sku: "a", price: 19.99, qty: 2 }], 15), "TOTAL 33.98"); });
