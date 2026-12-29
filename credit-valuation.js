import {
  valuationNumber, valuationToEur, sumValuations, divideValuations, multiplyValuations
} from "./valuation.js";

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = id => typeof id === "string" && id.trim().length > 0;
const absOrNull = value => value === null ? null : Math.abs(value);
const isLegacyDefault = value => value == null || value === "";
const utilization = (used, limit) => limit !== null && limit > 0
  ? multiplyValuations(divideValuations(used, limit), 100) : null;

function sourceKey(c) {
  return c?.source === "parqet" && validId(c.portfolioId) && validId(c.holdingId)
    ? JSON.stringify([c.portfolioId, c.holdingId]) : null;
}

function countKeys(items, getKey) {
  const counts = new Map();
  for (const c of items) {
    const key = getKey(c);
    if (key !== null) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

// The existing revolving-credit editor stores EUR. Older records with no
// currency therefore retain that default; an explicit unsupported currency
// must not be silently treated as EUR. Firefish is deliberately out of scope.
export function calculateRevolvingCreditValuation({ credits, creditSources, currency, fx }) {
  const inventoryAvailable = Array.isArray(credits);
  const items = inventoryAvailable ? Array.from(credits) : [];
  const revolving = items.filter(c => c?.type !== "firefish");
  const ids = countKeys(items, c => validId(c?.id) ? c.id : null);
  const links = countKeys(revolving, sourceKey);

  const rows = revolving.map(c => {
    const id = validId(c?.id) ? c.id : null;
    const typeKnown = isRecord(c) && (isLegacyDefault(c.type) || c.type === "revolving");
    const source = isLegacyDefault(c?.source) ? "manual" : c.source;
    const inputCurrency = isLegacyDefault(c?.currency) ? "EUR" : c.currency;
    const link = sourceKey(c);
    const duplicate = (id !== null && ids.get(id) > 1) || (link !== null && links.get(link) > 1);
    const identityKnown = id !== null && typeKnown && !duplicate;
    let usedEur = null;
    let sourceFound = null;
    let usageIssue = null;

    if (!identityKnown) {
      usageIssue = duplicate ? "DUPLICATE_CREDIT" : "INVALID_CREDIT";
    } else if (source === "parqet") {
      const holdings = link !== null && creditSources instanceof Map
        ? creditSources.get(c.portfolioId) : null;
      const matches = Array.isArray(holdings)
        ? holdings.filter(h => h?.id === c.holdingId) : [];
      const sold = matches[0]?.position?.isSold;
      sourceFound = matches.length === 1 && (sold == null || sold === false);
      if (!sourceFound) {
        usageIssue = matches.length > 1 ? "AMBIGUOUS_HOLDING" : "HOLDING_UNAVAILABLE";
      } else {
        // /performance currentValue is already denominated in the requested
        // currency. The credit's configured currency applies to its limit only.
        usedEur = absOrNull(valuationToEur(matches[0].position?.currentValue, currency, fx?.eurUsd));
        if (usedEur === null) usageIssue = "USAGE_UNAVAILABLE";
      }
    } else if (source === "manual") {
      // Legacy used is a fallback only for an absent activeAmount.
      // An explicitly invalid activeAmount must not resurrect old data.
      const rawAmount = Object.hasOwn(c, "activeAmount") ? c.activeAmount : c.used;
      usedEur = absOrNull(valuationToEur(rawAmount, inputCurrency, fx?.eurUsd));
      if (usedEur === null) usageIssue = "USAGE_UNAVAILABLE";
    } else {
      usageIssue = "UNKNOWN_SOURCE";
    }

    const rawLimit = identityKnown ? valuationNumber(c.limit) : null;
    const limitEur = rawLimit !== null && rawLimit >= 0
      ? valuationToEur(rawLimit, inputCurrency, fx?.eurUsd) : null;
    const headroomEur = usedEur !== null && limitEur !== null
      ? valuationNumber(limitEur - usedEur) : null;
    const availableEur = headroomEur === null ? null : Math.max(0, headroomEur);

    return {
      id, source, currency: inputCurrency, sourceFound, usageIssue,
      usedEur, limitEur, headroomEur, availableEur,
      utilizationPercent: utilization(usedEur, limitEur)
    };
  });

  const values = field => inventoryAvailable ? rows.map(c => c[field]) : [null];
  const creditsUsed = sumValuations(values("usedEur"));
  const creditsLimit = sumValuations(values("limitEur"));
  const creditsHeadroom = sumValuations(values("headroomEur"));
  // Preserve the existing conservative portfolio-level NET calculation:
  // overdrawn lines offset other lines' headroom before clamping to zero.
  // The known subtotal is a partial net calculation, not spendable liquidity.
  const creditsAvailable = {
    ...creditsHeadroom,
    value: creditsHeadroom.value === null ? null : Math.max(0, creditsHeadroom.value),
    knownSubtotal: creditsHeadroom.knownSubtotal === null ? null : Math.max(0, creditsHeadroom.knownSubtotal)
  };
  // Do not publish a complete net amount if the gross totals themselves
  // overflow, even if signed headroom happens to cancel.
  if (creditsUsed.error || creditsLimit.error) {
    Object.assign(creditsAvailable, { value: null, knownSubtotal: null,
      status: "UNAVAILABLE", error: "NUMERIC_OVERFLOW" });
  }

  return {
    inventoryAvailable,
    credits: rows,
    totals: {
      creditsUsed,
      creditsLimit,
      creditsHeadroom,
      creditsAvailable,
      freeCreditLiquidity: creditsAvailable,
      creditsUtilizationPercent: utilization(creditsUsed.value, creditsLimit.value),
      // Independent facility availability is informational; NOT the
      // portfolio-level net liquidity used by the SLM.
      creditsAvailableByFacility: sumValuations(values("availableEur"))
    }
  };
}
