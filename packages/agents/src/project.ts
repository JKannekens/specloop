import { realpath } from "node:fs/promises";
import { clauseIdsIn, linesAboutClause, mapResults, summarizeFailure, type Clause, type ClauseResult, type TestReport, type VerificationSummary } from "@specloop/core";
import { globToRegExp, linkDeps, matchesAny, Sandbox, Workspace, type Deps, type Executor } from "@specloop/sandbox";
import { withoutTestLines } from "./hidden-lines.js";
import type { AgentToolchain } from "./toolchain.js";
import type { ProjectFacts, ProjectToolchain, TestCommand } from "./toolchains/project-toolchain.js";
import { typescriptVitestProject } from "./toolchains/typescript-vitest.js";

/**
 * A run that builds on a project's existing code (projects phase 3, `code: "project"`): both agents
 * start from the project's files at a commit, and verify also runs the project's own test suite.
 */
export interface ProjectRun {
  /** The project's language and test runner. Default: TypeScript with vitest. */
  toolchain?: ProjectToolchain;
  /** The project's files at the base commit (snapshotCommit). Never written to. */
  baseDir: string;
  /** Those files, relative to baseDir. */
  baseFiles: readonly string[];
  /** The project's installed dependencies, from the dependency cache (prepareDeps). */
  deps?: Deps;
  /** The feature's folder name: its acceptance tests go in <acceptanceDir>/<featureId>/. */
  featureId: string;
  /** Where every feature's acceptance tests go, relative to the project's root. */
  acceptanceDir: string;
  /** Named checks for the builder. Default: the toolchain's. */
  checks?: Record<string, string>;
  /** Globs the builder can't change, besides PROTECTED and the toolchain's. */
  protect?: readonly string[];
  /** The project's Spec Kit features folder, relative to its root. The builder can't change it. */
  specsDir?: string;
  /** How long one run of the whole suite may take. Default 10 minutes. */
  suiteTimeoutMs?: number;
}

/**
 * What the builder can never change in any project. Each toolchain adds its manifests, lockfiles and
 * config (ProjectToolchain.protect): without these, the builder could make a run pass by editing a
 * test, loosening the compiler or test config, or adding a dependency the sandbox can't install.
 */
export const PROTECTED: readonly string[] = ["/.specify/", "/.github/", ".specloop/"];

const DEFAULT_SUITE_TIMEOUT_MS = 10 * 60_000;
const MAX_REPO_MAP_LINES = 80;
/** How much of a runner's output the test agent gets for one broken test. */
const MAX_OUTPUT = 6000;

export interface SuiteFailure {
  /** `path/to/file.test.ts > describe > test`, or the file alone when it failed to load. */
  name: string;
  message: string;
}

/** The project's suite at the base commit. */
export interface Baseline {
  /** Tests that passed: a failure of any of them later is a regression. */
  passed: Set<string>;
  /** Tests that failed or didn't load at the base commit. They don't count later. */
  failing: string[];
  /** Whether the typecheck check passed, or undefined when there's none. */
  typecheck?: boolean;
  seconds: number;
}

export interface ProjectVerification {
  summary: VerificationSummary;
  regressions: SuiteFailure[];
  /** Typecheck output when it failed; undefined when it passed or wasn't run. */
  typecheckErrors?: string;
}

/** Folders two levels deep with their file counts. */
export function repoMap(files: Iterable<string>): string {
  const counts = new Map<string, number>();
  for (const f of files) {
    const parts = f.split("/");
    const dir = parts.length === 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const lines = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => `${d === "." ? "." : `${d}/`} (${n} file${n === 1 ? "" : "s"})`);
  return lines.length > MAX_REPO_MAP_LINES
    ? [...lines.slice(0, MAX_REPO_MAP_LINES), `… ${lines.length - MAX_REPO_MAP_LINES} more folders`].join("\n")
    : lines.join("\n");
}

/** Where things are in the project, and what each agent may change. */
export class ProjectLayout {
  readonly featureTestsDir: string;
  readonly checks: Record<string, string>;
  /** The project's toolchain as the agents see it: this feature's test files, and the project's checks. */
  readonly toolchain: AgentToolchain;
  private readonly lang: ProjectToolchain;
  private readonly facts: ProjectFacts;
  private readonly base: ReadonlySet<string>;
  private readonly protect: string[];

  constructor(readonly run: ProjectRun) {
    this.lang = run.toolchain ?? typescriptVitestProject;
    this.base = new Set(run.baseFiles);
    const acc = trimSlashes(run.acceptanceDir);
    this.featureTestsDir = `${acc}/${run.featureId}`;
    this.facts = { files: this.base, acceptanceDir: acc, featureDir: this.featureTestsDir, featureId: run.featureId };
    this.checks = run.checks && Object.keys(run.checks).length ? { ...run.checks } : this.lang.defaultChecks(this.facts);
    this.protect = [
      ...PROTECTED,
      ...this.lang.protect.flatMap((g) => g.globs),
      `${acc}/`,
      ...(run.specsDir && trimSlashes(run.specsDir) !== "." ? [`/${trimSlashes(run.specsDir)}/`] : []),
      ...(run.protect ?? []),
    ];
    this.toolchain = {
      name: this.lang.name,
      testFile: (clauseId) => this.lang.acceptanceFile(this.facts, clauseId),
      builderChecks: this.checks,
      missingSource: this.lang.missingSource,
      prompts: {
        testNames: this.lang.prompts.testNames,
        testFramework: this.lang.prompts.testFramework,
        language: this.lang.prompts.language,
        needlessChecks: this.lang.prompts.needlessChecks,
        runCheck: `Use run_check to run the project's checks: ${Object.keys(this.checks).join(", ")}. Any tests you add follow the project's naming and check what the spec says, not behaviour you added.`,
        readyWhen: this.checks.typecheck ? "the typecheck check passes" : "the project's checks pass",
      },
    };
  }

  /** Why the builder can't write or delete `path`, or undefined when it can. */
  builderRefusal(path: string): string | undefined {
    if (this.installed(path)) return `${path} is in the project's installed dependencies, which you can't change.`;
    if (matchesAny(path, this.protect)) {
      const group = this.lang.protect.find((g) => matchesAny(path, g.globs));
      return `${path} is protected: you can't change ${group?.refusal ?? "this folder"}.`;
    }
    if (this.base.has(path) && this.lang.isTestFile(path)) return `${path} is one of the project's existing tests, which you can't change.`;
    return undefined;
  }

  /** Whether a path is in an installed dependency folder: node_modules, .venv. */
  installed(path: string): boolean {
    return (this.run.deps?.paths ?? []).some((d) => path === d || path.startsWith(`${d}/`));
  }

  /** Why the test agent can't write `path`, or undefined when it can. */
  testAgentRefusal(path: string): string | undefined {
    return path.startsWith(`${this.featureTestsDir}/`) ? undefined : `You can only write in ${this.featureTestsDir}/.`;
  }

  /** What the builder can't change, for its system prompt. */
  protectedSummary(): string {
    const extra = [...(this.run.protect ?? [])];
    return [
      "the project's existing test files",
      `the acceptance tests in ${trimSlashes(this.run.acceptanceDir)}/`,
      ...this.lang.protect.map((g) => g.summary),
      ...(this.run.specsDir && trimSlashes(this.run.specsDir) !== "." ? [`the specs in ${trimSlashes(this.run.specsDir)}/`] : []),
      ".specify/, .github/ and .specloop/",
      ...(extra.length ? [`anything matching ${extra.join(", ")}`] : []),
    ].join("; ");
  }

  /** How the acceptance tests import the project's code. */
  get testImports(): string {
    return this.lang.prompts.testImports;
  }

  /** The project's folders, so an agent knows where to look. */
  repoMap(): string {
    return repoMap(this.base);
  }

  /** A sandbox holding the project at the base commit, with its dependencies when it runs commands. */
  async sandbox(executor: Executor, prefix: string, withDeps: boolean): Promise<Sandbox> {
    const sb = await Sandbox.create(executor, prefix);
    await sb.workspace.copyFrom(Workspace.at(this.run.baseDir));
    if (withDeps && this.run.deps) await linkDeps(this.run.deps, sb.workspace.root);
    return sb;
  }

  /** The builder's changes so far: files it wrote, and base files it deleted. */
  async changes(build: Workspace, touched: ReadonlySet<string>): Promise<{ files: Record<string, string>; deleted: string[] }> {
    const files: Record<string, string> = {};
    const deleted: string[] = [];
    for (const p of [...touched].sort()) {
      const content = (await build.exists(p)) ? await build.read(p).catch(() => undefined) : undefined;
      if (content !== undefined) files[p] = content;
      else if (this.base.has(p)) deleted.push(p);
    }
    return { files, deleted };
  }

  /** The acceptance tests the test agent wrote. */
  async acceptanceTests(tests: Workspace): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const p of await tests.list(this.featureTestsDir).catch(() => [])) out[p] = await tests.read(p);
    return out;
  }

  /** The project's whole suite and typecheck at the base commit. */
  async baseline(executor: Executor): Promise<Baseline> {
    const started = Date.now();
    const sb = await this.sandbox(executor, "specloop-baseline-", true);
    try {
      const { passed, failing } = await this.suiteIn(sb);
      const typecheck = this.checks.typecheck ? (await sb.exec(this.checks.typecheck, this.suiteTimeout())).code === 0 : undefined;
      return {
        passed: new Set(passed),
        failing,
        ...(typecheck !== undefined ? { typecheck } : {}),
        seconds: Math.round((Date.now() - started) / 1000),
      };
    } finally {
      await sb.dispose();
    }
  }

  /** The project's own suite at the base commit, with the files its report names. Throws NoReport. */
  async suite(executor: Executor): Promise<{ passed: string[]; failing: string[]; files: string[] }> {
    const sb = await this.sandbox(executor, "specloop-baseline-", true);
    try {
      return await this.suiteIn(sb);
    } finally {
      await sb.dispose();
    }
  }

  private async suiteIn(sb: Sandbox): Promise<{ passed: string[]; failing: string[]; files: string[] }> {
    const report: TestReport = { loadErrors: [], tests: [] };
    for (const c of this.lang.testCommands(this.facts, "all")) {
      if (c.covers !== "acceptance") merge(report, (await this.runCommand(sb, c)).report);
    }
    const roots = await rootsOf(sb);
    const results = [...suiteResults(report, roots, this.featureTestsDir)];
    return {
      passed: results.filter(([, r]) => r.passed).map(([k]) => k),
      failing: results.filter(([, r]) => !r.passed).map(([k]) => k),
      files: [...new Set([...report.tests, ...report.loadErrors].map((t) => relPath(t.file, roots)).filter(Boolean))],
    };
  }

  /** The feature's acceptance tests against the project without the feature: the red check. */
  async redCheck(executor: Executor, tests: Workspace, targets: Pick<Clause, "id">[]): Promise<VerificationSummary> {
    return this.acceptanceSummary(await this.acceptanceRun(executor, tests), targets);
  }

  /** The clauses' results from an acceptance run. For the test agent: it can quote the tests. */
  acceptanceSummary(run: TestReport | NoReport, targets: Pick<Clause, "id">[]): VerificationSummary {
    return run instanceof NoReport ? errorSummary(targets, run) : mapResults(run, targets);
  }

  /** Runs the feature's acceptance tests on the project at the base commit. */
  async acceptanceRun(executor: Executor, tests: Workspace): Promise<TestReport | NoReport> {
    const sb = await this.sandbox(executor, "specloop-verify-", true);
    try {
      await this.copyAcceptanceTests(tests, sb);
      const all: TestReport = { loadErrors: [], tests: [] };
      for (const c of this.lang.testCommands(this.facts, "acceptance")) {
        merge(all, this.acceptanceOnly((await this.runCommand(sb, c)).report, await rootsOf(sb), c));
      }
      return all;
    } catch (e) {
      if (e instanceof NoReport) return e;
      throw e;
    } finally {
      await sb.dispose();
    }
  }

  /**
   * The builder's changes plus the acceptance tests, in a fresh copy of the project: the acceptance
   * tests and the whole suite, then typecheck when it passed at the base commit. The result is for
   * the builder, so lines of the acceptance tests are taken out of it.
   */
  async verify(
    executor: Executor,
    opts: { build: Workspace; touched: ReadonlySet<string>; tests: Workspace; targets: Pick<Clause, "id">[]; baseline: Baseline },
  ): Promise<ProjectVerification> {
    const sb = await this.sandbox(executor, "specloop-verify-", true);
    const sources = Object.values(await this.acceptanceTests(opts.tests));
    try {
      const { files, deleted } = await this.changes(opts.build, opts.touched);
      for (const [p, content] of Object.entries(files)) if (!this.builderRefusal(p)) await sb.workspace.write(p, content);
      for (const p of deleted) if (!this.builderRefusal(p)) await sb.workspace.delete(p).catch(() => undefined);

      const roots = await rootsOf(sb);
      const acceptance: TestReport = { loadErrors: [], tests: [] };
      const suite: TestReport = { loadErrors: [], tests: [] };
      const regressions: SuiteFailure[] = [];
      let noAcceptance: NoReport | undefined;
      let suiteRan = true;
      let suiteOutput = "";
      let copied = false;
      for (const c of this.lang.testCommands(this.facts, "all")) {
        // The suite alone runs before the acceptance tests are there: in a compiled language, one
        // that doesn't compile yet would take the project's own tests down with it.
        if (c.covers !== "suite" && !copied) {
          await this.copyAcceptanceTests(opts.tests, sb);
          copied = true;
        }
        const run = await this.runCommand(sb, c).catch((e: unknown) => {
          if (e instanceof NoReport) return e;
          throw e;
        });
        if (!(run instanceof NoReport)) {
          if (c.covers !== "suite") merge(acceptance, this.acceptanceOnly(run.report, roots, c));
          if (c.covers !== "acceptance") merge(suite, run.report);
          if (c.covers === "suite" && run.failed) suiteOutput = run.output;
        } else if (c.covers === "suite") {
          suiteRan = false;
          regressions.push({ name: "The project's test suite", message: withoutTestLines(run.message.slice(0, 2000), sources) });
        } else {
          if (c.covers === "all") suiteRan = false;
          noAcceptance = run;
        }
      }
      const summary = builderSafe(this.acceptanceSummary(noAcceptance ?? acceptance, opts.targets), sources);
      if (suiteRan) {
        const results = suiteResults(suite, roots, this.featureTestsDir);
        for (const name of opts.baseline.passed) {
          const now = results.get(name) ?? results.get(name.split(" > ")[0]!);
          if (now?.passed) continue;
          let message = now?.message ?? "This test didn't run.";
          if (!now && suiteOutput) {
            // Often the code or a test file doesn't compile, and only the output says so. Once is enough.
            message += ` The end of what the suite printed:\n${suiteOutput.slice(-2000)}`;
            suiteOutput = "";
          }
          regressions.push({ name, message: withoutTestLines(message, sources) });
        }
      }
      let typecheckErrors: string | undefined;
      if (opts.baseline.typecheck && this.checks.typecheck && !(noAcceptance && !suiteRan)) {
        const r = await sb.exec(this.checks.typecheck, this.suiteTimeout());
        if (r.code !== 0) typecheckErrors = withoutTestLines(clean((r.stdout + "\n" + r.stderr).trim().split("\n").slice(-40).join("\n"), roots), sources);
      }
      return { summary, regressions, ...(typecheckErrors !== undefined ? { typecheckErrors } : {}) };
    } finally {
      await sb.dispose();
    }
  }

  private async copyAcceptanceTests(tests: Workspace, sb: Sandbox): Promise<void> {
    await sb.workspace.copyFrom(tests, (f) => f.startsWith(`${this.featureTestsDir}/`));
  }

  /** Feedback for the builder: failing clauses (never test source), regressions and typecheck errors. */
  feedback(clauses: string, v: ProjectVerification): string {
    const parts: string[] = [];
    if (clauses) parts.push("## Clauses whose hidden acceptance tests failed", "", clauses);
    if (v.regressions.length) {
      parts.push(
        "## The project's tests that passed before your change and fail now",
        "",
        ...v.regressions.slice(0, 20).map((r) => `### ${r.name}\n${r.message}`),
        ...(v.regressions.length > 20 ? [`… and ${v.regressions.length - 20} more.`] : []),
      );
    }
    if (v.typecheckErrors !== undefined) parts.push("## Typecheck failed", "", v.typecheckErrors);
    return parts.join("\n\n");
  }

  private suiteTimeout(): number {
    return this.run.suiteTimeoutMs ?? DEFAULT_SUITE_TIMEOUT_MS;
  }

  /** Runs one test command and reads its report. Throws NoReport when there is none. */
  private async runCommand(sb: Sandbox, c: TestCommand): Promise<{ report: TestReport; output: string; failed: boolean }> {
    const ws = sb.workspace;
    // A report from an earlier command, or one the project keeps in git, isn't this command's.
    for (const f of await reportFiles(ws, c.report)) await ws.delete(f);
    if (c.covers === "suite") {
      // An earlier version of this feature's tests isn't part of the suite.
      for (const f of await ws.list(this.featureTestsDir).catch(() => [])) await ws.delete(f);
    }
    for (const [path, content] of Object.entries(c.files ?? {})) await ws.write(path, content);
    const r = await sb.exec(c.run, this.suiteTimeout());
    const output = clean(`${r.stdout}\n${r.stderr}`.trim(), await rootsOf(sb));

    const report: TestReport = { loadErrors: [], tests: [] };
    const found = await reportFiles(ws, c.report);
    for (const f of found) {
      const raw = await ws.read(f).catch(() => "");
      if (!raw) continue;
      try {
        merge(report, c.parse(raw, output));
      } catch (e) {
        throw new NoReport(`The project's tests didn't run: the report can't be read. ${(e as Error).message}`, output);
      }
    }
    if (!found.length) {
      // Some runners write no report when there's nothing to run.
      if (c.covers === "suite" && !r.timedOut && !this.run.baseFiles.some((f) => this.lang.isTestFile(f))) return { report, output, failed: false };
      const why = r.timedOut ? `it took longer than ${Math.round(this.suiteTimeout() / 1000)} seconds` : clean((r.stderr || r.stdout).trim().slice(-2000), sb.workspace.root);
      throw new NoReport(`The project's tests didn't run: ${why}`, output);
    }
    const failed = r.code !== 0;
    if (failed && c.unreported && c.covers !== "suite") {
      const seen = new Set([...report.tests.map((t) => t.name), ...report.loadErrors.map((e) => e.file)].flatMap(clauseIdsIn));
      for (const f of await ws.list(this.featureTestsDir).catch(() => [])) {
        if (!clauseIdsIn(f).length || clauseIdsIn(f).some((id) => seen.has(id))) continue;
        const error = c.unreported(f, output);
        if (error) report.loadErrors.push(error);
      }
    }
    return { report, output, failed };
  }

  /** The results that are the feature's own. A command for the acceptance tests alone may not name any files. */
  private acceptanceOnly(report: TestReport, roots: Roots, c: TestCommand): TestReport {
    const own = (t: { file: string }) => {
      const file = relPath(t.file, roots);
      return file.startsWith(`${this.featureTestsDir}/`) || (c.covers === "acceptance" && !this.base.has(file));
    };
    return { loadErrors: report.loadErrors.filter(own), tests: report.tests.filter(own) };
  }
}

/** A test command that left no report: the runner didn't start, or the tests didn't compile. */
export class NoReport extends Error {
  constructor(
    message: string,
    /** Everything the command printed. It can quote the tests. */
    readonly output: string,
  ) {
    super(message);
  }
}

const merge = (into: TestReport, from: TestReport) => {
  into.loadErrors.push(...from.loadErrors);
  into.tests.push(...from.tests);
};

/** The files a report path or glob names. A glob is for runners that write one file per class. */
async function reportFiles(ws: Workspace, report: string): Promise<string[]> {
  if (!/[*?{[]/.test(report)) return (await ws.exists(report)) ? [report] : [];
  const fixed = report.split("/").slice(0, report.split("/").findIndex((p) => /[*?{[]/.test(p)));
  const glob = globToRegExp(report);
  return (await ws.list(fixed.join("/") || ".")).filter((f) => glob.test(f));
}

/**
 * The workspace's absolute paths as a test runner may report them: the folder itself, its real path
 * (when the temp folder is behind a symlink), and /work in a Docker container.
 */
type Roots = readonly string[];

async function rootsOf(sb: Sandbox): Promise<Roots> {
  const root = sb.workspace.root;
  const real = await realpath(root).catch(() => root);
  return [...new Set([root, real, "/work"])];
}

/** A file's path relative to the workspace. */
function relPath(name: string, roots: Roots): string {
  for (const r of roots) if (name.startsWith(`${r}/`)) return name.slice(r.length + 1);
  return name;
}

/** Takes the sandbox's own paths out of a message, so the builder sees project paths. */
function clean(message: string, roots: Roots | string): string {
  for (const r of typeof roots === "string" ? [roots, "/work"] : roots) message = message.split(`${r}/`).join("");
  return message;
}

/** Every test outside the acceptance folder, by `file > full name`, and every file that failed to load. */
function suiteResults(report: TestReport, roots: Roots, acceptance: string): Map<string, { passed: boolean; message?: string }> {
  const out = new Map<string, { passed: boolean; message?: string }>();
  for (const f of report.loadErrors) {
    const file = relPath(f.file, roots);
    if (file.startsWith(`${acceptance}/`)) continue;
    out.set(file || "A test file", { passed: false, message: summarizeFailure(clean(f.message || "The test file failed to load.", roots)) });
  }
  for (const t of report.tests) {
    const file = relPath(t.file, roots);
    if (file.startsWith(`${acceptance}/`) || (t.status !== "passed" && t.status !== "failed")) continue;
    const message = t.messages.length ? summarizeFailure(clean(t.messages[0]!, roots)) : undefined;
    const name = file ? `${file} > ${t.name}` : t.name;
    // Two tests can share a name. One failure is enough.
    if (out.get(name)?.passed === false) continue;
    out.set(name, { passed: t.status === "passed", ...(message ? { message } : {}) });
  }
  return out;
}

function errorSummary(targets: Pick<Clause, "id">[], e: NoReport): VerificationSummary {
  const about = new Map(targets.map((t) => [t.id, linesAboutClause(e.output, t.id)]));
  const named = [...about.values()].some(Boolean);
  const results: ClauseResult[] = targets.map((t) => {
    const own = about.get(t.id)!;
    const why = own || (named ? "This test didn't run, because another one doesn't load." : e.message);
    return { id: t.id, status: "error", tests: [], failures: [why.slice(0, 2000)], output: (own || e.output || e.message).slice(0, MAX_OUTPUT) };
  });
  return { results, passed: 0, total: targets.length, allPassed: false };
}

/** A summary the builder may see: no lines of the acceptance tests, and no full output. */
export function builderSafe(summary: VerificationSummary, sources: readonly string[]): VerificationSummary {
  const safe = (message: string) => {
    const shown = withoutTestLines(message, sources);
    return shown.trim() || !message.trim() ? shown : "It failed. The message only quotes the hidden test, so it isn't shown.";
  };
  return { ...summary, results: summary.results.map(({ output: _, ...r }) => ({ ...r, failures: r.failures.map(safe) })) };
}

const trimSlashes = (p: string) => p.replace(/^\.?\/+/, "").replace(/\/+$/, "");
