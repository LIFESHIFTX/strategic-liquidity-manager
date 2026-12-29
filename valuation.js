// Strict valuation primitives. Do not use for configuration defaults.
// null means unknown/unusable; zero means a known numeric zero.
export const VALUATION_STATUS = Object.freeze({
  COMPLETE: "COMPLETE",
  PARTIAL: "PARTIAL",
  UNAVAILABLE: "UNAVAILABLE"
});

const DECIMAL = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

export function valuationNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
  }
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!DECIMAL.test(input)) return null;
  const number = Number(input);
  if (!Number.isFinite(number)) return null;
  // A nonzero decimal that underflows is not an observed zero.
  if (number === 0 && /[1-9]/.test(input.split(/[eE]/)[0])) return null;
  return number === 0 ? 0 : number;
}

export function multiplyValuations(left, right) {
  const a = valuationNumber(left);
  const b = valuationNumber(right);
  if (a === null || b === null) return null;
  const value = a * b;
  if (value === 0 && a !== 0 && b !== 0) return null;
  return valuationNumber(value);
}

export function divideValuations(numerator, denominator) {
  const a = valuationNumber(numerator);
  const b = valuationNumber(denominator);
  if (a === null || b === null || b === 0) return null;
  const value = a / b;
  if (value === 0 && a !== 0) return null;
  return valuationNumber(value);
}

// EUR/USD is quoted as USD per EUR. Preserve the existing SLM convention
// of treating USDT as USD; this is not a separate USDT price feed.
export function valuationToEur(value, currency, eurUsd) {
  const amount = valuationNumber(value);
  if (amount === null) return null;
  if (currency === "EUR") return amount;
  if (currency !== "USD" && currency !== "USDT") return null;
  const rate = valuationNumber(eurUsd);
  return rate !== null && rate > 0 ? divideValuations(amount, rate) : null;
}

// Sum a known list of expected contributions, in the same unit/currency.
// An empty *known* list is complete with total zero. A missing list is not
// an empty list: callers must represent an unknown source explicitly.
// knownSubtotal is informational, not a substitute for the complete value.
// In particular, with signed amounts it is not necessarily a lower bound.
export function sumValuations(values) {
  if (!Array.isArray(values)) throw new TypeError("Expected valuation array");
  let knownCount = 0;
  let subtotal = 0;
  let overflow = false;
  for (const raw of values) {
    const value = valuationNumber(raw);
    if (value === null) continue;
    knownCount++;
    if (!overflow) {
      subtotal += value;
      overflow = !Number.isFinite(subtotal);
    }
  }
  const expectedCount = values.length;
  const unknownCount = expectedCount - knownCount;
  const status = overflow || (expectedCount > 0 && knownCount === 0)
    ? VALUATION_STATUS.UNAVAILABLE
    : unknownCount > 0 ? VALUATION_STATUS.PARTIAL : VALUATION_STATUS.COMPLETE;
  const knownSubtotal = overflow || (expectedCount > 0 && knownCount === 0)
    ? null : valuationNumber(subtotal);
  return {
    value: status === VALUATION_STATUS.COMPLETE ? knownSubtotal : null,
    knownSubtotal,
    status,
    expectedCount,
    knownCount,
    unknownCount,
    error: overflow ? "NUMERIC_OVERFLOW" : null
  };
}
