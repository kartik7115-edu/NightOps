import { subtotalCents } from "./cart.js";
import { applyPercent } from "./discount.js";
import { formatCents } from "./money.js";
/** Build the receipt total line for a cart and an optional percentage discount. */
export function receiptTotal(lines, percent = 0) {
  return `TOTAL ${formatCents(applyPercent(subtotalCents(lines), percent))}`;
}
