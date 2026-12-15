import {
  linkTasks,
  validate,
  type ClauseKind,
  type ClauseResult,
  type Issue,
  type ParsedSpec,
  type ParsedTasks,
  type VerificationSummary,
} from "@specloop/core";
import { Sandbox, type Executor } from "@specloop/sandbox";
import { feedbackFor, runBuilder, runTestAgent, type FeatureContext, type FeatureDoc } from "./agents.js";
import { ProjectLayout, type Baseline, type ProjectRun, type SuiteFailure } from "./project.js";
import { checkPassed } from "./tools.js";
import type { LLM } from "./llm.js";
import { apiLoop, Budget, type AgentLoop, type AgentResult, type AgentStop, type Backend, type PlanUsageInfo, type RetryInfo } from "./loop.js";
import { typescriptVitest, type AgentToolchain, type Toolchain } from "./toolchain.js";

export type AgentName = "test-agent" | "builder";

export type RunEvent = { at: number } & (
  /** `backend` is missing on runs recorded before there was a choice: they ran on the API. */
  | { type: "run-start"; targets: string[]; model: string; backend?: Backend; sandbox: string; limits: { iterations: number; tokens: number } }
  | { type: "blocked"; issues: Issue[] }
  | { type: "agent-start"; agent: AgentName; iteration: number }
  /**
   * A tool call. When `ok` is false, `refused` says whether the call broke the agent's rules
   * (true) or just went wrong, like a missing file (false). Runs recorded before the field
   * existed have neither.
   */
  | { type: "tool"; agent: AgentName; name: string; path?: string; ok: boolean; refused?: boolean; check?: string; passed?: boolean }
  /** Run token totals so far, after each model call. */
  | { type: "usage"; agent: AgentName; tokens: { input: number; output: number } }
  /** Claude Code is retrying a model request, for example after a rate limit (claude-code backend). */
  | ({ type: "retry"; agent: AgentName } & RetryInfo)
  /** The Claude subscription's usage limit, as Claude Code reports it (claude-code backend). */
  | ({ type: "plan-usage"; agent: AgentName } & PlanUsageInfo)
  /** A snapshot of tests/ or src/ went to onFiles. */
  | { type: "files"; stage: FileStage; iteration: number; paths: string[] }
  /** `listPriceUsd`: the attempt's tokens at API list prices (claude-code backend), not what was billed. */
  | { type: "agent-end"; agent: AgentName; iteration: number; stop: AgentStop; turns: number; summary: string; listPriceUsd?: number }
  | { type: "tests-missing"; clauses: string[] }
  | { type: "vacuous-tests"; clauses: string[] }
  | { type: "tests-broken"; clauses: string[] }
  /**
   * A run on existing code (`code: "project"`): the project's files at the base commit, then its
   * dependencies. The server sends these before the agents start.
   */
  | { type: "prepare"; step: "snapshot" | "dependencies"; seconds: number; commit?: string; files?: number; cached?: boolean }
  /**
   * A run on existing code: the project's own suite at the base commit. Tests that fail there
   * (`failing`, at most 50 names) don't count as regressions later.
   */
  | { type: "baseline"; passed: number; failed: number; failing: string[]; typecheck?: boolean; seconds: number }
  /**
   * `regressions` and `typecheck` are set in a run on existing code: the project's tests that
   * passed at the base commit and fail now, and whether it still typechecks.
   */
  | { type: "verify"; iteration: number; summary: VerificationSummary; regressions?: SuiteFailure[]; typecheck?: boolean }
  | { type: "run-end"; status: RunStatus; iterations: number; tokens: { input: number; output: number } }
);

/** "rate-limited": the Claude subscription's usage limit was reached (claude-code backend). */
export type RunStatus =
  | "passed"
  | "failed"
  | "blocked"
  | "tests-incomplete"
  | "budget-exceeded"
  | "agent-stopped"
  | "stopped"
  | "rate-limited";

export type FileStage = "tests" | "src";

/** The test agent's tests/ after each attempt, or the builder's src/ after each build. */
export interface FileSnapshot {
  stage: FileStage;
  iteration: number;
  files: Record<string, string>;
}

const MAX_SNAPSHOT_FILE = 256 * 1024;

export interface RunResult {
  status: RunStatus;
  iterations: number;
  verification?: VerificationSummary;
  vacuous: string[];
  issues: Issue[];
  tokens: { input: number; output: number };
  /** When status is "rate-limited": when the plan's limit resets, in epoch milliseconds, if known. */
  resetsAt?: number;
  /** Folder with the final source code. Removed unless keepWorkspaces is set. */
  buildDir?: string;
  testsDir?: string;
  /** A run on existing code: the project's tests that passed at the base commit and failed at the last verify. */
  regressions?: SuiteFailure[];
  /** A run on existing code: the builder's final change against the base commit. */
  changes?: { files: Record<string, string>; deleted: string[] };
  /** A run on existing code: the feature's acceptance tests, by path in the project. */
  acceptanceTests?: Record<string, string>;
}

/** Default budgets for a run. The eval set's published pass rates were measured with these. */
export const RUN_DEFAULTS = {
  maxIterations: 4,
  maxTokens: 3_000_000,
} as const;

/** The model to run the agents with: an LLM for specloop's own loop, or a whole AgentLoop. */
export type AgentChoice =
  | { llm: LLM; loop?: never }
  /** Runs each agent attempt, for example in Claude Code. */
  | { loop: AgentLoop; llm?: never };

export type RunOptions = AgentChoice & RunConfig;

export interface RunConfig {
  executor: Executor;
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  /**
   * The project's constitution (Spec Kit's constitution.md): rules for every feature. Both
   * agents get it in their system prompt. Without it, the prompts are the same as before.
   */
  constitution?: string;
  /** The language and test runner of a run that starts from an empty src/. Default: TypeScript with vitest. */
  toolchain?: Toolchain;
  /**
   * Build on the project's existing code instead of an empty src/ (projects phase 3). Both agents
   * start from the project's files at a commit, and verify also runs its own test suite.
   * Its language and test runner are `project.toolchain`, and `toolchain` is ignored.
   */
  project?: ProjectRun;
  /** Spec Kit's contracts and data model, for both agents after the plan. */
  docs?: FeatureDoc[];
  /** Which clause kinds the hidden tests must cover. Default: acceptance scenarios. */
  targetKinds?: ClauseKind[];
  /** Build → verify rounds before the run fails. Default RUN_DEFAULTS.maxIterations. */
  maxIterations?: number;
  /** How many times the test agent may fix test files that fail to load. Default 1. */
  maxTestRepairs?: number;
  /**
   * Token budget for the whole run: input and output, every agent and iteration.
   * Default RUN_DEFAULTS.maxTokens. Not the cap on one model response (ClaudeOptions.maxTokens).
   */
  maxTokens?: number;
  keepWorkspaces?: boolean;
  onEvent?: (e: RunEvent) => void;
  /** Receives the files after each agent attempt, for viewing after the run. */
  onFiles?: (s: FileSnapshot) => void | Promise<void>;
  /** Stops the run at the next step; an in-flight model call is aborted. Ends with status "stopped". */
  signal?: AbortSignal;
}

/**
 * Test files that failed to load for a reason other than the missing source. Missing source is
 * expected in the red check; any other load error means the test file itself is broken.
 */
export function brokenTests(red: VerificationSummary, missingSource: RegExp) {
  const onlyMissing = (r: ClauseResult) => (r.output !== undefined ? missingSource.test(r.output) : r.failures.every((f) => missingSource.test(f)));
  return red.results.filter((r) => r.status === "error" && !onlyMissing(r));
}

async function seed(sb: Sandbox, toolchain: Toolchain) {
  for (const [path, content] of Object.entries(toolchain.seed)) await sb.workspace.write(path, content);
}

/** Run hidden tests against a copy of the builder's src/ in a fresh sandbox. */
async function verify(
  executor: Executor,
  toolchain: Toolchain,
  build: Sandbox | undefined,
  tests: Sandbox,
  targets: { id: string }[],
): Promise<VerificationSummary> {
  const sb = await Sandbox.create(executor, "specloop-verify-");
  try {
    await seed(sb, toolchain);
    if (build) await sb.workspace.copyFrom(build.workspace, (f) => f.startsWith("src/"));
    await sb.workspace.copyFrom(tests.workspace, (f) => f.startsWith("tests/"));
    const r = await sb.exec(toolchain.verify.command, 180_000);
    const raw = await sb.workspace.read(toolchain.verify.reportFile).catch(() => undefined);
    if (!raw) {
      const reason = r.timedOut ? "Test run timed out" : (r.stderr || r.stdout).slice(0, 2000);
      return {
        results: targets.map((t) => ({ id: t.id, status: "error", tests: [], failures: [reason] })),
        passed: 0,
        total: targets.length,
        allPassed: false,
      };
    }
    return toolchain.verify.summarize(raw, targets);
  } finally {
    await sb.dispose();
  }
}

/**
 * The main loop: hidden tests from the spec, then build → verify → feedback until every
 * target clause passes or the iteration or token budget runs out.
 */
export async function runFeature(opts: RunOptions): Promise<RunResult> {
  const emit = (e: Omit<RunEvent, "at"> & Record<string, unknown>) =>
    opts.onEvent?.({ at: Date.now(), ...e } as RunEvent);
  const budget = new Budget(opts.maxTokens ?? RUN_DEFAULTS.maxTokens);
  const project = opts.project ? new ProjectLayout(opts.project) : undefined;
  /** For a run from an empty src/. A project brings its own files and runs its own tests. */
  const standalone = opts.toolchain ?? typescriptVitest;
  const toolchain: AgentToolchain = project?.toolchain ?? standalone;
  const maxIterations = opts.maxIterations ?? RUN_DEFAULTS.maxIterations;
  const kinds = opts.targetKinds ?? ["acceptance"];
  const tokens = () => ({ input: budget.input, output: budget.output });
  const loop = opts.loop ?? apiLoop(opts.llm);

  const issues = validate(opts.spec, opts.tasks);
  const targets = opts.spec.clauses.filter((c) => kinds.includes(c.kind));
  const blocking = issues.filter((i) => i.level === "error");
  if (blocking.length || targets.length === 0) {
    emit({ type: "blocked", issues: blocking });
    emit({ type: "run-end", status: "blocked", iterations: 0, tokens: tokens() });
    return { status: "blocked", iterations: 0, vacuous: [], issues, tokens: tokens() };
  }

  const ctx: FeatureContext = {
    spec: opts.spec,
    plan: opts.plan,
    tasks: opts.tasks ? linkTasks(opts.spec, opts.tasks) : [],
    targets,
    toolchain,
    ...(opts.constitution ? { constitution: opts.constitution } : {}),
    ...(opts.docs?.length ? { docs: opts.docs } : {}),
    ...(project ? { project } : {}),
  };
  emit({
    type: "run-start",
    targets: targets.map((t) => t.id),
    model: loop.model,
    backend: loop.backend,
    sandbox: opts.executor.kind,
    limits: { iterations: maxIterations, tokens: budget.maxTokens },
  });

  // A run on existing code: the project's suite at the base commit, before any model call.
  let baseline: Baseline | undefined;
  if (project) {
    try {
      baseline = await project.baseline(opts.executor);
    } catch (e) {
      const issues: Issue[] = [{ level: "error", code: "project-suite", message: (e as Error).message }];
      emit({ type: "blocked", issues });
      emit({ type: "run-end", status: "blocked", iterations: 0, tokens: tokens() });
      return { status: "blocked", iterations: 0, vacuous: [], issues, tokens: tokens() };
    }
    emit({
      type: "baseline",
      passed: baseline.passed.size,
      failed: baseline.failing.length,
      failing: baseline.failing.slice(0, 50),
      ...(baseline.typecheck !== undefined ? { typecheck: baseline.typecheck } : {}),
      seconds: baseline.seconds,
    });
  }

  const testSb = project ? await project.sandbox(opts.executor, "specloop-tests-", false) : await Sandbox.create(opts.executor, "specloop-tests-");
  const buildSb = project ? await project.sandbox(opts.executor, "specloop-build-", true) : await Sandbox.create(opts.executor, "specloop-build-");
  if (!project) {
    await seed(testSb, standalone);
    await seed(buildSb, standalone);
  }
  /** A run on existing code: every path the builder wrote or deleted. */
  const touched = new Set<string>();

  const events = (agent: AgentName) => ({
    onTool: (name: string, input: Record<string, unknown>, ok: boolean, output: string, refused: boolean) =>
      emit({
        type: "tool",
        agent,
        name,
        ok,
        ...(ok ? {} : { refused }),
        ...(typeof input.path === "string" ? { path: input.path } : {}),
        ...(name === "run_check" && ok && typeof input.check === "string"
          ? { check: input.check, passed: checkPassed(input.check, output) }
          : {}),
      }),
    onModelCall: () => emit({ type: "usage", agent, tokens: tokens() }),
    onRetry: (info: RetryInfo) => emit({ type: "retry", agent, ...info }),
    onPlanUsage: (info: PlanUsageInfo) => emit({ type: "plan-usage", agent, ...info }),
  });
  const agentEnd = (agent: AgentName, iteration: number, r: AgentResult) =>
    emit({
      type: "agent-end",
      agent,
      iteration,
      stop: r.stop,
      turns: r.turns,
      summary: r.summary,
      ...(r.listPriceUsd !== undefined ? { listPriceUsd: r.listPriceUsd } : {}),
    });
  const signal = opts.signal ? { signal: opts.signal } : {};
  const aborted = () => opts.signal?.aborted ?? false;

  const snapshot = async (stage: FileStage, iteration: number, sb: Sandbox) => {
    if (!opts.onFiles) return;
    const files: Record<string, string> = {};
    // On existing code, only what this run changed: the builder's files, the feature's tests.
    const paths = !project
      ? await sb.workspace.list(stage)
      : stage === "tests"
        ? await sb.workspace.list(project.featureTestsDir).catch(() => [])
        : Object.keys((await project.changes(sb.workspace, touched)).files);
    for (const p of paths) {
      const content = await sb.workspace.read(p);
      if (content.length <= MAX_SNAPSHOT_FILE) files[p] = content;
    }
    await opts.onFiles({ stage, iteration, files });
    emit({ type: "files", stage, iteration, paths: Object.keys(files) });
  };

  const resets = (r: { resetsAt?: number }) => (r.resetsAt ? { resetsAt: r.resetsAt } : {});
  const finish = async (status: RunStatus, iterations: number, extra: Partial<RunResult> = {}): Promise<RunResult> => {
    if (project) {
      // Read the result before the workspaces go.
      extra = { ...extra, acceptanceTests: await project.acceptanceTests(testSb.workspace) };
      if (touched.size) extra.changes = await project.changes(buildSb.workspace, touched);
    }
    emit({ type: "run-end", status, iterations, tokens: tokens() });
    if (!opts.keepWorkspaces) {
      await Promise.all([testSb.dispose(), buildSb.dispose()]);
    }
    return {
      status,
      iterations,
      vacuous: [],
      issues,
      tokens: tokens(),
      ...(opts.keepWorkspaces ? { buildDir: buildSb.workspace.root, testsDir: testSb.workspace.root } : {}),
      ...extra,
    };
  };

  let iteration = 0;
  let vacuous: string[] = [];
  try {
    // 1. Hidden tests, written from the spec alone.
    emit({ type: "agent-start", agent: "test-agent", iteration: 1 });
    const t = await runTestAgent({ loop, budget, sandbox: testSb, ctx, events: events("test-agent"), ...signal });
    agentEnd("test-agent", 1, t);
    if (aborted()) return finish("stopped", 0);
    await snapshot("tests", 1, testSb);
    if (t.stop === "budget") return finish("budget-exceeded", 0);
    if (t.stop === "rate-limited") return finish("rate-limited", 0, resets(t));
    if (t.missing.length) {
      emit({ type: "tests-missing", clauses: t.missing });
      return finish("tests-incomplete", 0);
    }

    // 2. Red check: run the tests with no src/. Every test should fail because the code is missing.
    //    A test that passes proves nothing (vacuous). A file that fails for another reason
    //    (syntax error, bad import) is the test agent's bug, so it goes back to the test agent.
    const redCheck = () =>
      project ? project.redCheck(opts.executor, testSb.workspace, targets) : verify(opts.executor, standalone, undefined, testSb, targets);
    let red = await redCheck();
    for (let attempt = 1; ; attempt++) {
      const broken = brokenTests(red, toolchain.missingSource);
      if (broken.length === 0) break;
      if (attempt > (opts.maxTestRepairs ?? 1)) {
        emit({ type: "tests-broken", clauses: broken.map((b) => b.id) });
        return finish("tests-incomplete", 0);
      }
      emit({ type: "agent-start", agent: "test-agent", iteration: attempt + 1 });
      const repair = broken.map((b) => `### ${toolchain.testFile(b.id)}\n${b.output ?? b.failures.join("\n")}`).join("\n\n");
      const fix = await runTestAgent({ loop, budget, sandbox: testSb, ctx, repair, events: events("test-agent"), ...signal });
      agentEnd("test-agent", attempt + 1, fix);
      if (aborted()) return finish("stopped", 0);
      await snapshot("tests", attempt + 1, testSb);
      if (fix.stop === "budget") return finish("budget-exceeded", 0);
      if (fix.stop === "rate-limited") return finish("rate-limited", 0, resets(fix));
      red = await redCheck();
    }
    vacuous = red.results.filter((r) => r.status === "passed").map((r) => r.id);
    if (vacuous.length) emit({ type: "vacuous-tests", clauses: vacuous });

    // 3. Build → verify → feedback.
    let feedback: string | undefined;
    let verification: VerificationSummary | undefined;
    let regressions: SuiteFailure[] | undefined;
    for (let i = 1; i <= maxIterations; i++) {
      if (aborted()) return finish("stopped", iteration, { vacuous });
      iteration = i;
      emit({ type: "agent-start", agent: "builder", iteration: i });
      const b = await runBuilder({
        loop,
        budget,
        sandbox: buildSb,
        ctx,
        iteration: i,
        ...(feedback ? { feedback } : {}),
        ...(project ? { touched } : {}),
        events: events("builder"),
        ...signal,
      });
      agentEnd("builder", i, b);
      if (aborted()) return finish("stopped", i, { vacuous });
      await snapshot("src", i, buildSb);
      if (b.stop === "refusal") return finish("agent-stopped", i, { vacuous });
      // The build may be half done, so it isn't verified. The last verify's results are kept.
      if (b.stop === "rate-limited") return finish("rate-limited", i, { ...(verification ? { verification } : {}), vacuous, ...resets(b) });

      if (project) {
        const v = await project.verify(opts.executor, { build: buildSb.workspace, touched, tests: testSb.workspace, targets, baseline: baseline! });
        verification = v.summary;
        regressions = v.regressions;
        const typecheck = baseline!.typecheck ? v.typecheckErrors === undefined : undefined;
        emit({ type: "verify", iteration: i, summary: verification, regressions, ...(typecheck !== undefined ? { typecheck } : {}) });
        if (verification.allPassed && !regressions.length && typecheck !== false) return finish("passed", i, { verification, vacuous, regressions });
        if (budget.exceeded) return finish("budget-exceeded", i, { verification, vacuous, regressions });
        feedback = project.feedback(feedbackFor(verification.results.filter((r) => r.status !== "passed"), targets), v);
        continue;
      }
      verification = await verify(opts.executor, standalone, buildSb, testSb, targets);
      emit({ type: "verify", iteration: i, summary: verification });
      if (verification.allPassed) return finish("passed", i, { verification, vacuous });
      if (budget.exceeded) return finish("budget-exceeded", i, { verification, vacuous });

      feedback = feedbackFor(
        verification.results.filter((r) => r.status !== "passed"),
        targets,
      );
    }
    return finish("failed", maxIterations, { ...(verification ? { verification } : {}), vacuous, ...(regressions ? { regressions } : {}) });
  } catch (e) {
    if (aborted()) return finish("stopped", iteration, { vacuous });
    if (!opts.keepWorkspaces) await Promise.all([testSb.dispose(), buildSb.dispose()]);
    throw e;
  }
}
