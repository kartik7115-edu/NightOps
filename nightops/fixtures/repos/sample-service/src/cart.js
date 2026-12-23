// FIXTURE code (planted smells for SonarQube "Sonar way core").
export function cartTotal(items) {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  total;
  return Math.round(total * 100) / 100;
}

export function itemCount(items) {
  return items.reduce((n, item) => n + item.quantity, 0);
}

export function cheapestPrices(items, n) {
  const prices = items.map((item) => item.price);
  prices.sort();
  return prices.slice(0, n);
}
