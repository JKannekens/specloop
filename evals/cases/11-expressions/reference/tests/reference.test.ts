import { expect, it } from "vitest";
import { evaluate, ExpressionError } from "../src/index.js";

function errorAt(formula: string, vars?: Record<string, number>): ExpressionError {
  try {
    evaluate(formula, vars);
  } catch (e) {
    expect(e).toBeInstanceOf(ExpressionError);
    expect(e).toBeInstanceOf(Error);
    return e as ExpressionError;
  }
  throw new Error(`expected an ExpressionError for ${formula}`);
}

it("US1-AS1 multiplies before adding", () => {
  expect(evaluate("2 + 3 * 4")).toBe(14);
  expect(evaluate("2 * 3 + 4")).toBe(10);
  expect(evaluate("1 + 6 / 2")).toBe(4);
});

it("US1-AS2 evaluates parentheses first", () => {
  expect(evaluate("(2 + 3) * 4")).toBe(20);
  expect(evaluate("((1))")).toBe(1);
  expect(evaluate("2 * (3 + (4 - 1))")).toBe(12);
});

it("US1-AS3 groups subtraction and division from the left", () => {
  expect(evaluate("7 - 2 - 1")).toBe(4);
  expect(evaluate("8 / 4 / 2")).toBe(1);
  expect(evaluate("10 - 4 + 3")).toBe(9);
});

it("US1-AS4 groups powers from the right", () => {
  expect(evaluate("2 ^ 3 ^ 2")).toBe(512);
  expect(evaluate("2 ^ 3")).toBe(8);
});

it("US1-AS5 binds a power tighter than a leading minus", () => {
  expect(evaluate("-2 ^ 2")).toBe(-4);
  expect(evaluate("(-2) ^ 2")).toBe(4);
  expect(evaluate("3 - -2")).toBe(5);
});

it("US1-AS6 returns fractions", () => {
  expect(evaluate("10 / 4")).toBe(2.5);
  expect(evaluate("1.5 * 2")).toBe(3);
});

it("US2-AS1 uses supplied names", () => {
  expect(evaluate("rate * hours", { rate: 25, hours: 8 })).toBe(200);
  expect(evaluate("_x1 + y_2", { _x1: 1, y_2: 2 })).toBe(3);
});

it("US2-AS2 reports an unknown name at its position", () => {
  const e = errorAt("x + 1");
  expect(e.position).toBe(0);
  expect(e.message).toContain("x");
  expect(errorAt("1 + total", { tot: 1 }).position).toBe(4);
});

it("US3-AS1 reports division by zero at the slash", () => {
  expect(errorAt("1 / 0").position).toBe(2);
  expect(errorAt("4 / (2 - 2)").position).toBe(2);
});

it("US3-AS2 reports an unexpected operator at its position", () => {
  expect(errorAt("2 + * 3").position).toBe(4);
  expect(errorAt("* 3").position).toBe(0);
});

it("US3-AS3 reports a formula that ends too early at its length", () => {
  expect(errorAt("(1 + 2").position).toBe(6);
  expect(errorAt("1 +").position).toBe(3);
  expect(errorAt("2 ^").position).toBe(3);
});

it("US3-AS4 reports an empty formula at position 0", () => {
  expect(errorAt("").position).toBe(0);
});

it("US3-AS5 reports a character that is not allowed at its position", () => {
  expect(errorAt("2 $ 3").position).toBe(2);
  expect(errorAt("1 + 2 % 3").position).toBe(6);
});

it("EC-1 has no implicit multiplication", () => {
  expect(errorAt("2(3)").position).toBe(1);
  expect(errorAt("2 x", { x: 1 }).position).toBe(2);
});

it("EC-2 allows repeated leading minus", () => {
  expect(evaluate("--3")).toBe(3);
  expect(evaluate("---3")).toBe(-3);
});

it("EC-3 allows a minus at the start of an exponent", () => {
  expect(evaluate("2 ^ -1")).toBe(0.5);
});

it("EC-4 rejects an extra closing parenthesis", () => {
  expect(errorAt("1 + 2)").position).toBe(5);
});

it("EC-5 treats only supplied names as defined", () => {
  expect(errorAt("toString + 1").position).toBe(0);
  expect(errorAt("1 + constructor").position).toBe(4);
});

it("FR-001 accepts only digits with an optional fractional part", () => {
  expect(evaluate("3.25 * 4")).toBe(13);
  expect(errorAt(".5").position).toBe(0);
  errorAt("5.");
  errorAt("1e3");
});

it("FR-003 ignores whitespace", () => {
  expect(evaluate(" \t1+\n2 ")).toBe(3);
});

it("FR-004 has no leading plus", () => {
  expect(errorAt("+1").position).toBe(0);
});
