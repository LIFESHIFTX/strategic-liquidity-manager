import test from "node:test";
import assert from "node:assert/strict";
import { calculateRevolvingCreditValuation } from "../credit-valuation.js";

const manual = (id, activeAmount, limit, currency = "EUR") =>
  ({id, source: "manual", type: "revolving", activeAmount, limit, currency});
const linked = (id, holdingId, limit, currency = "EUR") =>
  ({id, source: "parqet", type: "revolving", portfolioId: "P", holdingId, limit, currency});
const holding = (id, currentValue, extra = {}) => ({id, position:{currentValue,...extra}});
const run = (credits, holdings = [], options = {}) => calculateRevolvingCreditValuation({
  credits, creditSources: new Map([["P", holdings]]), currency: "EUR", fx:{eurUsd:2}, ...options
});

test("manual and linked complete credits, legacy used fallback and firefish exclusion", () => {
  const result = run([manual("A",200,1000), linked("B","h",2000),
    { id:"legacy",used:100,limit:500 }, { id:"F",type:"firefish",activeAmount:9999 }],
    [holding("h",-600)]);
  const t = result.totals;
  assert.equal(result.credits.length,3);
  assert.equal(t.creditsUsed.value,900);
  assert.equal(t.creditsLimit.value,3500);
  assert.equal(t.creditsAvailable.value,2600);
  assert.equal(t.freeCreditLiquidity.value,2600);
  assert.equal(t.creditsUsed.status,"COMPLETE");
  assert.equal(t.creditsUtilizationPercent,900/3500*100);
  assert.equal(result.credits[1].sourceFound,true);
});

test("explicit zero is known; missing or sold linked holding and saved fallback are not", () => {
  const result = run([linked("A","zero",100),{...linked("B","missing",200),activeAmount:0},
    linked("C","sold",300),linked("D","blank",400)],
    [holding("zero",0),holding("sold",0,{isSold:true}),holding("blank",null)]);
  assert.deepEqual(result.credits.map(c=>c.usedEur),[0,null,null,null]);
  assert.deepEqual(result.credits.map(c=>c.sourceFound),[true,false,false,true]);
  assert.equal(result.totals.creditsLimit.value,1000);
  assert.equal(result.totals.creditsUsed.knownSubtotal,0);
  assert.equal(result.totals.creditsUsed.value,null);
  assert.equal(result.totals.creditsAvailable.knownSubtotal,100);
  assert.equal(result.totals.creditsAvailable.value,null);
  assert.equal(result.totals.creditsUtilizationPercent,null);
  assert.equal(result.credits[0].utilizationPercent,0);
  assert.equal(run([linked("A","h",100)],[holding("h",0,{isSold:"false"})]).credits[0].usedEur,null);
});

test("manual missing and malformed amount or limit are not silently zero", () => {
  const result = run([{...manual("A","bad",100),used:25}, {...manual("B",null,100),used:25},
    manual("C",50,-100),manual("D",25,null),manual("E",-10,100)]);
  assert.deepEqual(result.credits.map(c=>c.usedEur),[null,null,50,25,10]);
  assert.deepEqual(result.credits.map(c=>c.limitEur),[100,100,null,null,100]);
  assert.equal(result.totals.creditsAvailable.value,null);
  assert.equal(result.totals.creditsAvailable.knownSubtotal,90);
  assert.equal(result.totals.creditsAvailable.status,"PARTIAL");
});

test("credit usage and limits converted from correct independent currencies", () => {
  const result = run([manual("A",200,1000,"USD"),linked("B","h",1000,"USD")],
    [holding("h",-150)]);
  assert.deepEqual(result.credits.map(c=>[c.usedEur,c.limitEur]),[[100,500],[150,500]]);
  assert.equal(result.totals.creditsAvailable.value,750);
  const nonEur = run([linked("C","h",1000,"EUR")],[holding("h",-200)],{currency:"USD"});
  assert.equal(nonEur.credits[0].usedEur,100);
  assert.equal(nonEur.credits[0].limitEur,1000);
});

test("FX outage affects only values that require conversion", () => {
  const result = run([manual("A",100,500),manual("B",200,1000,"USD"),
    linked("C","h",1000,"USD")],[holding("h",-150)],{fx:{eurUsd:null,stale:true}});
  assert.deepEqual(result.credits.map(c=>[c.usedEur,c.limitEur]),[[100,500],[null,null],[150,null]]);
  assert.equal(result.totals.creditsUsed.knownSubtotal,250);
  assert.equal(result.totals.creditsAvailable.knownSubtotal,400);
  assert.equal(result.totals.creditsAvailable.value,null);
  assert.equal(result.totals.creditsLimit.status,"PARTIAL");
  const stale = run([manual("A",200,1000,"USD")],[],{fx:{eurUsd:2,stale:true}});
  assert.equal(stale.totals.creditsAvailable.value,400);
});

test("overdrawn credit lines preserve conservative net headroom, zero limit ratio unknown", () => {
  const result = run([manual("A",1200,1000),manual("B",100,500),manual("C",10,0)]);
  assert.deepEqual(result.credits.map(c=>c.availableEur),[0,400,0]);
  assert.equal(result.totals.creditsHeadroom.value,190);
  assert.equal(result.totals.creditsAvailable.value,190);
  assert.equal(result.totals.creditsAvailableByFacility.value,400);
  assert.equal(result.credits[0].utilizationPercent,120);
  assert.equal(result.credits[2].utilizationPercent,null);
  assert.equal(run([manual("A",100,0)]).totals.creditsAvailable.value,0);
});

test("duplicate credit identities, duplicate source links and ambiguous holdings fail closed", () => {
  const r = run([manual("dup",0,100),manual("dup",0,100),
    linked("B","same",100),linked("C","same",100),linked("D","ambig",100)],
    [holding("same",0),holding("ambig",0),holding("ambig",0)]);
  assert.deepEqual(r.credits.map(c=>c.usageIssue),[
    "DUPLICATE_CREDIT","DUPLICATE_CREDIT","DUPLICATE_CREDIT","DUPLICATE_CREDIT","AMBIGUOUS_HOLDING"]);
  assert.equal(r.totals.creditsAvailable.value,null);
  assert.equal(r.totals.creditsLimit.knownSubtotal,100);
});

test("missing and unknown inventory differs from known empty revolving inventory", () => {
  for (const input of [null,undefined,{},[null],[{id:"A",type:"unknown",limit:100}],
    [{id:"A",source:"unknown",activeAmount:0,limit:100}]]) {
    assert.equal(run(input).totals.creditsAvailable.value,null);
  }
  for (const input of [[],[{id:"F",type:"firefish"}]]) {
    assert.equal(run(input).totals.creditsAvailable.value,0);
    assert.equal(run(input).totals.creditsUtilizationPercent,null);
  }
  const badCurrency = run([manual("A",0,100,"GBP")]);
  assert.equal(badCurrency.totals.creditsAvailable.value,null);
});

test("overflow of gross credit totals cannot produce a complete net liquidity", () => {
  const result = run([manual("A",Number.MAX_VALUE,Number.MAX_VALUE),
    manual("B",Number.MAX_VALUE,Number.MAX_VALUE)]);
  assert.equal(result.totals.creditsUsed.error,"NUMERIC_OVERFLOW");
  assert.equal(result.totals.creditsAvailable.status,"UNAVAILABLE");
  assert.equal(result.totals.creditsAvailable.error,"NUMERIC_OVERFLOW");
  assert.equal(result.totals.freeCreditLiquidity.value,null);
});
