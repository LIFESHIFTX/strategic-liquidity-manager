import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

export function parqetCacheKey(endpoint, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  if (endpoint === "/portfolios" && method === "GET" && options.body == null) return "portfolios";
  if (endpoint !== "/performance" || method !== "POST") throw new Error("Unsupported cache request");
  const body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
  if (!isObject(body)) throw new Error("Invalid performance request");
  return "performance:" + crypto.createHash("sha256").update(JSON.stringify(canonical(body))).digest("hex");
}

export function createParqetCache(file, { warn = console.warn } = {}) {
  let queue = Promise.resolve();
  const serial = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };
  const validId = id => typeof id === "string" && id.length > 0;
  const validKey = key => typeof key === "string" && /^(portfolios|performance:[a-f0-9]{64})$/.test(key);
  const empty = authorizationId => ({ schemaVersion: 1, authorizationId, entries: {} });
  async function load(id) {
    try {
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      if (saved?.schemaVersion === 1 && saved.authorizationId === id && isObject(saved.entries)) return saved;
    } catch (err) {
      if (err.code !== "ENOENT") warn("Cannot read Parqet cache:", err.code || err.name);
    }
    return empty(id);
  }
  async function persist(value) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  return {
    get(id, key) {
      return serial(async () => {
        if (!validId(id) || !validKey(key)) return null;
        const entry = (await load(id)).entries[key];
        if (!isObject(entry) || !Number.isSafeInteger(entry.fetchedAt) || entry.fetchedAt <= 0 || entry.fetchedAt > Date.now() || (!isObject(entry.data) && !Array.isArray(entry.data))) return null;
        return entry;
      });
    },
    put(id, key, data, fetchedAt = Date.now()) {
      return serial(async () => {
        if (!validId(id) || !validKey(key) || (!isObject(data) && !Array.isArray(data)) || !Number.isSafeInteger(fetchedAt) || fetchedAt <= 0 || fetchedAt > Date.now()) throw new Error("Invalid cache entry");
        const saved = await load(id);
        if (saved.entries[key]?.fetchedAt > fetchedAt) return;
        saved.entries[key] = { fetchedAt, data };
        await persist(saved);
      });
    },
    clear() { return serial(() => fs.rm(file, { force: true })); }
  };
}

export const CACHE_POLICIES = Object.freeze({ LIVE_FIRST: "LIVE_FIRST", CACHE_FIRST: "CACHE_FIRST", CACHE_ONLY: "CACHE_ONLY" });

export function isCacheFallbackError(error) {
  // Local authorization persistence failures must never trigger cache fallback.
  if (error?.code === "PARQET_AUTH_PERSISTENCE_FAILURE") return false;
  const status = error?.status;
  return status === 429 || [500, 502, 503, 504].includes(status) ||
    error?.code === "PARQET_NETWORK_ERROR";
}

// Dependency-injected policy engine. Authorization must be checked by the caller
// before returning any result, including after an asynchronous cache read.
export async function resolveParqetData({ policy, key, readCache, fetchLive, now = Date.now }) {
  if (!Object.values(CACHE_POLICIES).includes(policy)) throw new Error("Invalid cache policy");
  if (!/^(portfolios|performance:[a-f0-9]{64})$/.test(key)) throw new Error("Invalid cache key");
  const ttl = key === "portfolios" ? 900000 : 300000;
  const validData = data => key === "portfolios" ? Array.isArray(data?.items) : Array.isArray(data?.holdings);
  const result = (entry, source) => ({ data: entry.data, source, fetchedAt: entry.fetchedAt,
    stale: source === "CACHED" && now() - entry.fetchedAt >= ttl });
  async function cached() {
    const entry = await readCache();
    return entry && validData(entry.data) && Number.isSafeInteger(entry.fetchedAt) &&
      entry.fetchedAt > 0 && entry.fetchedAt <= now() ? result(entry, "CACHED") : null;
  }
  if (policy !== CACHE_POLICIES.LIVE_FIRST) {
    const hit = await cached();
    if (policy === CACHE_POLICIES.CACHE_ONLY || (hit && !hit.stale)) return hit;
  }
  try {
    const entry = await fetchLive();
    if (!entry || !validData(entry.data) || !Number.isSafeInteger(entry.fetchedAt) ||
        entry.fetchedAt <= 0 || entry.fetchedAt > now()) throw new Error("Invalid live response");
    return result(entry, "LIVE");
  } catch (error) {
    if (!isCacheFallbackError(error)) throw error;
    const hit = await cached();
    if (hit) return hit;
    throw error;
  }
}
