import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal, itemCount, cheapestPrices } from "../src/cart.js";

test("cartTotal sums price x quantity", () => assert.equal(cartTotal([{ price: 1.25, quantity: 2 }, { price: 3, quantity: 1 }]), 5.5));
test("cartTotal of empty cart is 0", () => assert.equal(cartTotal([]), 0));
test("itemCount sums quantities", () => assert.equal(itemCount([{ quantity: 2 }, { quantity: 3 }]), 5));
test("cheapestPrices returns the n lowest prices", () => assert.deepEqual(cheapestPrices([{ price: 3 }, { price: 1 }, { price: 2 }], 2), [1, 2]));
