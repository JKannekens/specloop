import { expect, it } from "vitest";
import { fromRoman, toRoman } from "../src/index.js";

it("US1-AS1 writes 1994 as MCMXCIV", () => {
  expect(toRoman(1994)).toBe("MCMXCIV");
});

it("US1-AS2 uses subtractive notation", () => {
  expect(toRoman(4)).toBe("IV");
  expect(toRoman(9)).toBe("IX");
  expect(toRoman(40)).toBe("XL");
  expect(toRoman(900)).toBe("CM");
  expect(toRoman(3999)).toBe("MMMCMXCIX");
  expect(toRoman(444)).toBe("CDXLIV");
});

it("US1-AS3 throws a RangeError outside 1 to 3999 and for non-integers", () => {
  for (const n of [0, -5, 4000, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => toRoman(n)).toThrow(RangeError);
  }
});

it("US2-AS1 reads MMXXVI as 2026", () => {
  expect(fromRoman("MMXXVI")).toBe(2026);
  expect(fromRoman("MCMXCIV")).toBe(1994);
});

it("US2-AS2 ignores letter case", () => {
  expect(fromRoman("xiv")).toBe(14);
  expect(fromRoman("mCmXcIv")).toBe(1994);
});

it("US2-AS3 throws a SyntaxError for text not in standard form", () => {
  for (const s of ["IIII", "VV", "IC", "MMMM", "ABC", "XM", "IL", "VX", "XXXX", "CCCC", "DD", "LL", "IXI", "IIV"]) {
    expect(() => fromRoman(s), s).toThrow(SyntaxError);
  }
});

it("EC-1 throws a SyntaxError for an empty string", () => {
  expect(() => fromRoman("")).toThrow(SyntaxError);
});

it("EC-2 throws a SyntaxError when there are spaces", () => {
  expect(() => fromRoman(" XII ")).toThrow(SyntaxError);
  expect(() => fromRoman("X II")).toThrow(SyntaxError);
});

it("FR-001 accepts every integer from 1 to 3999", () => {
  for (let n = 1; n <= 3999; n++) expect(typeof toRoman(n)).toBe("string");
});

it("FR-002 round-trips every number from 1 to 3999", () => {
  for (let n = 1; n <= 3999; n++) {
    const r = toRoman(n);
    expect(fromRoman(r)).toBe(n);
    expect(fromRoman(r.toLowerCase())).toBe(n);
  }
});

it("FR-003 returns uppercase letters", () => {
  expect(toRoman(2026)).toMatch(/^[IVXLCDM]+$/);
});
