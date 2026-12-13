import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createParqetCache, parqetCacheKey } from "../parqet-cache.js";

const key = body => parqetCacheKey("/performance", { method: "POST", body });
test("keys include request parameters and ignore object property order", () => {
  assert.equal(key({ currency: "EUR", portfolioIds: ["a"] }), key({ portfolioIds: ["a"], currency: "EUR" }));
  assert.notEqual(key({ currency: "EUR" }), key({ currency: "USD" }));
  assert.notEqual(key({ portfolioIds: ["a"] }), key({ portfolioIds: ["b"] }));
  assert.throws(() => parqetCacheKey("/oauth2/token"));
});
test("persistent cache, concurrent writes, authorization isolation, corruption and clear", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "slm-cache-test-"));
  try {
    const file = path.join(dir, "parqet-cache.json");
    const cache = createParqetCache(file, { warn() {} });
    const k = key({ portfolioIds: ["a"] });
    const now = Date.now();
    assert.equal(await cache.get("a", k), null);
    await Promise.all([cache.put("a", k, { holdings: [] }, now), cache.put("a", "portfolios", [], now)]);
    const restarted = createParqetCache(file, { warn() {} });
    assert.deepEqual(await restarted.get("a", k), { fetchedAt: now, data: { holdings: [] } });
    assert.deepEqual((await restarted.get("a", "portfolios")).data, []);
    assert.equal(await restarted.get("b", k), null);
    await restarted.put("a", k, { older: true }, now - 1);
    assert.deepEqual((await restarted.get("a", k)).data, { holdings: [] });
    await fs.writeFile(file, "broken");
    assert.equal(await restarted.get("a", k), null);
    await restarted.put("b", k, {}, now);
    assert.equal(await restarted.get("a", k), null);
    await restarted.clear();
    assert.equal(await restarted.get("b", k), null);
    await assert.rejects(fs.access(file));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
