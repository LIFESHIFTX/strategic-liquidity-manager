import { valuationNumber, valuationToEur, sumValuations, divideValuations } from "./valuation.js";

const BUCKETS = ["1", "2", "3"];
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = id => typeof id === "string" && id.trim().length > 0;
const absOrNull = value => value === null ? null : Math.abs(value);

// Evaluate raw inputs BEFORE the legacy dashboard normalizes missing numbers.
// Holdings currentValue is in the currency requested from /performance,
// not necessarily the individual asset's trading currency.
export function calculateAssetValuation({ holdings, assignments, futures, currency, fx }) {
  const holdingsAvailable = Array.isArray(holdings);
  const futuresAvailable = Array.isArray(futures);
  const assignmentsAvailable = isRecord(assignments);
  const active = holdingsAvailable
    ? Array.from(holdings).filter(h => h?.position?.isSold !== true) : [];
  const idCounts = new Map();
  for (const h of active) {
    if (validId(h?.id)) idCounts.set(h.id, (idCounts.get(h.id) || 0) + 1);
  }

  const holdingValues = active.map(h => {
    const identityKnown = isRecord(h) && validId(h.id) && idCounts.get(h.id) === 1;
    const rawBucket = identityKnown && assignmentsAvailable && Object.hasOwn(assignments, h.id)
      ? assignments[h.id] : null;
    const bucket = (typeof rawBucket === "string" || typeof rawBucket === "number") &&
      BUCKETS.includes(String(rawBucket)) ? String(rawBucket) : null;
    const assignmentKnown = identityKnown && assignmentsAvailable && (rawBucket == null || bucket !== null);
    return {
      id: identityKnown ? h.id : null,
      bucket,
      assignmentKnown,
      currentValueEur: identityKnown ? valuationToEur(h.position?.currentValue, currency, fx?.eurUsd) : null,
      currentPrice: identityKnown ? valuationNumber(h.position?.currentPrice) : null,
      shares: identityKnown ? valuationNumber(h.position?.shares) : null
    };
  });

  // Unknown membership may affect any bucket. Do not silently drop it.
  // A missing list is represented by one unknown source, not a known empty list.
  const unknownMembership = holdingsAvailable
    ? holdingValues.filter(h => !h.assignmentKnown).map(() => null) : [null];
  const futureValues = futuresAvailable ? Array.from(futures, f => ({
    id: validId(f?.id) ? f.id : null,
    equityEur: valuationToEur(f?.equity, f?.currency, fx?.eurUsd),
    exposureEur: absOrNull(valuationToEur(f?.exposure, f?.currency, fx?.eurUsd)),
    pnlEur: valuationToEur(f?.pnl, f?.currency, fx?.eurUsd)
  })) : [];
  const contributions = field => futuresAvailable ? futureValues.map(f => f[field]) : [null];
  const equity = contributions("equityEur");
  const futuresEquity = sumValuations(equity);
  const futuresExposure = sumValuations(contributions("exposureEur"));
  const futuresPnl = sumValuations(contributions("pnlEur"));
  const futuresEffectiveLeverage = futuresEquity.value !== null && futuresEquity.value > 0
    ? divideValuations(futuresExposure.value, futuresEquity.value) : null;

  const bucketValues = Object.fromEntries(BUCKETS.map(bucket => [
    bucket, holdingValues.filter(h => h.assignmentKnown && h.bucket === bucket).map(h => h.currentValueEur)
  ]));
  const buckets = Object.fromEntries(BUCKETS.map(bucket => [
    bucket, sumValuations([...bucketValues[bucket], ...unknownMembership, ...(bucket === "1" ? equity : [])])
  ]));

  return {
    currency: "EUR",
    requestedCurrency: currency,
    holdingsAvailable,
    futuresAvailable,
    fx: {
      eurUsd: valuationNumber(fx?.eurUsd) > 0 ? valuationNumber(fx.eurUsd) : null,
      date: fx?.date ?? null,
      source: fx?.source ?? null,
      stale: fx?.stale === true
    },
    holdings: holdingValues,
    futures: futureValues,
    totals: {
      holdings: sumValuations(holdingsAvailable ? holdingValues.map(h => h.currentValueEur) : [null]),
      buckets,
      // Aggregate raw contributions, not bucket totals: preserves known
      // subtotals and counts each unknown membership only once.
      assignedAssets: sumValuations([...BUCKETS.flatMap(bucket => bucketValues[bucket]), ...unknownMembership, ...equity]),
      futuresEquity,
      futuresExposure,
      futuresPnl,
      futuresEffectiveLeverage
    }
  };
}
