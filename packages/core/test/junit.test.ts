import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromJUnitXml, mapResults, type JUnitCase } from "../src/index.js";

// Written by the runners themselves (jest-junit 17 with Jest 30, and vitest 3), with stack frames
// and this machine's paths taken out.
const fixture = (name: string) => readFileSync(join(__dirname, "fixtures/junit", name), "utf8");

/** Vitest's JUnit reporter writes a file that failed to load as a test case named after the file. */
const vitestLoadError = (c: JUnitCase) =>
  c.name === c.classname && c.problems[0] ? { file: c.name, message: c.problems[0].message } : undefined;

describe("fromJUnitXml", () => {
  it("reads a Jest report", () => {
    const r = fromJUnitXml(fixture("jest.xml"));
    expect(r.loadErrors).toEqual([]);
    expect(r.tests.map((t) => [t.file, t.name, t.status])).toEqual([
      ["tests/shop.test.js", "shop US1-AS1: adds", "passed"],
      ["tests/shop.test.js", 'shop US1-AS2: quotes <a> & "b"', "failed"],
      ["tests/shop.test.js", "shop US1-AS3: later", "skipped"],
    ]);
    // No message attribute, so the text.
    expect(r.tests[1]!.messages).toEqual([expect.stringMatching(/^Error: expect\(received\)[^]*Expected: "b"\nReceived: "a"/)]);
  });

  it("reads a vitest report, with the files that failed to load, and maps it to clauses", () => {
    const r = fromJUnitXml(fixture("vitest.xml"), { loadError: vitestLoadError });
    expect(r.loadErrors).toEqual([{ file: "tests/US1-AS4.test.ts", message: "Cannot find module '../src/not-there.js' imported from '/work/tests/US1-AS4.test.ts'" }]);
    // The message attribute, not the text under it.
    expect(r.tests.map((t) => [t.name, t.status, t.messages])).toEqual([
      ["tests/shop.test.ts shop > US1-AS1: adds", "passed", []],
      ['tests/shop.test.ts shop > US1-AS2: quotes <a> & "b"', "failed", ["expected 'a' to be 'b' // Object.is equality"]],
      ["tests/shop.test.ts shop > US1-AS3: later", "skipped", []],
    ]);
    const clauses = ["US1-AS1", "US1-AS2", "US1-AS3", "US1-AS4"].map((id) => ({ id }));
    expect(mapResults(r, clauses).results.map((c) => c.status)).toEqual(["passed", "failed", "untested", "error"]);
  });

  it("merges several reports, and takes a test's file from the nearest suite that has one", () => {
    const r = fromJUnitXml([
      '<testsuite file="a_test"><testsuite name="inner"><testcase name="one"/></testsuite><testsuite file="b_test"><testcase name="two"/></testsuite><testcase name="three"/></testsuite>',
      '<testsuites><testsuite><testcase classname="C" name="four" file="c_test"><error><![CDATA[ <boom> ]]></error></testcase></testsuite></testsuites>',
    ]);
    expect(r.tests.map((t) => [t.file, t.name, t.status])).toEqual([
      ["a_test", "one", "passed"],
      ["b_test", "two", "passed"],
      ["a_test", "three", "passed"],
      ["c_test", "C four", "failed"],
    ]);
    expect(r.tests[3]!.messages).toEqual(["<boom>"]);
  });

  it("takes the text when the message only says that the test failed", () => {
    const go = '<testsuite name="shop/US1_AS1"><testcase name="TestUS1_AS1"><failure message="Failed" type="">    a_test.go:8: got 1, want 2</failure></testcase></testsuite>';
    expect(fromJUnitXml(go).tests[0]!.messages).toEqual(["a_test.go:8: got 1, want 2"]);
    const suites: string[] = [];
    fromJUnitXml(go, { loadError: (c) => void suites.push(c.suite) });
    expect(suites).toEqual(["shop/US1_AS1"]);
  });

  it("reads messages with terminal colour codes in them, which XML doesn't allow", () => {
    const r = fromJUnitXml('<testsuite><testcase name="t"><failure message="&#27;[31mred&#x1b;[0m&#10;next"/></testcase><testcase name="u"><failure>\u001b[31mraw</failure></testcase></testsuite>');
    expect(r.tests.map((t) => t.messages[0])).toEqual(["[31mred[0m\nnext", "[31mraw"]);
  });

  it("refuses anything that isn't a whole JUnit report, and never expands entities", () => {
    expect(() => fromJUnitXml("<html></html>")).toThrow(/Not a JUnit XML report: it starts with <html>/);
    expect(() => fromJUnitXml('<testsuite><testcase name="a"/>')).toThrow();
    expect(() => fromJUnitXml("")).toThrow();
    expect(() => fromJUnitXml('<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><testsuite><testcase name="&b;"/></testsuite>')).toThrow();
  });
});
