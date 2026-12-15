import { clauseIdsIn, type ClauseResult, type TestReport, type VerificationSummary } from "@specloop/core";
import { matchesAny, Workspace, type Deps, type Executor } from "@specloop/sandbox";
import { feedbackFor } from "../agents.js";
import { builderSafe, NoReport, ProjectLayout, type ProjectRun } from "../project.js";
import { brokenTests } from "../run-feature.js";
import { asIdentifier, describedToolchain, HIDDEN_MARKER, type ToolchainDescription } from "./described.js";

/** The made-up feature the samples belong to. */
const SAMPLE_FEATURE = "000-specloop-sample";
const CLAUSES = { passes: "US1-AS1", fails: "US1-AS2", missingCode: "US1-AS3", broken: "US1-AS4" } as const;
type Sample = keyof typeof CLAUSES;

export const TRY_CHECKS = {
  install: "The install works",
  suite: "The project's tests run",
  "test-files": "The test files are recognised",
  passes: "A test that passes counts as passed",
  fails: "A test that fails counts as failed",
  hidden: "The builder isn't shown the test",
  missingCode: "Missing code is recognised",
  broken: "A broken test is recognised",
} as const;
export type TryCheckId = keyof typeof TRY_CHECKS;

export interface TryCheck {
  id: TryCheckId;
  title: string;
  ok: boolean;
  /** What happened: for a failed check, what to fix. */
  detail: string;
}

export interface TryResult {
  /** Every check passed. Without samples that's only the install and the project's own tests. */
  ok: boolean;
  checks: TryCheck[];
  /** The project's suite at this commit, without a network. */
  suite?: { passed: number; failed: number; failing: string[] };
  /** Whether the description has samples. Without them nothing shows that the results can be trusted. */
  samples: boolean;
}

export interface TryOptions {
  description: ToolchainDescription;
  /** The project's files at a commit (snapshotCommit). Never written to. */
  baseDir: string;
  baseFiles: readonly string[];
  acceptanceDir: string;
  suiteTimeoutMs?: number;
  /** Installs the project's dependencies (prepareDeps). It throws when that fails. */
  install: () => Promise<Deps>;
  /** The sandbox for the commands, without network access. */
  executor: (deps: Deps) => Executor;
  onCheck?: (check: TryCheck) => void;
  /** Stops between two checks: tryToolchain then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/**
 * Proves that a described toolchain works on a project, without a model: it installs, runs the
 * project's own tests, and runs four small sample tests whose results are known. A toolchain that
 * can't tell a passing test from a failing one would make every run's result worthless.
 */
export async function tryToolchain(opts: TryOptions): Promise<TryResult> {
  const { description, baseFiles } = opts;
  const { samples } = description;
  const checks: TryCheck[] = [];
  const check = (id: TryCheckId, ok: boolean, detail: string) => {
    opts.signal?.throwIfAborted();
    const c: TryCheck = { id, title: TRY_CHECKS[id], ok, detail };
    checks.push(c);
    opts.onCheck?.(c);
  };
  const done = (suite?: TryResult["suite"]): TryResult => ({ ok: checks.every((c) => c.ok), checks, ...(suite ? { suite } : {}), samples: samples !== undefined });

  opts.signal?.throwIfAborted();
  let deps: Deps;
  try {
    deps = await opts.install();
    check("install", true, description.install ? `It left ${deps.paths.join(", ")}.` : "Nothing to install: the image has everything.");
  } catch (e) {
    check("install", false, (e as Error).message);
    return done();
  }

  const toolchain = describedToolchain(description);
  const run: ProjectRun = {
    toolchain,
    baseDir: opts.baseDir,
    baseFiles,
    deps,
    featureId: SAMPLE_FEATURE,
    acceptanceDir: opts.acceptanceDir,
    ...(opts.suiteTimeoutMs ? { suiteTimeoutMs: opts.suiteTimeoutMs } : {}),
  };
  const layout = new ProjectLayout(run);
  const executor = opts.executor(deps);

  let suite: TryResult["suite"];
  try {
    const s = await layout.suite(executor);
    suite = { passed: s.passed.length, failed: s.failing.length, failing: s.failing.slice(0, 50) };
    const hasTests = baseFiles.some((f) => toolchain.isTestFile(f));
    const counts = `${suite.passed} passed and ${suite.failed} failed.`;
    if (suite.passed) check("suite", true, counts);
    else if (!hasTests && !suite.failed) check("suite", true, "The project has no tests yet.");
    else check("suite", false, suite.failed ? `${counts} At least one has to pass without a network. First: ${s.failing[0]}` : "The project has test files, but the report has no tests.");

    const unknown = s.files.filter((f) => baseFiles.includes(f) && !matchesAny(f, description.testFiles));
    if (unknown.length) check("test-files", false, `The suite ran files that testFiles doesn't match, so the builder could change them: ${unknown.slice(0, 5).join(", ")}.`);
    // Not every report names the files, but then at least one has to be there.
    else if (!hasTests && suite.passed + suite.failed > 0) check("test-files", false, "The suite has tests, but no file in the project matches testFiles.");
    else check("test-files", true, `testFiles matches ${baseFiles.filter((f) => toolchain.isTestFile(f)).length} files.`);
  } catch (e) {
    check("suite", false, (e as Error).message);
  }

  if (samples) {
    /** Runs samples together, as acceptance tests of a made-up feature. */
    const runSamples = async (names: Sample[]) => {
      const tests = await Workspace.create("specloop-samples-");
      try {
        const sources: string[] = [];
        for (const name of names) {
          const source = samples[name].replaceAll("{feature}", asIdentifier(SAMPLE_FEATURE)).replaceAll("{clause}", asIdentifier(CLAUSES[name]));
          sources.push(source);
          await tests.write(layout.toolchain.testFile(CLAUSES[name]), source);
        }
        const report = await layout.acceptanceRun(executor, tests);
        const targets = names.map((n) => ({ id: CLAUSES[n] as string }));
        return { report, summary: layout.acceptanceSummary(report, targets), sources };
      } finally {
        await tests.dispose();
      }
    };
    const result = (s: VerificationSummary, name: Sample): ClauseResult => s.results.find((r) => r.id === CLAUSES[name])!;

    const both = await runSamples(["passes", "fails"]);
    const passes = result(both.summary, "passes");
    const fails = result(both.summary, "fails");
    const others = otherTests(both.report);
    check("passes", passes.status === "passed" && !others, passes.status === "passed" ? (others ?? "The sample passed.") : `The sample that should pass ${cameBack(passes, both.report)}`);
    check("fails", fails.status === "failed", fails.status === "failed" ? "The sample failed." : `The sample that should fail ${cameBack(fails, both.report)}`);

    const told = feedbackFor(builderSafe({ ...both.summary, results: [fails] }, both.sources).results, []);
    const leaks = told.includes(HIDDEN_MARKER);
    check("hidden", !leaks, leaks ? `The builder would see a line of the test:\n${told}` : "Its message doesn't quote the test.");

    const missing = result((await runSamples(["missingCode"])).summary, "missingCode");
    const missingOk = missing.status === "failed" || (missing.status === "error" && !isBroken(missing, toolchain.missingSource));
    check(
      "missingCode",
      missingOk,
      missingOk ? "The sample fails because the code isn't there." : missing.status === "error" ? `The sample's error doesn't match missingCode:\n${shown(missing)}` : `The sample that uses missing code came back as ${missing.status}.`,
    );

    const broken = result((await runSamples(["broken"])).summary, "broken");
    const brokenOk = broken.status === "error" && isBroken(broken, toolchain.missingSource);
    check(
      "broken",
      brokenOk,
      brokenOk
        ? "The sample with a syntax error goes back to the test agent."
        : broken.status === "error"
          ? `The sample's syntax error matches missingCode, so a broken test would look like missing code:\n${shown(broken)}`
          : `The sample with a syntax error came back as ${broken.status}, not as a file that doesn't load. Set loadError to something its report entry has:\n${shown(broken)}`,
    );
  }
  return done(suite);
}

const isBroken = (r: ClauseResult, missingSource: RegExp) =>
  brokenTests({ results: [r], passed: 0, total: 1, allPassed: false }, missingSource).length > 0;

const shown = (r: ClauseResult) => (r.output ?? r.failures.join("\n")).slice(0, 1500) || "(no message)";

/** Why a sample's result is wrong, with what the report has instead. */
function cameBack(r: ClauseResult, report: TestReport | NoReport): string {
  if (report instanceof NoReport) return `has no result. ${report.message}`;
  if (r.status !== "untested") return `came back as ${r.status}:\n${shown(r)}`;
  const names = report.tests.map((t) => t.name);
  return `isn't in the report under its clause ID, ${r.id}. ${names.length ? `The report has: ${names.slice(0, 5).join(", ")}.` : "The report has no tests."}`;
}

/** Tests besides the two samples. If the whole suite ran, other features' clauses would count as this one's. */
function otherTests(report: TestReport | NoReport): string | undefined {
  if (report instanceof NoReport) return undefined;
  const samples: string[] = [CLAUSES.passes, CLAUSES.fails];
  const own = report.tests.filter((t) => clauseIdsIn(t.name).some((id) => samples.includes(id)));
  const others = [...report.tests.filter((t) => !own.includes(t)).map((t) => t.name), ...report.loadErrors.map((e) => e.file)];
  if (!others.length && own.length <= samples.length) return undefined;
  return `The acceptance command has to run only the tests in {dir}, one for each sample. It also ran: ${(others.length ? others : own.map((t) => t.name)).slice(0, 5).join(", ")}.`;
}
