import { expect, it } from "vitest";
import { RateLimiter } from "../src/index.js";

function setup(capacity: number, refillPerSecond: number) {
  const clock = { t: 0 };
  const limiter = new RateLimiter({ capacity, refillPerSecond, now: () => clock.t });
  return { clock, limiter };
}

function drain(limiter: RateLimiter, n: number) {
  for (let i = 0; i < n; i++) expect(limiter.tryTake()).toBe(true);
}

it("US1-AS1 allows a burst up to the capacity", () => {
  const { limiter } = setup(3, 1);
  expect([limiter.tryTake(), limiter.tryTake(), limiter.tryTake(), limiter.tryTake()]).toEqual([true, true, true, false]);
});

it("US1-AS2 refills over time", () => {
  const { clock, limiter } = setup(3, 2);
  drain(limiter, 3);
  expect(limiter.tryTake()).toBe(false);
  clock.t = 500;
  expect(limiter.available()).toBeCloseTo(1, 9);
  expect(limiter.tryTake()).toBe(true);
  expect(limiter.tryTake()).toBe(false);
});

it("US1-AS3 never holds more than the capacity", () => {
  const { clock, limiter } = setup(3, 2);
  clock.t = 3_600_000;
  expect(limiter.available()).toBe(3);
  drain(limiter, 1);
  clock.t = 7_200_000;
  expect(limiter.available()).toBe(3);
});

it("US1-AS4 throws a RangeError for a capacity or rate that is not positive", () => {
  for (const [capacity, refillPerSecond] of [[0, 1], [-1, 1], [1, 0], [1, -2], [Number.NaN, 1], [1, Number.NaN]]) {
    expect(() => new RateLimiter({ capacity: capacity!, refillPerSecond: refillPerSecond!, now: () => 0 })).toThrow(RangeError);
  }
});

it("US2-AS1 takes several tokens at once", () => {
  const { limiter } = setup(5, 1);
  expect(limiter.tryTake(3)).toBe(true);
  expect(limiter.available()).toBe(2);
});

it("US2-AS2 takes nothing when there are not enough tokens", () => {
  const { limiter } = setup(5, 1);
  expect(limiter.tryTake(3)).toBe(true);
  expect(limiter.tryTake(3)).toBe(false);
  expect(limiter.available()).toBe(2);
  expect(limiter.tryTake(2)).toBe(true);
});

it("US2-AS3 throws a RangeError for a cost above capacity or not positive", () => {
  const { limiter } = setup(5, 1);
  for (const cost of [6, 0, -1, Number.NaN]) expect(() => limiter.tryTake(cost)).toThrow(RangeError);
  expect(limiter.available()).toBe(5);
});

it("US3-AS1 says how long until a token is available", () => {
  const { limiter } = setup(2, 2);
  drain(limiter, 2);
  expect(limiter.msUntil(1)).toBe(500);
  expect(limiter.msUntil(2)).toBe(1000);
});

it("US3-AS2 returns 0 when there are enough tokens", () => {
  const { limiter } = setup(2, 2);
  expect(limiter.msUntil()).toBe(0);
  expect(limiter.msUntil(2)).toBe(0);
});

it("US3-AS3 rounds the wait up to whole milliseconds", () => {
  const { limiter } = setup(1, 3);
  expect(limiter.tryTake(0.5)).toBe(true);
  expect(limiter.msUntil(1)).toBe(167);
});

it("EC-1 does not use tokens on a failed take", () => {
  const { clock, limiter } = setup(2, 1);
  drain(limiter, 2);
  clock.t = 500;
  expect(limiter.tryTake()).toBe(false);
  clock.t = 1000;
  expect(limiter.tryTake()).toBe(true);
});

it("EC-2 accepts fractional costs", () => {
  const { limiter } = setup(1, 1);
  expect(limiter.tryTake(0.5)).toBe(true);
  expect(limiter.tryTake(0.5)).toBe(true);
  expect(limiter.tryTake(0.5)).toBe(false);
});

it("EC-3 adds and removes nothing when the clock goes backwards", () => {
  const { clock, limiter } = setup(2, 1);
  clock.t = 10_000;
  drain(limiter, 2);
  clock.t = 5_000;
  expect(limiter.available()).toBe(0);
  expect(limiter.tryTake()).toBe(false);
  clock.t = 10_000;
  expect(limiter.available()).toBe(0);
});

it("FR-001 starts full", () => {
  const { limiter } = setup(4, 1);
  expect(limiter.available()).toBe(4);
});

it("FR-002 refills continuously in fractions of a token", () => {
  const { clock, limiter } = setup(3, 2);
  drain(limiter, 3);
  clock.t = 250;
  expect(limiter.available()).toBeCloseTo(0.5, 9);
  clock.t = 750;
  expect(limiter.available()).toBeCloseTo(1.5, 9);
});

it("FR-004 throws a RangeError from msUntil for invalid costs", () => {
  const { limiter } = setup(2, 1);
  for (const cost of [3, 0, -1]) expect(() => limiter.msUntil(cost)).toThrow(RangeError);
});

it("FR-005 uses a cost of 1 by default", () => {
  const { limiter } = setup(2, 1);
  limiter.tryTake();
  expect(limiter.available()).toBe(1);
});
