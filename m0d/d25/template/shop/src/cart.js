import { toCents } from "./money.js";
/** A cart line: { sku, price (decimal), qty (integer >= 1) }. Returns the subtotal in cents. */
export function subtotalCents(lines) {
  let total = 0;
  for (const line of lines) total += toCents(line.price);
  return total;
}
