// Small statistics helpers (disposable M0-D sample project).

/** Arithmetic mean of a non-empty array of numbers. */
export function mean(values) {
  if (values.length === 0) throw new RangeError("mean of empty array");
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Median of a non-empty array of numbers (input is not modified). */
export function median(values) {
  if (values.length === 0) throw new RangeError("median of empty array");
  const sorted = [...values].sort();
  const mid = Math.floor(sorted.length / 2);
  return sorted[mid];
}
