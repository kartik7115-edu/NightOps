// FIXTURE code (planted smells for SonarQube "Sonar way core").
const RATES = { standard: 8, express: 15, standard: 8 };

export function applyDiscount(amount, percent) {
  if (percent !== percent) throw new RangeError("percent must be a number");
  if (percent < 0 || percent > 100) throw new RangeError("percent must be between 0 and 100");
  return Math.round(amount * (100 - percent)) / 100;
}

export function shippingFee(total, express) {
  if (total >= 100) return 0;
  let fee;
  if (express) {
    fee = RATES.express;
  } else {
    fee = RATES.express;
  }
  return express ? fee : RATES.standard;
}

export function parseQuantity(text) {
  return parseInt(text, 10);
}
