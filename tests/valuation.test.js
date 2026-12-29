import test from "node:test";
import assert from "node:assert/strict";
import {
  VALUATION_STATUS as S, valuationNumber, multiplyValuations,
  divideValuations, valuationToEur, sumValuations
} from "../valuation.js";

test("valuation numbers distinguish explicit zero from missing data", () => {
  for (const value of [0, -0, "0", " -0.00 ", "0e-500"]) {
    assert.equal(valuationNumber(value), 0);
  }
  for (const value of [null, undefined, "", " ", false, true, [], {}, [0]]) {
    assert.equal(valuationNumber(value), null);
  }
});

test("strict decimal valuation format and finite range", () => {
  for (const [input, expected] of [[-42, -42], ["+12.5", 12.5],
    [" .25 ", 0.25], ["1e-8", 1e-8], ["-2E3", -2000]]) {
    assert.equal(valuationNumber(input), expected);
  }
  for (const value of [NaN, Infinity, -Infinity, "NaN", "Infinity",
    "0x10", "0b10", "12,50", "1_000", "10 EUR", "1e309", "1e-999",
    10n, Symbol("amount"), { valueOf: () => 10 }]) {
    assert.equal(valuationNumber(value), null);
  }
});

test("multiplication preserves missing inputs, known zero and signed values", () => {
  assert.equal(multiplyValuations(0, null), null);
  assert.equal(multiplyValuations(null, 0), null);
  assert.equal(multiplyValuations(0, 100), 0);
  assert.equal(multiplyValuations("-2", "3"), -6);
  assert.equal(multiplyValuations(Number.MAX_VALUE, 2), null);
  assert.equal(multiplyValuations(Number.MIN_VALUE, 0.1), null);
});

test("division rejects unknown and zero denominator, overflow and underflow", () => {
  assert.equal(divideValuations(0, 4), 0);
  assert.equal(divideValuations(-10, 4), -2.5);
  for (const value of [null, undefined, "", false, 0, "0", Infinity]) {
    assert.equal(divideValuations(4, value), null);
    if (value !== 0 && value !== "0") assert.equal(divideValuations(value, 4), null);
  }
  assert.equal(divideValuations(0, 0), null);
  assert.equal(divideValuations(Number.MAX_VALUE, 0.1), null);
  assert.equal(divideValuations(Number.MIN_VALUE, 10), null);
});

test("EUR conversion requires a valid amount and positive FX for USD/USDT", () => {
  assert.equal(valuationToEur("12.50", "EUR", null), 12.5);
  assert.equal(valuationToEur("-120", "USD", "1.2"), -100);
  assert.equal(valuationToEur(120, "USDT", 1.2), 100);
  assert.equal(valuationToEur(0, "USD", 1.2), 0);
  assert.equal(valuationToEur(null, "EUR", 1.2), null);
  for (const rate of [undefined, null, "", false, 0, -1, Infinity, "garbage"]) {
    assert.equal(valuationToEur(100, "USD", rate), null);
    assert.equal(valuationToEur(0, "USDT", rate), null);
  }
  for (const currency of [null, undefined, "", "BTC", "GBP"]) {
    assert.equal(valuationToEur(100, currency, 1.2), null);
  }
});

const result = (value, knownSubtotal, status, expectedCount, knownCount,
  unknownCount, error = null) =>
  ({ value, knownSubtotal, status, expectedCount, knownCount, unknownCount, error });

test("complete aggregation includes zero and signed amounts", () => {
  assert.deepEqual(sumValuations([100, "-25", 0]), result(75, 75, S.COMPLETE, 3, 3, 0));
  assert.deepEqual(sumValuations([10, -10]), result(0, 0, S.COMPLETE, 2, 2, 0));
});

test("partial aggregation never exposes a subtotal as a complete value", () => {
  assert.deepEqual(sumValuations([100, null, -25]), result(null, 75, S.PARTIAL, 3, 2, 1));
  assert.deepEqual(sumValuations([0, undefined]), result(null, 0, S.PARTIAL, 2, 1, 1));
  assert.deepEqual(sumValuations([100, , "bad"]), result(null, 100, S.PARTIAL, 3, 1, 2));
});

test("all missing differs from verified empty input", () => {
  assert.deepEqual(sumValuations([null, ""]), result(null, null, S.UNAVAILABLE, 2, 0, 2));
  assert.deepEqual(sumValuations([]), result(0, 0, S.COMPLETE, 0, 0, 0));
  for (const value of [null, undefined, {}, ""]) {
    assert.throws(() => sumValuations(value), TypeError);
  }
});

test("aggregate overflow is explicit and cannot produce non-finite JSON", () => {
  const values = [Number.MAX_VALUE, Number.MAX_VALUE, null];
  const actual = sumValuations(values);
  assert.deepEqual(actual, result(null, null, S.UNAVAILABLE, 3, 2, 1, "NUMERIC_OVERFLOW"));
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), actual);
  assert.deepEqual(sumValuations([Number.MAX_VALUE, Number.MAX_VALUE]),
    result(null, null, S.UNAVAILABLE, 2, 2, 0, "NUMERIC_OVERFLOW"));
});
