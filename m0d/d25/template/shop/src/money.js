// Money helpers. All amounts are handled internally as integer cents.
/** Convert a decimal amount (e.g. 0.29) to integer cents. */
export function toCents(amount) {
  return Math.floor(amount * 100);
}
/** Format integer cents as a decimal string with two places, e.g. 105 -> "1.05". */
export function formatCents(cents) {
  const whole = Math.trunc(cents / 100);
  const frac = Math.abs(cents % 100);
  return `${whole}.${frac}`;
}
