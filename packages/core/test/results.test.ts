import { describe, expect, it } from "vitest";
import { mapResults, summarizeFailure, type VitestReport } from "../src/index.js";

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
  const summary = mapResults(report, [{ id: "US1-AS1" }, { id: "US1-AS2" }, { id: "US2-AS1" }, { id: "US2-AS2" }]);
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
