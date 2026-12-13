import type { Executor } from "@specloop/sandbox";
import { applyMutant, type EvalCase } from "./cases.js";
import { runTests, type TestRun } from "./tests.js";

/** Per-run scores. Binary metrics are 0 or 1; the rest are fractions. */
export interface Scores {
  /** Headline: the builder's final src/ passes every hidden reference test. */
  ref_pass: number;
  /** specloop itself reported PASSED. */
  specloop_pass: number;
  /** specloop reported PASSED but the reference tests fail. */
  false_pass: number;
  /** specloop did not pass, yet the code passes every reference test. */
  false_fail: number;
  /** Every reference test for an acceptance clause passes (the clauses specloop's own tests target). */
  ref_acc: number;
  /** Share of reference tests that pass. */
  ref_frac: number;
  /** Share of the test agent's tests that pass on the reference solution (a wrong test is invalid). */
  test_valid: number;
  /** Share of mutants that at least one valid test-agent test catches. */
  mutation: number;
}

export interface GradeDetails {
  referenceFailed: string[];
  referenceTotal: number;
  referenceError?: string;
  agentTests: number;
  invalidTests: string[];
  /** Clauses whose test file did not load against the reference solution. */
  brokenTestFiles: string[];
  mutantsSurvived: string[];
}

const key = (t: { file: string; name: string }) => `${t.file}\0${t.name}`;
const clauseOf = (testName: string) => /^([A-Z]+\d*-[A-Z]*\d+)\b/.exec(testName)?.[1];

function describeFailure(run: TestRun): string | undefined {
  if (!run.reported) return run.timedOut ? "test run timed out" : `no test report: ${run.output ?? ""}`.slice(0, 500);
  if (run.loadErrors.length) return run.loadErrors.map((e) => `${e.file}: ${e.message}`).join("\n").slice(0, 500);
  return undefined;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/**
 * Grade one specloop run on a case:
 * - the builder's src/ against the hidden reference tests (headline and false passes)
 * - the test agent's tests against the reference solution (validity) and its mutants (mutation score)
 */
export async function gradeRun(
  c: EvalCase,
  run: { src: Record<string, string>; tests: Record<string, string>; specloopStatus: string },
  executor: Executor,
): Promise<{ scores: Scores; details: GradeDetails }> {
  const acceptance = new Set(c.spec.clauses.filter((cl) => cl.kind === "acceptance").map((cl) => cl.id));
  const refNames = Object.values(c.referenceTests).flatMap((src) => [...src.matchAll(/^it\("([^"]+)"/gm)].map((m) => m[1]!));

  // 1. Builder's code against the reference tests. Anything that did not run counts as failed.
  const ref = await runTests(executor, { ...run.src, ...c.referenceTests });
  const passedRef = new Set(ref.tests.filter((t) => t.status === "passed").map((t) => t.name));
  const referenceFailed = refNames.filter((n) => !passedRef.has(n));
  const refAccNames = refNames.filter((n) => acceptance.has(clauseOf(n) ?? ""));
  const refError = describeFailure(ref);

  // 2. Test agent's tests against the reference solution. A test that fails there is wrong.
  const agentTests = run.tests; // helper files under tests/ come along with the test files
  let invalidTests: string[] = [];
  let brokenTestFiles: string[] = [];
  let validKeys = new Set<string>();
  let total = 0;
  const mutantsSurvived: string[] = [];
  if (Object.keys(agentTests).some((p) => p.endsWith(".test.ts"))) {
    const onRef = await runTests(executor, { ...c.solution, ...agentTests });
    const ran = onRef.tests.filter((t) => t.status !== "skipped");
    validKeys = new Set(ran.filter((t) => t.status === "passed").map(key));
    invalidTests = ran.filter((t) => t.status === "failed").map((t) => `${t.file} › ${t.name}`);
    brokenTestFiles = onRef.reported
      ? onRef.loadErrors.map((e) => e.file)
      : Object.keys(agentTests).filter((p) => p.endsWith(".test.ts")); // nothing ran: every file counts as broken
    total = ran.length + brokenTestFiles.length;

    // 3. Mutants: caught when a test that passes on the reference fails on the mutant.
    const killed = await mapLimit(c.mutants, 3, async (m) => {
      if (validKeys.size === 0) return false;
      const r = await runTests(executor, { ...applyMutant(c.solution, m), ...agentTests });
      if (!r.reported) return true; // the mutant broke the run itself
      const passedOnMutant = new Set(r.tests.filter((t) => t.status === "passed").map(key));
      return [...validKeys].some((k) => !passedOnMutant.has(k));
    });
    c.mutants.forEach((m, i) => {
      if (!killed[i]) mutantsSurvived.push(m.name);
    });
  } else {
    c.mutants.forEach((m) => mutantsSurvived.push(m.name));
  }

  const refPass = refNames.length > 0 && referenceFailed.length === 0 ? 1 : 0;
  const specloopPass = run.specloopStatus === "passed" ? 1 : 0;
  return {
    scores: {
      ref_pass: refPass,
      specloop_pass: specloopPass,
      false_pass: specloopPass && !refPass ? 1 : 0,
      false_fail: !specloopPass && refPass ? 1 : 0,
      ref_acc: refAccNames.every((n) => passedRef.has(n)) ? 1 : 0,
      ref_frac: refNames.length ? (refNames.length - referenceFailed.length) / refNames.length : 0,
      test_valid: total ? validKeys.size / total : 0,
      mutation: c.mutants.length ? (c.mutants.length - mutantsSurvived.length) / c.mutants.length : 0,
    },
    details: {
      referenceFailed,
      referenceTotal: refNames.length,
      ...(refError ? { referenceError: refError } : {}),
      agentTests: total,
      invalidTests,
      brokenTestFiles,
      mutantsSurvived,
    },
  };
}
