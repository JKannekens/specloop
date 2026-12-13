import { expect, it } from "vitest";
import { formatDuration, parseDuration } from "../src/index.js";

it("US1-AS1 reads 1h30m as 5400 seconds", () => {
  expect(parseDuration("1h30m")).toBe(5400);
  expect(parseDuration("1d2h3m4s")).toBe(93784);
});

it("US1-AS2 allows spaces between parts", () => {
  expect(parseDuration("2d 4h")).toBe(187200);
  expect(parseDuration("1h   30m")).toBe(5400);
  expect(parseDuration("1d 2h 3m 4s")).toBe(93784);
});

it("US1-AS3 reads 90s as 90", () => {
  expect(parseDuration("90s")).toBe(90);
  expect(parseDuration("2m")).toBe(120);
  expect(parseDuration("3d")).toBe(259200);
});

it("US1-AS4 throws a SyntaxError for text that is not a duration", () => {
  for (const s of ["", "abc", "5", "1x", "1.5h", "-1h", "h", "1H", "1 h", "   ", "1h foo"]) {
    expect(() => parseDuration(s), JSON.stringify(s)).toThrow(SyntaxError);
  }
});

it("US1-AS5 throws a SyntaxError for units out of order or repeated", () => {
  for (const s of ["30m1h", "1h1h", "1s1m", "4h2d", "1m 1m"]) {
    expect(() => parseDuration(s), s).toThrow(SyntaxError);
  }
});

it("US2-AS1 formats 5400 as 1h 30m", () => {
  expect(formatDuration(5400)).toBe("1h 30m");
});

it("US2-AS2 formats 0 as 0s", () => {
  expect(formatDuration(0)).toBe("0s");
});

it("US2-AS3 formats 90061 as 1d 1h 1m 1s", () => {
  expect(formatDuration(90061)).toBe("1d 1h 1m 1s");
  expect(formatDuration(86400)).toBe("1d");
  expect(formatDuration(3601)).toBe("1h 1s");
});

it("US2-AS4 throws a RangeError for negative or non-integer seconds", () => {
  for (const n of [-1, 1.5, Number.NaN]) expect(() => formatDuration(n)).toThrow(RangeError);
});

it("EC-1 allows an amount larger than the next unit up", () => {
  expect(parseDuration("90m")).toBe(5400);
  expect(parseDuration("36h")).toBe(129600);
});

it("EC-2 ignores leading and trailing spaces", () => {
  expect(parseDuration(" 1h ")).toBe(3600);
});

it("EC-3 reads 0s as 0", () => {
  expect(parseDuration("0s")).toBe(0);
});

it("FR-001 uses 86400, 3600, 60 and 1 seconds per unit", () => {
  expect(parseDuration("1d")).toBe(86400);
  expect(parseDuration("1h")).toBe(3600);
  expect(parseDuration("1m")).toBe(60);
  expect(parseDuration("1s")).toBe(1);
});

it("FR-004 uses the largest units and leaves out zero units", () => {
  expect(formatDuration(3600)).toBe("1h");
  expect(formatDuration(86401)).toBe("1d 1s");
  expect(formatDuration(59)).toBe("59s");
});

it("FR-004 round-trips with parseDuration", () => {
  for (const n of [1, 59, 60, 3599, 3600, 86399, 86400, 123456, 9999999]) {
    expect(parseDuration(formatDuration(n))).toBe(n);
  }
});
