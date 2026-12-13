import { expect, it } from "vitest";
import { LruCache } from "../src/index.js";

function clock(start = 0) {
  const c = { t: start, now: () => c.t };
  return c;
}

it("US1-AS1 evicts the least recently set key", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  expect(cache.has("a")).toBe(false);
  expect(cache.get("a")).toBeUndefined();
  expect(cache.get("b")).toBe(2);
  expect(cache.get("c")).toBe(3);
  expect(cache.size).toBe(2);
});

it("US1-AS2 counts get as a use", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.get("a")).toBe(1);
  cache.set("c", 3);
  expect(cache.has("b")).toBe(false);
  expect(cache.get("a")).toBe(1);
  expect(cache.get("c")).toBe(3);
});

it("US1-AS3 replaces the value and counts set as a use", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 10);
  cache.set("c", 3);
  expect(cache.get("a")).toBe(10);
  expect(cache.has("b")).toBe(false);
  expect(cache.size).toBe(2);
});

it("US1-AS4 throws a RangeError for a capacity below 1 or not whole", () => {
  for (const c of [0, -1, 1.5, Number.NaN]) expect(() => new LruCache(c)).toThrow(RangeError);
});

it("US2-AS1 returns an entry before its time to live has passed", () => {
  const t = clock();
  const cache = new LruCache<string, number>(10, { ttlMs: 1000, now: t.now });
  cache.set("a", 1);
  t.t = 999;
  expect(cache.get("a")).toBe(1);
});

it("US2-AS2 hides an entry once its time to live has passed", () => {
  const t = clock();
  const cache = new LruCache<string, number>(10, { ttlMs: 1000, now: t.now });
  cache.set("a", 1);
  t.t = 1000;
  expect(cache.size).toBe(0);
  expect(cache.keys()).toEqual([]);
  expect(cache.has("a")).toBe(false);
  expect(cache.get("a")).toBeUndefined();
});

it("US2-AS3 restarts the time to live when an entry is set again", () => {
  const t = clock();
  const cache = new LruCache<string, number>(10, { ttlMs: 1000, now: t.now });
  cache.set("a", 1);
  t.t = 500;
  cache.set("a", 2);
  t.t = 1400;
  expect(cache.get("a")).toBe(2);
  t.t = 1500;
  expect(cache.get("a")).toBeUndefined();
});

it("US2-AS4 does not extend the time to live on get", () => {
  const t = clock();
  const cache = new LruCache<string, number>(10, { ttlMs: 1000, now: t.now });
  cache.set("a", 1);
  t.t = 500;
  expect(cache.get("a")).toBe(1);
  t.t = 1000;
  expect(cache.get("a")).toBeUndefined();
});

it("US3-AS1 lists keys from most to least recently used", () => {
  const cache = new LruCache<string, number>(5);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  cache.get("a");
  expect(cache.keys()).toEqual(["a", "c", "b"]);
});

it("US3-AS2 does not count has as a use", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.has("a")).toBe(true);
  cache.set("c", 3);
  expect(cache.has("a")).toBe(false);
  expect(cache.has("b")).toBe(true);
});

it("US3-AS3 reports whether delete removed a live entry", () => {
  const t = clock();
  const cache = new LruCache<string, number>(5, { ttlMs: 100, now: t.now });
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.delete("a")).toBe(true);
  expect(cache.has("a")).toBe(false);
  expect(cache.delete("a")).toBe(false);
  expect(cache.delete("zzz")).toBe(false);
  t.t = 100;
  expect(cache.delete("b")).toBe(false);
  expect(cache.size).toBe(0);
});

it("EC-1 keeps only the last key with capacity 1", () => {
  const cache = new LruCache<string, number>(1);
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.keys()).toEqual(["b"]);
});

it("EC-2 never evicts when setting an existing key in a full cache", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("b", 3);
  expect(cache.keys()).toEqual(["b", "a"]);
});

it("FR-001 keys, size and delete do not change the order", () => {
  const cache = new LruCache<string, number>(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  cache.keys();
  void cache.size;
  cache.delete("b");
  cache.set("d", 4);
  cache.set("e", 5);
  expect(cache.keys()).toEqual(["e", "d", "c"]);
});

it("FR-004 removes expired entries before evicting a live one", () => {
  const t = clock();
  const cache = new LruCache<string, number>(2, { ttlMs: 1000, now: t.now });
  cache.set("a", 1);
  t.t = 100;
  cache.set("b", 2);
  t.t = 150;
  cache.get("a");
  t.t = 1050;
  cache.set("c", 3);
  expect(cache.get("b")).toBe(2);
  expect(cache.get("c")).toBe(3);
  expect(cache.size).toBe(2);
});

it("FR-005 never expires entries without ttlMs", () => {
  const t = clock();
  const cache = new LruCache<string, number>(2, { now: t.now });
  cache.set("a", 1);
  t.t = 1e12;
  expect(cache.get("a")).toBe(1);
});

it("FR-006 throws a RangeError for a ttlMs that is not positive", () => {
  for (const ttlMs of [0, -5, Number.NaN]) expect(() => new LruCache(2, { ttlMs })).toThrow(RangeError);
});

it("FR-007 compares object keys by identity", () => {
  const k1 = { id: 1 };
  const cache = new LruCache<object, string>(2);
  cache.set(k1, "x");
  expect(cache.get(k1)).toBe("x");
  expect(cache.get({ id: 1 })).toBeUndefined();
});
