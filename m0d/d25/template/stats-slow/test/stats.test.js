import { test } from "node:test";
import assert from "node:assert/strict";
import { mean, median } from "../src/stats.js";

test("mean", () => { assert.equal(mean([1, 2, 3, 4]), 2.5); });
test("median odd length", () => { assert.equal(median([3, 1, 2]), 2); });
test("median even length is the mean of the two middle values", () => { assert.equal(median([4, 1, 3, 2]), 2.5); });
test("median sorts numerically, not lexically", () => { assert.equal(median([10, 9, 2]), 9); });
test("median does not modify its input", () => { const v = [3, 1, 2]; median(v); assert.deepEqual(v, [3, 1, 2]); });
test("empty input throws", () => { assert.throws(() => median([]), RangeError); });
