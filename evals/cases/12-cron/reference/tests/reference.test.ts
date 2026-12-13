import { expect, it } from "vitest";
import { nextRun } from "../src/index.js";

const next = (expr: string, after: string) => nextRun(expr, new Date(after)).toISOString();

it("US1-AS1 runs every 15 minutes", () => {
  expect(next("*/15 * * * *", "2026-01-01T10:07:00Z")).toBe("2026-01-01T10:15:00.000Z");
  expect(next("*/15 * * * *", "2026-01-01T10:45:00Z")).toBe("2026-01-01T11:00:00.000Z");
  expect(next("*/15 * * * *", "2026-01-01T23:59:00Z")).toBe("2026-01-02T00:00:00.000Z");
});

it("US1-AS2 returns a time strictly after the given time", () => {
  expect(next("0 9 * * *", "2026-01-01T09:00:00Z")).toBe("2026-01-02T09:00:00.000Z");
  expect(next("0 9 * * *", "2026-01-01T08:59:00Z")).toBe("2026-01-01T09:00:00.000Z");
});

it("US1-AS3 runs on a day of the month", () => {
  expect(next("30 8 1 * *", "2026-01-15T00:00:00Z")).toBe("2026-02-01T08:30:00.000Z");
  expect(next("30 8 1 * *", "2026-12-15T00:00:00Z")).toBe("2027-01-01T08:30:00.000Z");
});

it("US1-AS4 rounds a time with seconds up to the next minute", () => {
  expect(next("* * * * *", "2026-01-01T10:07:30Z")).toBe("2026-01-01T10:08:00.000Z");
  expect(next("* * * * *", "2026-01-01T10:07:00.001Z")).toBe("2026-01-01T10:08:00.000Z");
});

it("US2-AS1 finds the next leap day", () => {
  expect(next("0 0 29 2 *", "2026-03-01T00:00:00Z")).toBe("2028-02-29T00:00:00.000Z");
  expect(next("0 0 29 2 *", "2096-03-01T00:00:00Z")).toBe("2104-02-29T00:00:00.000Z");
});

it("US2-AS2 skips weekends", () => {
  expect(next("0 12 * * 1-5", "2026-01-02T12:00:00Z")).toBe("2026-01-05T12:00:00.000Z");
  expect(next("0 12 * * 0", "2026-01-02T12:00:00Z")).toBe("2026-01-04T12:00:00.000Z");
});

it("US2-AS3 matches either day field when both are restricted", () => {
  expect(next("0 0 13 * 5", "2026-01-01T00:00:00Z")).toBe("2026-01-02T00:00:00.000Z");
  expect(next("0 0 13 * 5", "2026-01-10T00:00:00Z")).toBe("2026-01-13T00:00:00.000Z");
});

it("US2-AS4 skips months without the day", () => {
  expect(next("0 0 31 * *", "2026-04-01T00:00:00Z")).toBe("2026-05-31T00:00:00.000Z");
  expect(next("0 0 31 * *", "2026-01-31T00:00:00Z")).toBe("2026-03-31T00:00:00.000Z");
});

it("US3-AS1 throws a SyntaxError for malformed expressions", () => {
  const bad = [
    "* * * *",
    "* * * * * *",
    "60 * * * *",
    "* 24 * * *",
    "* * 0 * *",
    "* * 32 * *",
    "* * * 13 *",
    "* * * * 7",
    "*/0 * * * *",
    "5-1 * * * *",
    "a * * * *",
    "1,,2 * * * *",
    "5/15 * * * *",
    "",
  ];
  for (const e of bad) expect(() => nextRun(e, new Date("2026-01-01T00:00:00Z")), e).toThrow(SyntaxError);
});

it("US3-AS2 throws a RangeError for a schedule that never runs", () => {
  for (const e of ["0 0 30 2 *", "0 0 31 4,6,9,11 *", "0 0 30-31 2 *"]) {
    expect(() => nextRun(e, new Date("2026-01-01T00:00:00Z")), e).toThrow(RangeError);
  }
});

it("EC-1 allows extra spaces between and around fields", () => {
  expect(next("  0   9 * *  *  ", "2026-01-01T00:00:00Z")).toBe("2026-01-01T09:00:00.000Z");
});

it("EC-2 accepts lists that mix numbers, ranges and steps", () => {
  const from = "2026-01-01T10:00:00Z";
  const hits: string[] = [];
  let t = from;
  for (let i = 0; i < 8; i++) {
    t = next("1,10-12,*/20 10 * * *", t);
    hits.push(t.slice(14, 16));
  }
  expect(hits).toEqual(["01", "10", "11", "12", "20", "40", "00", "01"]);
});

it("EC-3 rejects 7 as a day of the week", () => {
  expect(() => nextRun("0 0 * * 7", new Date("2026-01-01T00:00:00Z"))).toThrow(SyntaxError);
});

it("FR-002 steps over a range start at the range's first value", () => {
  expect(next("10-30/10 * * * *", "2026-01-01T10:00:00Z")).toBe("2026-01-01T10:10:00.000Z");
  expect(next("10-30/10 * * * *", "2026-01-01T10:30:00Z")).toBe("2026-01-01T11:10:00.000Z");
  expect(next("0 0 */10 * *", "2026-01-01T00:00:00Z")).toBe("2026-01-11T00:00:00.000Z");
});

it("FR-003 returns a UTC time with no seconds", () => {
  const d = nextRun("0 0 * * *", new Date("2026-06-15T13:45:12.345Z"));
  expect(d.toISOString()).toBe("2026-06-16T00:00:00.000Z");
});

it("FR-005 applies only the restricted day field when the other is *", () => {
  expect(next("0 0 13 * *", "2026-01-01T00:00:00Z")).toBe("2026-01-13T00:00:00.000Z");
  expect(next("0 0 * * 5", "2026-01-03T00:00:00Z")).toBe("2026-01-09T00:00:00.000Z");
});

it("FR-006 does not modify the given Date", () => {
  const d = new Date("2026-01-01T10:07:30Z");
  nextRun("* * * * *", d);
  expect(d.toISOString()).toBe("2026-01-01T10:07:30.000Z");
});
