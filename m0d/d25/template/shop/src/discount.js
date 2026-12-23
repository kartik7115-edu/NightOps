/** Apply a percentage discount (0-100) to an amount in cents; result is rounded to the nearest cent. */
export function applyPercent(cents, percent) {
  if (percent < 0 || percent > 100) throw new RangeError("percent must be 0-100");
  return Math.round(cents - percent);
}
