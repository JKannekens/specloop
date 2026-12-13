import { expect, it } from "vitest";
import { allocate, splitEvenly } from "../src/index.js";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

it("US1-AS1 gives the extra cent to the first person", () => {
  expect(splitEvenly(1000, 3)).toEqual([334, 333, 333]);
  expect(splitEvenly(1001, 3)).toEqual([334, 334, 333]);
  expect(splitEvenly(5, 7)).toEqual([1, 1, 1, 1, 1, 0, 0]);
});

it("US1-AS2 splits an even total equally", () => {
  expect(splitEvenly(1000, 4)).toEqual([250, 250, 250, 250]);
  expect(splitEvenly(99, 1)).toEqual([99]);
});

it("US1-AS3 throws a RangeError for fewer than 1 person or a fraction", () => {
  for (const n of [0, -2, 1.5, Number.NaN]) expect(() => splitEvenly(100, n)).toThrow(RangeError);
});

it("US2-AS1 splits exactly by weights", () => {
  expect(allocate(1000, [70, 20, 10])).toEqual([700, 200, 100]);
});

it("US2-AS2 hands out leftover cents to make the total", () => {
  expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
});

it("US2-AS3 gives leftover cents to the largest remainders", () => {
  expect(allocate(5, [1, 3])).toEqual([1, 4]);
  expect(allocate(10, [3, 3, 1])).toEqual([4, 4, 2]);
  expect(allocate(100, [1, 2, 3, 4, 5, 6])).toEqual([5, 9, 14, 19, 24, 29]);
});

it("US2-AS4 splits a negative total like a positive one, negated", () => {
  expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
  expect(allocate(-5, [1, 3])).toEqual([-1, -4]);
  expect(splitEvenly(-1000, 3)).toEqual([-334, -333, -333]);
});

it("US2-AS5 throws a RangeError for invalid weights", () => {
  for (const w of [[], [0, 0], [1, -1], [1, 0.5], [Number.NaN]]) {
    expect(() => allocate(100, w), JSON.stringify(w)).toThrow(RangeError);
  }
});

it("EC-1 gives 0 to every part of a zero total", () => {
  expect(allocate(0, [1, 2, 3])).toEqual([0, 0, 0]);
  expect(splitEvenly(0, 2)).toEqual([0, 0]);
});

it("EC-2 gives 0 cents to a weight of 0", () => {
  expect(allocate(100, [1, 0, 1])).toEqual([50, 0, 50]);
  expect(allocate(101, [1, 0, 1])).toEqual([51, 0, 50]);
});

it("FR-001 always adds up to the total in whole cents", () => {
  for (const total of [1, 7, 99, 100, 101, 12345, 999999]) {
    for (const w of [[1], [1, 1], [3, 7, 11], [5, 5, 5, 5, 5, 5, 5], [100, 1], [2, 0, 9]]) {
      const parts = allocate(total, w);
      expect(sum(parts)).toBe(total);
      for (const p of parts) expect(Number.isInteger(p)).toBe(true);
    }
  }
});

it("FR-002 breaks ties in favour of the earlier part", () => {
  expect(allocate(2, [1, 1, 1, 1])).toEqual([1, 1, 0, 0]);
  expect(allocate(1, [2, 1, 2, 1])).toEqual([1, 0, 0, 0]);
});

it("FR-004 matches allocate with weights of 1", () => {
  for (const [t, n] of [[1000, 3], [17, 5], [3, 8]] as const) {
    expect(splitEvenly(t, n)).toEqual(allocate(t, Array(n).fill(1)));
  }
});

it("FR-005 throws a RangeError for a total that is not whole", () => {
  expect(() => allocate(10.5, [1])).toThrow(RangeError);
  expect(() => splitEvenly(10.5, 2)).toThrow(RangeError);
});
