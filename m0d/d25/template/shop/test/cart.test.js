import { test } from "node:test";
import assert from "node:assert/strict";
import { subtotalCents } from "../src/cart.js";
test("subtotal multiplies by quantity", () => { assert.equal(subtotalCents([{ sku: "a", price: 2.5, qty: 3 }, { sku: "b", price: 1, qty: 1 }]), 850); });
