import { expect, it } from "vitest";
import { wrap } from "../src/index.js";

const lorem =
  "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua";

it("US1-AS1 wraps at the width", () => {
  expect(wrap("The quick brown fox", 9)).toBe("The quick\nbrown fox");
  expect(wrap("The quick brown fox", 10)).toBe("The quick\nbrown fox");
  expect(wrap("The quick brown fox", 8)).toBe("The\nquick\nbrown\nfox");
  expect(wrap("The quick brown fox", 19)).toBe("The quick brown fox");
});

it("US1-AS2 splits a word longer than the width", () => {
  expect(wrap("abcdefghij", 4)).toBe("abcd\nefgh\nij");
  expect(wrap("abcdefgh", 4)).toBe("abcd\nefgh");
  expect(wrap("abc", 1)).toBe("a\nb\nc");
});

it("US1-AS3 keeps existing line breaks and empty lines", () => {
  expect(wrap("a b\n\nc d", 80)).toBe("a b\n\nc d");
  expect(wrap("one two\nthree", 3)).toBe("one\ntwo\nthr\nee");
  expect(wrap("x\n", 5)).toBe("x\n");
});

it("US1-AS4 throws a RangeError for a width below 1 or not a whole number", () => {
  for (const w of [0, -3, 2.5, Number.NaN]) expect(() => wrap("text", w)).toThrow(RangeError);
});

it("EC-1 returns an empty string for an empty string", () => {
  expect(wrap("", 10)).toBe("");
});

it("EC-2 starts a long word on a new line before splitting it", () => {
  expect(wrap("hi abcdefgh", 4)).toBe("hi\nabcd\nefgh");
});

it("EC-3 lets the last piece of a split word share its line", () => {
  expect(wrap("abcdefghij k", 4)).toBe("abcd\nefgh\nij k");
});

it("EC-4 turns a line of only spaces into an empty line", () => {
  expect(wrap("a\n   \nb", 5)).toBe("a\n\nb");
});

it("FR-001 never makes a line longer than the width", () => {
  for (const w of [1, 3, 7, 12, 20, 33]) {
    for (const line of wrap(lorem, w).split("\n")) expect(line.length).toBeLessThanOrEqual(w);
  }
});

it("FR-002 never starts or ends a line with a space", () => {
  for (const w of [5, 10, 15]) {
    for (const line of wrap("  " + lorem.replace(/ /g, "   ") + "  ", w).split("\n")) {
      expect(line).toBe(line.trim());
    }
  }
});

it("FR-003 packs words greedily", () => {
  expect(wrap("aa bb cc dd ee", 5)).toBe("aa bb\ncc dd\nee");
  expect(wrap("a bb ccc dddd", 6)).toBe("a bb\nccc\ndddd");
});

it("FR-004 collapses runs of spaces between words", () => {
  expect(wrap("a    b     c", 80)).toBe("a b c");
});

it("FR-005 keeps every input line break", () => {
  const text = "first line here\nsecond\n\nfourth line";
  expect(wrap(text, 6).split("\n").filter((l) => l === "").length).toBe(1);
  expect(wrap(text, 80)).toBe(text);
});
