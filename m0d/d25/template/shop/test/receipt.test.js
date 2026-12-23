import { test } from "node:test";
import assert from "node:assert/strict";
import { receiptTotal } from "../src/receipt.js";
test("receipt applies a 10% discount", () => { assert.equal(receiptTotal([{ sku: "a", price: 10, qty: 2 }], 10), "TOTAL 18.00"); });
test("receipt without discount", () => { assert.equal(receiptTotal([{ sku: "a", price: 0.29, qty: 1 }]), "TOTAL 0.29"); });
