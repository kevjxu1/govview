import assert from "node:assert/strict";
import { test } from "node:test";
import { ByteLruCache } from "../lib/cache/byte-lru.ts";
import { CacheAside } from "../lib/cache/cache-aside.ts";

const value = (size: number) => new Uint8Array(size);
// Each entry below costs 1,000 bytes: 798 of value, a one-character key and the fixed allowance.
const entry = () => value(798);

test("drops the least recently used entry to stay within the byte budget", () => {
  const cache = new ByteLruCache({ maxBytes: 2000, ttlMs: 60_000 });
  cache.set("a", entry());
  cache.set("b", entry());
  cache.get("a");
  cache.set("c", entry());
  assert.equal(cache.get("b"), undefined);
  assert.ok(cache.get("a") && cache.get("c"));
  assert.equal(cache.bytes, 2000);

  cache.set("d", value(5000));
  assert.equal(cache.get("d"), undefined, "a value larger than the budget is not stored");
  assert.equal(cache.size, 2, "and does not push anything else out");
  cache.set("a", value(98));
  assert.equal(cache.bytes, 1300, "replacing a value counts only the new one");
});

test("expires a fixed time after storing, even if read often, and frees the memory", () => {
  let now = 0;
  const cache = new ByteLruCache({ maxBytes: 10_000, ttlMs: 60_000, now: () => now });
  cache.set("a", entry());
  cache.set("b", entry());
  now = 59_999;
  assert.ok(cache.get("a"));
  now = 60_000;
  assert.equal(cache.get("a"), undefined);
  cache.set("c", entry());
  assert.equal(cache.size, 1, "the never-read expired entry is swept");
});

const aside = () => new CacheAside(new ByteLruCache({ maxBytes: 10_000, ttlMs: 60_000 }));

test("loads once for simultaneous misses and gives each caller its own copy", async () => {
  const cache = aside();
  let loads = 0;
  const load = async () => ({ n: ++loads, list: [1] });
  const [first, second] = await Promise.all([cache.getOrLoad("k", load), cache.getOrLoad("k", load)]);
  first!.list.push(2);
  assert.deepEqual(second, { n: 1, list: [1] });
  assert.deepEqual(await cache.getOrLoad("k", load), { n: 1, list: [1] });
  assert.equal(loads, 1);
});

test("stores neither failures nor missing results", async () => {
  const cache = aside();
  await assert.rejects(cache.getOrLoad("k", async () => Promise.reject(new Error("database down"))), /down/);
  assert.equal(await cache.getOrLoad("k", async () => null), null);
  assert.equal(await cache.getOrLoad("k", async () => "found"), "found");
});
