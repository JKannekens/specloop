import type { Clause } from "./types.js";

/** The subset of vitest's `--reporter=json` output that verification needs. */
export interface VitestReport {
  success: boolean;
  testResults: {
    name: string;
    status: string;
    message?: string;
    assertionResults: {
      title: string;
      fullName: string;
      status: "passed" | "failed" | "skipped" | "pending" | "todo" | string;
      failureMessages?: string[];
    }[];
  }[];
}

export type ClauseStatus = "passed" | "failed" | "error" | "untested";

export interface ClauseResult {
  id: string;
  status: ClauseStatus;
  tests: { name: string; status: string }[];
  /** First lines of each failure, safe to show the builder (no test source). */
  failures: string[];
}

export interface VerificationSummary {
  results: ClauseResult[];
  passed: number;
  total: number;
  /** True when every target clause passed. */
  allPassed: boolean;
}

const ID_RE = /\b(US\d+-AS\d+|FR-\d+|NFR-\d+|SC-\d+|EC-\d+)\b/g;

function idsIn(s: string): string[] {
  return [...new Set([...s.matchAll(ID_RE)].map((m) => m[1]!))];
}

/** Shorten a failure message to its first few lines and strip stack frames and host paths. */
export function summarizeFailure(msg: string, maxLines = 6): string {
  return msg
    .split("\n")
    .filter((l) => !/^\s+at\s/.test(l))
    .map((l) => l.replace(/\/[^\s'"]*\/(src|tests)\//g, "$1/"))
    .slice(0, maxLines)
    .join("\n")
    .trim();
}

/**
 * Map a vitest JSON report back to spec clauses.
 * A test belongs to a clause when its name contains the clause ID ("US1-AS2: ...").
 * A test file that fails to load (syntax error, missing module) marks every clause
 * named in its file name as "error", e.g. tests/US1-AS2.test.ts.
 */
export function mapResults(report: VitestReport, clauses: Pick<Clause, "id">[]): VerificationSummary {
  const byId = new Map<string, ClauseResult>(
    clauses.map((c) => [c.id, { id: c.id, status: "untested", tests: [], failures: [] }]),
  );

  for (const file of report.testResults) {
    const fileName = file.name.split("/").pop() ?? file.name;
    if (file.assertionResults.length === 0 && file.status === "failed") {
      for (const id of idsIn(fileName)) {
        const r = byId.get(id);
        if (!r) continue;
        r.status = "error";
        r.failures.push(summarizeFailure(file.message || "Test file failed to load"));
      }
      continue;
    }
    for (const a of file.assertionResults) {
      for (const id of idsIn(a.fullName)) {
        const r = byId.get(id);
        if (!r) continue;
        r.tests.push({ name: a.fullName, status: a.status });
        if (a.status === "failed") {
          r.failures.push(...(a.failureMessages ?? []).map((m) => summarizeFailure(m)));
        }
      }
    }
  }

  for (const r of byId.values()) {
    if (r.status === "error") continue;
    const ran = r.tests.filter((t) => t.status === "passed" || t.status === "failed");
    if (ran.length === 0) r.status = "untested";
    else r.status = ran.every((t) => t.status === "passed") ? "passed" : "failed";
  }

  const results = [...byId.values()];
  const passed = results.filter((r) => r.status === "passed").length;
  return { results, passed, total: results.length, allPassed: passed === results.length && results.length > 0 };
}
