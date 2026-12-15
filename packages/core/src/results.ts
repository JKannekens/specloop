import type { Clause } from "./types.js";

/** What a test runner reported, in one shape for every runner. */
export interface TestReport {
  /** Files that failed to load: a syntax error, a failed import, a compile error. */
  loadErrors: LoadError[];
  tests: ReportedTest[];
}

export interface LoadError {
  file: string;
  message: string;
  /**
   * Everything the runner said about it, when that's more than the message. For the test agent only:
   * it can quote the test's source.
   */
  output?: string;
}

export interface ReportedTest {
  /** The test's file as the runner names it: an absolute path, a relative one, or "" when it doesn't say. */
  file: string;
  /** The test's full name, with its describe blocks or class. */
  name: string;
  /** "passed", "failed", or the runner's own word for a test that didn't run ("skipped", "todo"). */
  status: string;
  /** Why it failed: one message per failure. */
  messages: string[];
}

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

/** Vitest's JSON report. A failed file with no tests in it is one that failed to load. */
export function fromVitestJson(report: VitestReport): TestReport {
  const out: TestReport = { loadErrors: [], tests: [] };
  for (const f of report.testResults) {
    if (f.assertionResults.length === 0 && f.status === "failed") out.loadErrors.push({ file: f.name, message: f.message ?? "" });
    for (const a of f.assertionResults) out.tests.push({ file: f.name, name: a.fullName, status: a.status, messages: a.failureMessages ?? [] });
  }
  return out;
}

export type ClauseStatus = "passed" | "failed" | "error" | "untested";

export interface ClauseResult {
  id: string;
  status: ClauseStatus;
  tests: { name: string; status: string }[];
  /** First lines of each failure. */
  failures: string[];
  /** With status "error": everything the runner said about it. It can quote the test, so it never goes to the builder. */
  output?: string;
}

export interface VerificationSummary {
  results: ClauseResult[];
  passed: number;
  total: number;
  /** True when every target clause passed. */
  allPassed: boolean;
}

/**
 * A clause ID however a language spells it. A test name is an identifier in many languages, so
 * US1-AS2 may be written US1_AS2, us1_as2 or US1AS2, and FR-003 may be FR_003 or fr_003.
 * - FR, NFR, SC and EC need their separator: "EC2" in a test name is more likely a server than a clause.
 * - The ID starts a word, or a capitalized part of one: `test_US1_AS2`, `testUS1_AS2`.
 * - Only a digit or a lowercase letter right after the number means it's something else, so the
 *   class name `US1_AS2Test` counts and `US1-AS2nd` doesn't.
 */
const ID_RE = /(?:(?<![A-Za-z0-9])|(?<=[a-z])(?=[A-Z]))(?:[Uu][Ss](\d+)[-_]?[Aa][Ss](\d+)|([Nn]?[Ff][Rr]|[Ss][Cc]|[Ee][Cc])[-_](\d+))(?![0-9a-z])/g;

/** The clause IDs in a test or file name, written as in the spec (US1-AS2, FR-003), without repeats. */
export function clauseIdsIn(s: string): string[] {
  const ids = [...s.matchAll(ID_RE)].map((m) => (m[1] !== undefined ? `US${m[1]}-AS${m[2]}` : `${m[3]!.toUpperCase()}-${m[4]}`));
  return [...new Set(ids)];
}

/** What a runner's output says about a clause: each line that names it, with the lines after it (`after` at most). */
export function linesAboutClause(output: string, id: string, after = 8): string {
  const out: string[] = [];
  let left = 0;
  for (const line of output.split("\n")) {
    const ids = clauseIdsIn(line);
    if (ids.includes(id)) left = after + 1;
    else if (ids.length) left = 0;
    if (left > 0 && line.trim()) {
      out.push(line);
      left--;
    }
  }
  return out.join("\n");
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
 * Map a test report back to spec clauses.
 * A test belongs to a clause when its name contains the clause ID ("US1-AS2: ...").
 * A test file that fails to load (syntax error, missing module) marks every clause
 * named in its file name as "error", e.g. tests/US1-AS2.test.ts.
 */
export function mapResults(report: TestReport, clauses: Pick<Clause, "id">[]): VerificationSummary {
  const byId = new Map<string, ClauseResult>(
    clauses.map((c) => [c.id, { id: c.id, status: "untested", tests: [], failures: [] }]),
  );

  for (const f of report.loadErrors) {
    const inName = clauseIdsIn(f.file.split("/").pop() ?? f.file);
    // Where a package can't hold two broken files, each clause has its own folder: US1_AS2/acceptance_test.go.
    for (const id of inName.length ? inName : clauseIdsIn(f.file)) {
      const r = byId.get(id);
      if (!r) continue;
      r.status = "error";
      r.failures.push(summarizeFailure(f.message || "Test file failed to load"));
      if (f.output !== undefined) r.output = [r.output, f.output].filter(Boolean).join("\n");
    }
  }
  for (const t of report.tests) {
    for (const id of clauseIdsIn(t.name)) {
      const r = byId.get(id);
      if (!r) continue;
      r.tests.push({ name: t.name, status: t.status });
      if (t.status === "failed") r.failures.push(...t.messages.map((m) => summarizeFailure(m)));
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
