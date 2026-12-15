import { describe, expect, it } from "vitest";
import { clauseIdsIn, fromVitestJson, mapResults, summarizeFailure, type VitestReport } from "../src/index.js";

// Shape captured from a real `vitest run --reporter=json` (v3), trimmed.
const report: VitestReport = {
  success: false,
  testResults: [
    {
      name: "/tmp/ws/tests/US1-AS1.test.ts",
      status: "failed",
      message: "",
      assertionResults: [
        { title: "US1-AS1: lowercases", fullName: "slugify US1-AS1: lowercases", status: "passed", failureMessages: [] },
        {
          title: "US1-AS1: trims",
          fullName: "slugify US1-AS1: trims",
          status: "failed",
          failureMessages: ["AssertionError: expected ' a' to be 'a'\n    at /tmp/ws/tests/US1-AS1.test.ts:5:3"],
        },
      ],
    },
    {
      name: "/tmp/ws/tests/US1-AS2.test.ts",
      status: "passed",
      assertionResults: [{ title: "US1-AS2: dashes", fullName: "US1-AS2: dashes", status: "passed" }],
    },
    {
      name: "/tmp/ws/tests/US2-AS1.test.ts",
      status: "failed",
      message: "Cannot find module '../src/index.js' imported from '/tmp/ws/tests/US2-AS1.test.ts'",
      assertionResults: [],
    },
  ],
};

describe("mapResults", () => {
  const summary = mapResults(fromVitestJson(report), [{ id: "US1-AS1" }, { id: "US1-AS2" }, { id: "US2-AS1" }, { id: "US2-AS2" }]);
  const get = (id: string) => summary.results.find((r) => r.id === id)!;

  it("fails a clause when any of its tests fail", () => {
    expect(get("US1-AS1").status).toBe("failed");
    expect(get("US1-AS1").failures).toEqual(["AssertionError: expected ' a' to be 'a'"]);
  });

  it("passes a clause when all its tests pass", () => {
    expect(get("US1-AS2").status).toBe("passed");
  });

  it("marks clauses in a file that failed to load as error, without host paths", () => {
    expect(get("US2-AS1").status).toBe("error");
    expect(get("US2-AS1").failures[0]).toBe("Cannot find module '../src/index.js' imported from 'tests/US2-AS1.test.ts'");
  });

  it("marks clauses with no tests as untested and totals correctly", () => {
    expect(get("US2-AS2").status).toBe("untested");
    expect(summary).toMatchObject({ passed: 1, total: 4, allPassed: false });
  });

  it("summarizeFailure drops stack frames", () => {
    expect(summarizeFailure("Error: x\n    at foo (/a/b.ts:1:1)\n    at bar")).toBe("Error: x");
  });
});

describe("fromVitestJson", () => {
  it("separates files that failed to load from tests, and keeps the runner's own statuses", () => {
    const r = fromVitestJson({
      success: false,
      testResults: [
        ...report.testResults.slice(2),
        { name: "/w/empty.test.ts", status: "passed", assertionResults: [] },
        { name: "/w/a.test.ts", status: "passed", assertionResults: [{ title: "t", fullName: "d t", status: "todo" }] },
      ],
    });
    expect(r.loadErrors).toEqual([{ file: "/tmp/ws/tests/US2-AS1.test.ts", message: expect.stringMatching(/^Cannot find module/) }]);
    expect(r.tests).toEqual([{ file: "/w/a.test.ts", name: "d t", status: "todo", messages: [] }]);
  });
});

describe("clauseIdsIn", () => {
  it.each([
    ["US1-AS2: redirects", ["US1-AS2"]],
    ["test_US1_AS2_redirects", ["US1-AS2"]],
    ["test_us1_as2_redirects", ["US1-AS2"]],
    ["TestUS1AS2Redirects", ["US1-AS2"]],
    ["US1_AS2Test.php", ["US1-AS2"]],
    ["test_f003_export_csv_US12_AS10.py", ["US12-AS10"]],
    ["US1-AS2 and US1_AS2, then FR-003", ["US1-AS2", "FR-003"]],
    ["test_fr_003_rejects NFR-001 SC_002 ec-1", ["FR-003", "NFR-001", "SC-002", "EC-1"]],
  ])("finds the clauses in %j", (name, ids) => expect(clauseIdsIn(name)).toEqual(ids));

  it.each(["US1-AS2nd", "bonus1-as2", "starts an EC2 server", "SC1", "US1-AS", "US-AS1", "abcFR", "xfr-003"])("finds none in %j", (name) =>
    expect(clauseIdsIn(name)).toEqual([]),
  );

  it("doesn't take US1-AS12 for US1-AS1", () => {
    expect(clauseIdsIn("US1-AS12")).toEqual(["US1-AS12"]);
  });
});
