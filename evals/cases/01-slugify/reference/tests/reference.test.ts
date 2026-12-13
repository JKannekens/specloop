import { expect, it } from "vitest";
import { slugify } from "../src/index.js";

it("US1-AS1 lowercases words and joins them with a dash", () => {
  expect(slugify("Hello World")).toBe("hello-world");
  expect(slugify("Hello World Again")).toBe("hello-world-again");
});

it("US1-AS2 collapses runs of spaces and symbols into one dash", () => {
  expect(slugify("a  --  b!")).toBe("a-b");
  expect(slugify("one___two...three")).toBe("one-two-three");
  expect(slugify("x !!! y")).toBe("x-y");
});

it("US1-AS3 returns an empty string for an empty string", () => {
  expect(slugify("")).toBe("");
});

it("FR-001 outputs only a-z, 0-9 and single dashes", () => {
  for (const input of ["Ünïcödé & Symbols #1", "UPPER case 42", "tabs\tand\nnewlines", "a/b\\c|d"]) {
    expect(slugify(input)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  }
});

it("FR-002 never starts or ends with a dash", () => {
  expect(slugify("--hello--")).toBe("hello");
  expect(slugify("!!!wow!!!")).toBe("wow");
  expect(slugify("  padded  ")).toBe("padded");
  expect(slugify("!!!")).toBe("");
});

it("EC-1 converts accented letters to their unaccented form", () => {
  expect(slugify("Café")).toBe("cafe");
  expect(slugify("Crème Brûlée")).toBe("creme-brulee");
});
