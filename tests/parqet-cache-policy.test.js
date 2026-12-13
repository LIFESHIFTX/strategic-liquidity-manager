import test from "node:test";
import assert from "node:assert/strict";
import { resolveParqetData, CACHE_POLICIES as P } from "../parqet-cache.js";
const now = 2000000;
const entry = { data: { items: [] }, fetchedAt: now - 1000 };
const error = status => Object.assign(new Error("API error"), { status });
function setup(policy, { cached = entry, failure, key = "portfolios" } = {}) {
  let reads = 0, calls = 0;
  const run = () => resolveParqetData({ policy, key, now: () => now,
    readCache: async () => { reads++; return cached; },
    fetchLive: async () => { calls++; if (failure) throw failure; return { ...entry, fetchedAt: now }; } });
  return { run, counts: () => [reads, calls] };
}
test("LIVE_FIRST prefers live and preserves timestamp", async () => {
  const s = setup(P.LIVE_FIRST); assert.deepEqual(await s.run(), {data: entry.data, source:"LIVE", fetchedAt:now, stale:false}); assert.deepEqual(s.counts(), [0,1]);
});
test("CACHE_FIRST fresh hit avoids API; TTL boundary triggers live", async () => {
  const s = setup(P.CACHE_FIRST); assert.equal((await s.run()).source,"CACHED"); assert.deepEqual(s.counts(),[1,0]);
  const t = setup(P.CACHE_FIRST,{cached:{...entry,fetchedAt:now-900000}}); assert.equal((await t.run()).source,"LIVE");
});
test("CACHE_ONLY stale hit and miss never call API", async () => {
  const s = setup(P.CACHE_ONLY,{cached:{...entry,fetchedAt:now-900000}}); assert.equal((await s.run()).stale,true); assert.deepEqual(s.counts(),[1,0]);
  const t = setup(P.CACHE_ONLY,{cached:null}); assert.equal(await t.run(),null); assert.deepEqual(t.counts(),[1,0]);
});
test("transient failures use stale cache, miss preserves original error", async () => {
  for (const status of [429,500,502,503,504]) {
    const failure = error(status); const s = setup(P.LIVE_FIRST,{failure,cached:{...entry,fetchedAt:now-900000}}); assert.equal((await s.run()).stale,true);
    await assert.rejects(setup(P.LIVE_FIRST,{failure,cached:null}).run(), e => e === failure);
  }
});
test("authorization and other non-transient errors never fall back", async () => {
  for (const status of [400,401,403,404]) { const failure = error(status); const s = setup(P.LIVE_FIRST,{failure}); await assert.rejects(s.run(), e => e === failure); assert.deepEqual(s.counts(),[0,1]); }
});
test("performance TTL and invalid cached data", async () => {
  const key = "performance:" + "a".repeat(64);
  const s = setup(P.CACHE_ONLY,{key,cached:{data:{holdings:[]},fetchedAt:now-300000}}); assert.equal((await s.run()).stale,true);
  for (const cached of [entry,{...entry,fetchedAt:now+1},{...entry,data:{}}]) assert.equal(await setup(P.CACHE_ONLY,{key,cached}).run(),null);
});
test("invalid policy and key fail closed", async () => {
  await assert.rejects(setup("INVALID").run()); await assert.rejects(setup(P.CACHE_ONLY,{key:"invalid"}).run());
});

test("critical authorization persistence failure never falls back", async () => {
  const failure = Object.assign(
    new Error("Critical Parqet authorization persistence failure"),
    {
      status: 500,
      code: "PARQET_AUTH_PERSISTENCE_FAILURE"
    }
  );

  const staleEntry = { ...entry, fetchedAt: now - 900000 };

  const live = setup(P.LIVE_FIRST, {
    failure,
    cached: staleEntry
  });

  await assert.rejects(live.run(), e => e === failure);
  assert.deepEqual(live.counts(), [0, 1]);

  const cached = setup(P.CACHE_FIRST, {
    failure,
    cached: staleEntry
  });

  await assert.rejects(cached.run(), e => e === failure);
  assert.deepEqual(cached.counts(), [1, 1]);
});
