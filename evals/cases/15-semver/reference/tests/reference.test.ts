import { expect, it } from "vitest";
import { compare, maxSatisfying, satisfies } from "../src/index.js";

it("US1-AS1 compares parts as numbers", () => {
  expect(compare("1.2.3", "1.10.0")).toBe(-1);
  expect(compare("1.10.0", "1.2.3")).toBe(1);
  expect(compare("10.0.0", "9.99.99")).toBe(1);
  expect(compare("1.2.3", "1.2.3")).toBe(0);
});

it("US1-AS2 puts a prerelease before its release", () => {
  expect(compare("1.0.0-alpha", "1.0.0")).toBe(-1);
  expect(compare("1.0.0", "1.0.0-alpha")).toBe(1);
  expect(compare("1.0.0-rc.1", "0.9.9")).toBe(1);
});

it("US1-AS3 orders prereleases", () => {
  const ordered = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
  for (let i = 0; i + 1 < ordered.length; i++) {
    expect(compare(ordered[i]!, ordered[i + 1]!), `${ordered[i]} < ${ordered[i + 1]}`).toBe(-1);
    expect(compare(ordered[i + 1]!, ordered[i]!)).toBe(1);
  }
});

it("US1-AS4 ignores build metadata", () => {
  expect(compare("1.0.0+build.1", "1.0.0+build.2")).toBe(0);
  expect(compare("1.0.0-a+x", "1.0.0-a")).toBe(0);
});

it("US1-AS5 throws a TypeError for invalid versions", () => {
  expect(typeof compare).toBe("function");
  for (const v of ["1.2", "01.2.3", "v1.2.3", "1.2.3-", "1.2.3-01", "1.2.3+", "1.2.3-a..b", "1.2.3.4", "", "1.2.-3"]) {
    expect(() => compare(v, "1.0.0"), v).toThrow(TypeError);
    expect(() => compare("1.0.0", v), v).toThrow(TypeError);
  }
});

it("US2-AS1 matches caret ranges", () => {
  expect(satisfies("1.2.3", "^1.2.3")).toBe(true);
  expect(satisfies("1.9.0", "^1.2.3")).toBe(true);
  expect(satisfies("1.2.2", "^1.2.3")).toBe(false);
  expect(satisfies("2.0.0", "^1.2.3")).toBe(false);
});

it("US2-AS2 locks the left-most non-zero part for caret ranges below 1.0.0", () => {
  expect(satisfies("0.2.9", "^0.2.3")).toBe(true);
  expect(satisfies("0.3.0", "^0.2.3")).toBe(false);
  expect(satisfies("0.0.3", "^0.0.3")).toBe(true);
  expect(satisfies("0.0.4", "^0.0.3")).toBe(false);
});

it("US2-AS3 matches tilde ranges", () => {
  expect(satisfies("1.2.9", "~1.2.3")).toBe(true);
  expect(satisfies("1.2.3", "~1.2.3")).toBe(true);
  expect(satisfies("1.3.0", "~1.2.3")).toBe(false);
  expect(satisfies("1.2.2", "~1.2.3")).toBe(false);
});

it("US2-AS4 requires all comparators in a part", () => {
  expect(satisfies("1.5.0", ">=1.2.0 <2.0.0")).toBe(true);
  expect(satisfies("2.0.0", ">=1.2.0 <2.0.0")).toBe(false);
  expect(satisfies("1.1.9", ">=1.2.0 <2.0.0")).toBe(false);
  expect(satisfies("1.2.0", ">1.2.0 <=1.3.0")).toBe(false);
  expect(satisfies("1.3.0", ">1.2.0 <=1.3.0")).toBe(true);
});

it("US2-AS5 matches either side of ||", () => {
  expect(satisfies("0.9.0", "<1.0.0 || >=3.0.0")).toBe(true);
  expect(satisfies("3.1.0", "<1.0.0 || >=3.0.0")).toBe(true);
  expect(satisfies("2.0.0", "<1.0.0 || >=3.0.0")).toBe(false);
});

it("US2-AS6 matches prereleases only against a prerelease on the same version", () => {
  expect(satisfies("1.3.0-beta", ">=1.2.0")).toBe(false);
  expect(satisfies("1.3.0-beta", ">=1.3.0-alpha")).toBe(true);
  expect(satisfies("1.3.0-alpha", ">=1.3.0-beta")).toBe(false);
  expect(satisfies("1.4.0-beta", ">=1.3.0-alpha")).toBe(false);
  expect(satisfies("1.3.0-beta", "<1.0.0 || >=1.3.0-alpha <2.0.0")).toBe(true);
  expect(satisfies("1.3.0-beta", ">=1.3.0-alpha || <1.0.0")).toBe(true);
  expect(satisfies("1.3.0-beta", "<1.0.0-a || >=1.2.0")).toBe(false);
});

it("US2-AS7 throws a TypeError for invalid ranges", () => {
  expect(typeof satisfies).toBe("function");
  for (const r of ["", ">=", "^1.2", "1.x", ">=1.0.0 ||", "|| 1.0.0", "*", "1.2.3 - 2.0.0", "=>1.0.0", "~>1.2.3"]) {
    expect(() => satisfies("1.0.0", r), JSON.stringify(r)).toThrow(TypeError);
  }
});

it("US3-AS1 picks the newest matching version", () => {
  expect(maxSatisfying(["1.2.3", "1.4.0", "2.0.0"], "^1.0.0")).toBe("1.4.0");
  expect(maxSatisfying(["1.10.0", "1.9.0", "1.2.0"], "~1.9.0 || ~1.10.0")).toBe("1.10.0");
});

it("US3-AS2 returns null when nothing matches", () => {
  expect(maxSatisfying(["1.0.0", "1.1.0"], ">=2.0.0")).toBeNull();
  expect(maxSatisfying([], "^1.0.0")).toBeNull();
});

it("US3-AS3 throws a TypeError for an invalid version in the list", () => {
  expect(typeof maxSatisfying).toBe("function");
  expect(() => maxSatisfying(["1.0.0", "nope"], "^1.0.0")).toThrow(TypeError);
});

it("EC-1 treats = and a bare version as exact", () => {
  expect(satisfies("1.2.3", "=1.2.3")).toBe(true);
  expect(satisfies("1.2.3", "1.2.3")).toBe(true);
  expect(satisfies("1.2.4", "1.2.3")).toBe(false);
  expect(satisfies("1.2.3+meta", "1.2.3")).toBe(true);
});

it("EC-2 ignores extra spaces", () => {
  expect(satisfies("1.5.0", "  >=1.2.0    <2.0.0  ")).toBe(true);
  expect(satisfies("3.0.0", "<1.0.0||>=3.0.0")).toBe(true);
});

it("EC-3 handles caret ranges on prereleases", () => {
  expect(satisfies("1.2.3-beta.4", "^1.2.3-beta.2")).toBe(true);
  expect(satisfies("1.2.3-beta.1", "^1.2.3-beta.2")).toBe(false);
  expect(satisfies("1.5.0", "^1.2.3-beta.2")).toBe(true);
  expect(satisfies("1.2.4-beta", "^1.2.3-beta.2")).toBe(false);
});

it("FR-003 compares numeric identifiers as lower than alphanumeric ones", () => {
  expect(compare("1.0.0-1", "1.0.0-a")).toBe(-1);
  expect(compare("1.0.0-a.b.c", "1.0.0-a.b")).toBe(1);
  expect(compare("1.0.0-B", "1.0.0-a")).toBe(-1);
});

it("FR-008 returns exactly -1, 0 or 1", () => {
  expect(compare("1.0.0", "5.0.0")).toBe(-1);
  expect(compare("5.0.0", "1.0.0")).toBe(1);
});
