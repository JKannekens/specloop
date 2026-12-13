import { expect, it } from "vitest";
import { CsvError, parseCsv } from "../src/index.js";

function csvError(fn: () => unknown): CsvError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CsvError);
    expect(e).toBeInstanceOf(Error);
    return e as CsvError;
  }
  throw new Error("expected a CsvError");
}

it("US1-AS1 reads rows and fields", () => {
  expect(parseCsv("a,b,c\n1,2,3")).toEqual([["a", "b", "c"], ["1", "2", "3"]]);
  expect(parseCsv("x")).toEqual([["x"]]);
});

it("US1-AS2 adds no empty row for a trailing line break", () => {
  expect(parseCsv("a,b\n")).toEqual([["a", "b"]]);
  expect(parseCsv("a,b\nc,d\n")).toEqual([["a", "b"], ["c", "d"]]);
});

it("US1-AS3 reads Windows line endings", () => {
  expect(parseCsv("a,b\r\nc,d\r\n")).toEqual([["a", "b"], ["c", "d"]]);
  expect(parseCsv("\"q\"\r\nx")).toEqual([["q"], ["x"]]);
});

it("US1-AS4 turns empty fields into empty strings", () => {
  expect(parseCsv("a,,c")).toEqual([["a", "", "c"]]);
  expect(parseCsv(",")).toEqual([["", ""]]);
  expect(parseCsv("a,")).toEqual([["a", ""]]);
});

it("US2-AS1 keeps commas inside quoted fields", () => {
  expect(parseCsv('"hello, world",x')).toEqual([["hello, world", "x"]]);
  expect(parseCsv('x,"a,b,c"')).toEqual([["x", "a,b,c"]]);
});

it("US2-AS2 turns two quotes inside a quoted field into one", () => {
  expect(parseCsv('"say ""hi"""')).toEqual([['say "hi"']]);
  expect(parseCsv('""""')).toEqual([['"']]);
});

it("US2-AS3 keeps line breaks inside quoted fields", () => {
  expect(parseCsv('"line1\nline2",z')).toEqual([["line1\nline2", "z"]]);
  expect(parseCsv('"a\r\nb"\nc')).toEqual([["a\r\nb"], ["c"]]);
});

it("US2-AS4 throws a CsvError with the line of a quoted field that is never closed", () => {
  expect(csvError(() => parseCsv('a\n"abc')).line).toBe(2);
  expect(csvError(() => parseCsv('"abc')).line).toBe(1);
  expect(csvError(() => parseCsv('a\nb\n"x\ny')).line).toBe(3);
});

it("US2-AS5 throws a CsvError for text after a closing quote", () => {
  expect(csvError(() => parseCsv('"a"b')).line).toBe(1);
  expect(csvError(() => parseCsv('x\n"a" ,b')).line).toBe(2);
});

it("US3-AS1 uses another delimiter", () => {
  expect(parseCsv("a;b\nc;d", ";")).toEqual([["a", "b"], ["c", "d"]]);
  expect(parseCsv("a,b;c", ";")).toEqual([["a,b", "c"]]);
  expect(parseCsv('"x;y";z', ";")).toEqual([["x;y", "z"]]);
  expect(parseCsv("a\tb", "\t")).toEqual([["a", "b"]]);
});

it("US3-AS2 throws a RangeError for an invalid delimiter", () => {
  for (const d of ["", ";;", '"', "\r", "\n"]) expect(() => parseCsv("a", d), JSON.stringify(d)).toThrow(RangeError);
});

it("EC-1 returns no rows for an empty string", () => {
  expect(parseCsv("")).toEqual([]);
});

it("EC-2 reads an empty line in the middle as a row with one empty field", () => {
  expect(parseCsv("a\n\nb")).toEqual([["a"], [""], ["b"]]);
});

it("EC-3 ignores only the last line break", () => {
  expect(parseCsv("a\n\n")).toEqual([["a"], [""]]);
});

it("EC-4 reads a quoted empty field as an empty string", () => {
  expect(parseCsv('""')).toEqual([[""]]);
  expect(parseCsv('"",x')).toEqual([["", "x"]]);
});

it("FR-001 keeps spaces around fields", () => {
  expect(parseCsv(" a , b ")).toEqual([[" a ", " b "]]);
});

it("FR-002 keeps quotes inside unquoted fields", () => {
  expect(parseCsv('a"b,c')).toEqual([['a"b', "c"]]);
});

it("FR-003 allows rows with different numbers of fields", () => {
  expect(parseCsv("a\nb,c,d\ne,f")).toEqual([["a"], ["b", "c", "d"], ["e", "f"]]);
});

it("FR-006 counts line breaks inside quoted fields", () => {
  expect(csvError(() => parseCsv('"a\nb"\n"c"x')).line).toBe(3);
});
