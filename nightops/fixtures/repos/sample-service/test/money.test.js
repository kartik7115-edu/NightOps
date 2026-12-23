import { test } from "node:test";
import assert from "node:assert/strict";
import { applyDiscount, shippingFee, parseQuantity } from "../src/money.js";

test("applyDiscount", () => { assert.equal(applyDiscount(80, 25), 60); assert.throws(() => applyDiscount(10, 101), RangeError); assert.throws(() => applyDiscount(10, NaN), RangeError); });
test("shippingFee tiers", () => { assert.equal(shippingFee(120, true), 0); assert.equal(shippingFee(20, true), 15); assert.equal(shippingFee(20, false), 8); });
test("parseQuantity", () => { assert.equal(parseQuantity("12"), 12); assert.ok(Number.isNaN(parseQuantity("x"))); });
