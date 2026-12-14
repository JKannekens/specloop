import { realpath } from "node:fs/promises";
import { mapResults, summarizeFailure, type Clause, type ClauseResult, type VerificationSummary, type VitestReport } from "@specloop/core";
import { linkDeps, matchesAny, Sandbox, Workspace, type Deps, type Executor } from "@specloop/sandbox";
import { typescriptVitest, type Toolchain } from "./toolchain.js";

/**
 * A run that builds on a project's existing code (projects phase 3, `code: "project"`): both agents
 * start from the project's files at a commit, and verify also runs the project's own test suite.
 */
export interface ProjectRun {
  /** The project's files at the base commit (snapshotCommit). Never written to. */
  baseDir: string;
  /** Those files, relative to baseDir. */
  baseFiles: readonly string[];
  /** The project's node_modules folders, from the dependency cache (prepareDeps). */
  deps?: Deps;
  /** The feature's folder name: its acceptance tests go in <acceptanceDir>/<featureId>/. */
  featureId: string;
  /** Where every feature's acceptance tests go, relative to the project's root. */
  acceptanceDir: string;
  /** Named checks for the builder. Default: typecheck (when there's a tsconfig.json) and test. */
  checks?: Record<string, string>;
  /** Globs the builder can't change, besides PROTECTED. */
  protect?: readonly string[];
  /** The project's Spec Kit features folder, relative to its root. The builder can't change it. */
  specsDir?: string;
  /** How long one run of the whole suite may take. Default 10 minutes. */
  suiteTimeoutMs?: number;
}

/**
 * What the builder can never change: without these, it could make a run pass by editing a test,
 * loosening the compiler or test config, or adding a dependency the sandbox can't install.
 */
export const PROTECTED: readonly string[] = [
  "**/package.json",
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/yarn.lock",
  "**/.yarnrc*",
  "**/.npmrc",
  "**/vitest.config.*",
  "**/vitest.workspace.*",
  "**/vite.config.*",
  "**/tsconfig*.json",
  "/.specify/",
  "/.github/",
  ".specloop/",
  "vitest.specloop.config.mjs",
];

/** A test file by vitest's default naming. Existing ones are part of the project's suite. */
const TEST_FILE = /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** The config specloop writes in the verify sandbox: the project's own, plus the acceptance tests. */
export const VITEST_WRAPPER = "vitest.specloop.config.mjs";

const CONFIG_NAMES = ["vitest", "vite"].flatMap((n) => ["ts", "mts", "cts", "js", "mjs", "cjs"].map((e) => `${n}.config.${e}`));

/** A load error that only says a module the feature adds doesn't exist yet. */
const MISSING_MODULE = /Cannot find module|Failed to load url|Does the file exist\?|does not provide an export named/;

const DEFAULT_SUITE_TIMEOUT_MS = 10 * 60_000;
const MAX_REPO_MAP_LINES = 80;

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

/** Where things are in the project, and what each agent may change. */
export class ProjectLayout {
  readonly featureTestsDir: string;
  /** The folder vitest runs in, relative to the root ("" for the root): the package the acceptance tests are in. */
  readonly vitestRoot: string;
  /** The project's vitest (or vite) config in vitestRoot, if any. */
  readonly vitestConfig?: string;
  readonly checks: Record<string, string>;
  readonly toolchain: Toolchain;
  private readonly base: Set<string>;
  private readonly protect: string[];

  constructor(readonly run: ProjectRun) {
    this.base = new Set(run.baseFiles);
    const acc = trimSlashes(run.acceptanceDir);
    this.featureTestsDir = `${acc}/${run.featureId}`;
    this.vitestRoot = this.packageOf(acc);
    const config = CONFIG_NAMES.find((n) => this.base.has(join(this.vitestRoot, n)));
    if (config) this.vitestConfig = config;
    this.checks = run.checks && Object.keys(run.checks).length ? { ...run.checks } : this.defaultChecks();
    this.protect = [...PROTECTED, `${acc}/`, ...(run.specsDir && trimSlashes(run.specsDir) !== "." ? [`/${trimSlashes(run.specsDir)}/`] : []), ...(run.protect ?? [])];
    this.toolchain = {
      ...typescriptVitest,
      name: "typescript-vitest (project)",
      seed: {},
      testFile: (clauseId) => `${this.featureTestsDir}/${clauseId}.test.ts`,
      builderChecks: this.checks,
      missingSource: MISSING_MODULE,
      prompts: {
        ...typescriptVitest.prompts,
        testFramework: 'Use vitest (import { describe, it, expect } from "vitest"), and the project\'s test helpers where they fit.',
        language: "Use TypeScript, and follow the project's module conventions (look at how existing files import each other).",
        runCheck: `Use run_check to run the project's checks: ${Object.keys(this.checks).join(", ")}. Any tests you add follow the project's naming and check what the spec says, not behaviour you added.`,
        readyWhen: this.checks.typecheck ? "the typecheck check passes" : "the project's checks pass",
      },
    };
  }

  /** The nearest folder at or above `dir` that has a package.json, or the root. */
  private packageOf(dir: string): string {
    const parts = dir.split("/");
    for (let i = parts.length; i > 0; i--) {
      const d = parts.slice(0, i).join("/");
      if (this.base.has(`${d}/package.json`)) return d;
    }
    return "";
  }

  private defaultChecks(): Record<string, string> {
    const checks: Record<string, string> = {};
    if (this.base.has(join(this.vitestRoot, "tsconfig.json"))) checks.typecheck = this.inRoot("npx tsc --noEmit -p .");
    checks.test = this.inRoot("npx vitest run --reporter=dot --passWithNoTests");
    return checks;
  }

  /** A command that runs in vitestRoot. */
  inRoot(command: string): string {
    return this.vitestRoot ? `cd '${this.vitestRoot}' && ${command}` : command;
  }

  /** Why the builder can't write or delete `path`, or undefined when it can. */
  builderRefusal(path: string): string | undefined {
    if (matchesAny(path, this.protect)) return `${path} is protected: you can't change ${describeProtected(path)}.`;
    if (this.base.has(path) && TEST_FILE.test(path)) return `${path} is one of the project's existing tests, which you can't change.`;
    return undefined;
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
      "package.json files and lockfiles",
      "vitest, vite and tsconfig files",
      ...(this.run.specsDir && trimSlashes(this.run.specsDir) !== "." ? [`the specs in ${trimSlashes(this.run.specsDir)}/`] : []),
      ".specify/, .github/ and .specloop/",
      ...(extra.length ? [`anything matching ${extra.join(", ")}`] : []),
    ].join("; ");
  }

  /** Folders two levels deep with their file counts, so an agent knows where to look. */
  repoMap(): string {
    const counts = new Map<string, number>();
    for (const f of this.base) {
      const parts = f.split("/");
      const dir = parts.length === 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
    const lines = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => `${d === "." ? "." : `${d}/`} (${n} file${n === 1 ? "" : "s"})`);
    return lines.length > MAX_REPO_MAP_LINES
      ? [...lines.slice(0, MAX_REPO_MAP_LINES), `… ${lines.length - MAX_REPO_MAP_LINES} more folders`].join("\n")
      : lines.join("\n");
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
      const report = await this.runVitest(sb, false);
      const suite = suiteResults(report, await rootsOf(sb), this.featureTestsDir);
      const typecheck = this.checks.typecheck ? (await sb.exec(this.checks.typecheck, this.suiteTimeout())).code === 0 : undefined;
      return {
        passed: new Set([...suite].filter(([, r]) => r.passed).map(([k]) => k)),
        failing: [...suite].filter(([, r]) => !r.passed).map(([k]) => k),
        ...(typecheck !== undefined ? { typecheck } : {}),
        seconds: Math.round((Date.now() - started) / 1000),
      };
    } finally {
      await sb.dispose();
    }
  }

  /** The feature's acceptance tests against the project without the feature: the red check. */
  async redCheck(executor: Executor, tests: Workspace, targets: Pick<Clause, "id">[]): Promise<VerificationSummary> {
    const sb = await this.sandbox(executor, "specloop-verify-", true);
    try {
      await sb.workspace.copyFrom(tests, (f) => f.startsWith(`${this.featureTestsDir}/`));
      const report = await this.runVitest(sb, true).catch((e: Error) => e);
      if (report instanceof Error) return errorSummary(targets, report.message);
      return mapResults(acceptanceOnly(report, await rootsOf(sb), this.featureTestsDir), targets);
    } finally {
      await sb.dispose();
    }
  }

  /**
   * The builder's changes plus the acceptance tests, in a fresh copy of the project: the acceptance
   * tests and the whole suite in one vitest run, then typecheck when it passed at the base commit.
   */
  async verify(
    executor: Executor,
    opts: { build: Workspace; touched: ReadonlySet<string>; tests: Workspace; targets: Pick<Clause, "id">[]; baseline: Baseline },
  ): Promise<ProjectVerification> {
    const sb = await this.sandbox(executor, "specloop-verify-", true);
    try {
      const { files, deleted } = await this.changes(opts.build, opts.touched);
      for (const [p, content] of Object.entries(files)) if (!this.builderRefusal(p)) await sb.workspace.write(p, content);
      for (const p of deleted) if (!this.builderRefusal(p)) await sb.workspace.delete(p).catch(() => undefined);
      await sb.workspace.copyFrom(opts.tests, (f) => f.startsWith(`${this.featureTestsDir}/`));

      const report = await this.runVitest(sb, false).catch((e: Error) => e);
      if (report instanceof Error) return { summary: errorSummary(opts.targets, report.message), regressions: [] };
      const roots = await rootsOf(sb);
      const summary = mapResults(acceptanceOnly(report, roots, this.featureTestsDir), opts.targets);
      const suite = suiteResults(report, roots, this.featureTestsDir);
      const regressions: SuiteFailure[] = [];
      for (const name of opts.baseline.passed) {
        const now = suite.get(name) ?? suite.get(name.split(" > ")[0]!);
        if (now?.passed) continue;
        regressions.push({ name, message: now?.message ?? "This test didn't run." });
      }
      let typecheckErrors: string | undefined;
      if (opts.baseline.typecheck && this.checks.typecheck) {
        const r = await sb.exec(this.checks.typecheck, this.suiteTimeout());
        if (r.code !== 0) typecheckErrors = clean((r.stdout + "\n" + r.stderr).trim().split("\n").slice(-40).join("\n"), roots);
      }
      return { summary, regressions, ...(typecheckErrors !== undefined ? { typecheckErrors } : {}) };
    } finally {
      await sb.dispose();
    }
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

  /** Runs vitest with the project's config, widened to the acceptance tests, and returns its report. */
  private async runVitest(sb: Sandbox, acceptanceOnly: boolean): Promise<VitestReport> {
    const rel = relativeTo(this.vitestRoot, this.featureTestsDir);
    await sb.workspace.write(join(this.vitestRoot, VITEST_WRAPPER), wrapperConfig(this.vitestConfig, rel));
    const reportFile = join(this.vitestRoot, ".specloop/report.json");
    const filter = acceptanceOnly ? ` '${rel}/'` : "";
    const r = await sb.exec(
      this.inRoot(`npx vitest run --config ${VITEST_WRAPPER} --reporter=json --outputFile=.specloop/report.json --passWithNoTests${filter}`),
      this.suiteTimeout(),
    );
    const raw = await sb.workspace.read(reportFile).catch(() => undefined);
    if (!raw) {
      const why = r.timedOut ? `it took longer than ${Math.round(this.suiteTimeout() / 1000)} seconds` : clean((r.stderr || r.stdout).trim().slice(-2000), sb.workspace.root);
      throw new Error(`The project's tests didn't run: ${why}`);
    }
    return JSON.parse(raw) as VitestReport;
  }
}

/** A vitest config that loads the project's own and adds the feature's acceptance folder to `include`. */
export function wrapperConfig(projectConfig: string | undefined, acceptanceFolder: string): string {
  return [
    "// Written by specloop for verify: the project's vitest config, with the feature's acceptance tests included.",
    ...(projectConfig ? [`import * as project from "./${projectConfig}";`, "const loaded = project.default ?? {};"] : ["const loaded = {};"]),
    'const base = typeof loaded === "function" ? await loaded({ command: "serve", mode: "test" }) : loaded;',
    "const test = base.test ?? {};",
    "export default {",
    "  ...base,",
    "  test: {",
    "    ...test,",
    `    include: [...(test.include ?? ["**/*.{test,spec}.?(c|m)[jt]s?(x)"]), ${JSON.stringify(`${acceptanceFolder}/**/*.test.ts`)}],`,
    "    watch: false,",
    "  },",
    "};",
    "",
  ].join("\n");
}

/**
 * The workspace's absolute paths as vitest may report them: the folder itself, its real path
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

function acceptanceOnly(report: VitestReport, roots: Roots, dir: string): VitestReport {
  return { ...report, testResults: report.testResults.filter((f) => relPath(f.name, roots).startsWith(`${dir}/`)) };
}

/** Every test outside the acceptance folder, by `file > full name`, and every file that failed to load. */
function suiteResults(report: VitestReport, root: Roots, acceptance: string): Map<string, { passed: boolean; message?: string }> {
  const out = new Map<string, { passed: boolean; message?: string }>();
  for (const f of report.testResults) {
    const file = relPath(f.name, root);
    if (file.startsWith(`${acceptance}/`)) continue;
    if (f.assertionResults.length === 0) {
      if (f.status === "failed") out.set(file, { passed: false, message: summarizeFailure(clean(f.message || "The test file failed to load.", root)) });
      continue;
    }
    for (const a of f.assertionResults) {
      if (a.status !== "passed" && a.status !== "failed") continue;
      const message = a.failureMessages?.length ? summarizeFailure(clean(a.failureMessages[0]!, root)) : undefined;
      out.set(`${file} > ${a.fullName}`, { passed: a.status === "passed", ...(message ? { message } : {}) });
    }
  }
  return out;
}

function errorSummary(targets: Pick<Clause, "id">[], message: string): VerificationSummary {
  const results: ClauseResult[] = targets.map((t) => ({ id: t.id, status: "error", tests: [], failures: [message.slice(0, 2000)] }));
  return { results, passed: 0, total: targets.length, allPassed: false };
}

function describeProtected(path: string): string {
  if (/package\.json$|lock|\.yarnrc|\.npmrc|pnpm-workspace/.test(path)) return "dependency manifests or lockfiles (you can't add packages)";
  if (/(vitest|vite)\.config|vitest\.workspace|tsconfig/.test(path)) return "test or compiler config";
  return "this folder";
}

const trimSlashes = (p: string) => p.replace(/^\.?\/+/, "").replace(/\/+$/, "");
const join = (dir: string, file: string) => (dir ? `${dir}/${file}` : file);
const relativeTo = (dir: string, path: string) => (dir && path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path);
