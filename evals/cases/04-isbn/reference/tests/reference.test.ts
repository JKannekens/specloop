import { expect, it } from "vitest";
import { isValidIsbn, toIsbn13 } from "../src/index.js";

it("US1-AS1 accepts a valid ISBN-13", () => {
  expect(isValidIsbn("978-0-306-40615-7")).toBe(true);
  expect(isValidIsbn("9780306406157")).toBe(true);
  expect(isValidIsbn("978-1-4028-9462-6")).toBe(true);
});

it("US1-AS2 accepts a valid ISBN-10", () => {
  expect(isValidIsbn("0-306-40615-2")).toBe(true);
  expect(isValidIsbn("0306406152")).toBe(true);
});

it("US1-AS3 accepts X or x as the ISBN-10 check character", () => {
  expect(isValidIsbn("0-8044-2957-X")).toBe(true);
  expect(isValidIsbn("0-8044-2957-x")).toBe(true);
  expect(isValidIsbn("080442957X")).toBe(true);
});

it("US1-AS4 rejects an ISBN with one wrong digit", () => {
  expect(isValidIsbn("978-0-306-40615-8")).toBe(false);
  expect(isValidIsbn("978-0-306-40616-7")).toBe(false);
  expect(isValidIsbn("0-306-40615-3")).toBe(false);
  expect(isValidIsbn("1-306-40615-2")).toBe(false);
});

it("US1-AS5 rejects the wrong number of digits or other characters", () => {
  for (const s of ["12345", "978-0-306-40615-7a", "", "978-0-306-40615", "97803064061577", "0.306.40615.2", "0_306_40615_2"]) {
    expect(isValidIsbn(s), s).toBe(false);
  }
});

it("US2-AS1 converts an ISBN-10 to ISBN-13", () => {
  expect(toIsbn13("0-306-40615-2")).toBe("9780306406157");
  expect(toIsbn13("0-8044-2957-X")).toBe("9780804429573");
  expect(toIsbn13("0 8044 2957 x")).toBe("9780804429573");
});

it("US2-AS2 throws for anything that is not a valid ISBN-10", () => {
  expect(typeof toIsbn13).toBe("function");
  for (const s of ["0-306-40615-3", "978-0-306-40615-7", "", "abc"]) {
    expect(() => toIsbn13(s), s).toThrow();
  }
});

it("EC-1 rejects X anywhere but the end of an ISBN-10", () => {
  expect(isValidIsbn("0-8044-X957-2")).toBe(false);
  expect(isValidIsbn("X-306-40615-2")).toBe(false);
});

it("EC-2 rejects X in an ISBN-13", () => {
  expect(isValidIsbn("978-0-306-40615-X")).toBe(false);
});

it("FR-001 ignores hyphens and spaces wherever they appear", () => {
  expect(isValidIsbn("978 0 306 40615 7")).toBe(true);
  expect(isValidIsbn("97-8030-6406-157")).toBe(true);
  expect(isValidIsbn(" 0306406152 ")).toBe(true);
});
