import test from "node:test";
import assert from "node:assert/strict";
import { calculateAssetValuation } from "../asset-valuation.js";

const h = (id, currentValue, extra = {}) => ({ id, currency: "USD", position: { currentValue, ...extra } });
const f = (currency, equity, exposure, pnl) => ({ id: "future", currency, equity, exposure, pnl });
const run = overrides => calculateAssetValuation({
  holdings: [], assignments: {}, futures: [], currency: "EUR",
  fx: { eurUsd: 2, stale: false }, ...overrides
});

test("complete assigned assets, pot allocation, signed equity and absolute exposure", () => {
  const v = run({ holdings: [h("a", 100), h("b", 200), h("c", 300), h("u", 400), h("sold", 1000, {isSold:true})],
    assignments: { a: 1, b: "2", c: 3, sold: 1 },
    futures: [f("EUR", 50, -100, -10), f("USD", -20, 40, 4)] });
  assert.equal(v.totals.holdings.value, 1000);
  assert.deepEqual(Object.values(v.totals.buckets).map(x => x.value), [140, 200, 300]);
  assert.equal(v.totals.assignedAssets.value, 640);
  assert.equal(v.totals.futuresPnl.value, -8);
  assert.equal(v.totals.futuresExposure.value, 120);
  assert.equal(v.totals.futuresEffectiveLeverage, 3);
});

test("missing holding amount is unknown; true zero and unassigned holdings are distinct", () => {
  const v = run({holdings:[h("a", 100),h("b", null), h("c", 0), h("u", null)],
    assignments:{a:1,b:1,c:2}});
  assert.equal(v.totals.buckets["1"].status,"PARTIAL");
  assert.equal(v.totals.buckets["1"].value,null);
  assert.equal(v.totals.buckets["1"].knownSubtotal,100);
  assert.equal(v.totals.buckets["2"].value,0);
  assert.equal(v.totals.buckets["3"].value,0);
  assert.equal(v.totals.assignedAssets.knownSubtotal,100);
  assert.equal(v.totals.assignedAssets.unknownCount,1);
  assert.equal(v.totals.holdings.unknownCount,2);
  assert.equal(v.holdings[1].shares,null);
});

test("missing FX affects corresponding futures and pot 1, not EUR-only pots", () => {
  const v = run({ holdings:[h("a",100),h("b",20)], assignments:{a:1,b:2}, fx:{eurUsd:null,stale:true},
    futures:[f("EUR",30,60,-2),f("USD",50,100,10)] });
  for (const key of ["futuresEquity","futuresExposure","futuresPnl","assignedAssets"]) {
    assert.equal(v.totals[key].status,"PARTIAL");
    assert.equal(v.totals[key].value,null);
  }
  assert.equal(v.totals.futuresEffectiveLeverage,null);
  assert.equal(v.totals.buckets["1"].knownSubtotal,130);
  assert.equal(v.totals.buckets["2"].value,20);
});

test("stale FX can be numerically complete; requested currency not asset currency determines conversion", () => {
  const v = run({currency:"USD", holdings:[h("a",200)], assignments:{a:1},
    fx:{eurUsd:2,stale:true,date:"2026-01-01",source:"ECB"}, futures:[f("USDT",20,40,-2)]});
  assert.equal(v.totals.buckets["1"].value,110);
  assert.equal(v.totals.futuresEffectiveLeverage,2);
  assert.equal(v.fx.stale,true);
  assert.equal(v.totals.assignedAssets.status,"COMPLETE");
  assert.equal(run({holdings:[h("a",200)],assignments:{a:1}}).totals.assignedAssets.value,200);
});

test("missing list is not a verified empty inventory", () => {
  const v = run({holdings:null,futures:[f("EUR",20,40,0)]});
  assert.equal(v.holdingsAvailable,false);
  assert.equal(v.totals.holdings.status,"UNAVAILABLE");
  assert.equal(v.totals.buckets["1"].knownSubtotal,20);
  assert.equal(v.totals.buckets["2"].value,null);
  assert.equal(v.totals.assignedAssets.value,null);
  const w = run({futures:null});
  assert.equal(w.totals.futuresEquity.value,null);
  assert.equal(w.totals.buckets["1"].value,null);
  assert.equal(run({}).totals.assignedAssets.value,0);
  assert.equal(run({}).totals.futuresEffectiveLeverage,null);
});

test("unknown membership and duplicate identities cannot inflate assigned assets", () => {
  const v = run({holdings:[h("a",10),h("a",20),null,h("b",30),h("c",40)],
    assignments:{a:1,b:"invalid",c:3}});
  assert.equal(v.totals.assignedAssets.value,null);
  assert.equal(v.totals.assignedAssets.knownSubtotal,40);
  assert.equal(v.totals.assignedAssets.unknownCount,4);
  assert.equal(v.totals.buckets["2"].value,null);
  assert.equal(v.totals.buckets["3"].knownSubtotal,40);
  for (const assignment of [[1], true, {}, "4"]) {
    const w = run({holdings:[h("a",10)],assignments:{a:assignment}});
    assert.equal(w.totals.assignedAssets.value,null);
  }
});

test("invalid currency and unknown exposure do not create an effective leverage", () => {
  assert.equal(run({futures:[f(undefined,20,40,0)]}).totals.futuresEquity.value,null);
  assert.equal(run({futures:[f("EUR",20,null,0)]}).totals.futuresEffectiveLeverage,null);
  assert.equal(run({futures:[f("EUR",0,10,0)]}).totals.futuresEffectiveLeverage,null);
  assert.equal(run({futures:[f("EUR",-20,10,0)]}).totals.futuresEffectiveLeverage,null);
  assert.equal(run({futures:[f("EUR",20,0,0)]}).totals.futuresEffectiveLeverage,0);
});
