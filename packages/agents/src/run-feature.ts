import {
  linkTasks,
  mapResults,
  validate,
  type ClauseKind,
  type Issue,
  type ParsedSpec,
  type ParsedTasks,
  type VerificationSummary,
  type VitestReport,
} from "@specloop/core";
import { Sandbox, type Executor } from "@specloop/sandbox";
import { feedbackFor, runBuilder, runTestAgent, type FeatureContext } from "./agents.js";
import type { LLM } from "./llm.js";
import { Budget, type AgentStop } from "./loop.js";

export type AgentName = "test-agent" | "builder";

export type RunEvent = { at: number } & (
  | { type: "run-start"; targets: string[]; model: string; sandbox: string }
  | { type: "blocked"; issues: Issue[] }
  | { type: "agent-start"; agent: AgentName; iteration: number }
  | { type: "tool"; agent: AgentName; name: string; path?: string; ok: boolean }
  | { type: "agent-end"; agent: AgentName; iteration: number; stop: AgentStop; turns: number; summary: string }
  | { type: "tests-missing"; clauses: string[] }
  | { type: "vacuous-tests"; clauses: string[] }
  | { type: "tests-broken"; clauses: string[] }
  | { type: "verify"; iteration: number; summary: VerificationSummary }
  | { type: "run-end"; status: RunStatus; iterations: number; tokens: { input: number; output: number } }
);

export type RunStatus = "passed" | "failed" | "blocked" | "tests-incomplete" | "budget-exceeded" | "agent-stopped";

export interface RunResult {
  status: RunStatus;
  iterations: number;
  verification?: VerificationSummary;
  vacuous: string[];
  issues: Issue[];
  tokens: { input: number; output: number };
  /** Folder with the final source code. Removed unless keepWorkspaces is set. */
  buildDir?: string;
  testsDir?: string;
}

export interface RunOptions {
  llm: LLM;
  executor: Executor;
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  /** Which clause kinds the hidden tests must cover. Default: acceptance scenarios. */
  targetKinds?: ClauseKind[];
  maxIterations?: number;
  /** How many times the test agent may fix test files that fail to load. Default 1. */
  maxTestRepairs?: number;
  maxTokens?: number;
  keepWorkspaces?: boolean;
  onEvent?: (e: RunEvent) => void;
}

const SEED: Record<string, string> = {
  "package.json": JSON.stringify({ name: "feature", private: true, type: "module" }, null, 2),
  "tsconfig.json": JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ["node"],
      },
      include: ["src"],
    },
    null,
    2,
  ),
};

/** Missing source is expected in the red check; any other load error means the test file itself is broken. */
const MISSING_SRC = /Cannot find module ['"][./]*src\/|Failed to load url [./]*src\/|Does the file exist\?/;

export function brokenTests(red: VerificationSummary) {
  return red.results.filter((r) => r.status === "error" && !r.failures.every((f) => MISSING_SRC.test(f)));
}

async function seed(sb: Sandbox) {
  for (const [path, content] of Object.entries(SEED)) await sb.workspace.write(path, content);
}

/** Run hidden tests against a copy of the builder's src/ in a fresh sandbox. */
async function verify(
  executor: Executor,
  build: Sandbox | undefined,
  tests: Sandbox,
  targets: { id: string }[],
): Promise<VerificationSummary> {
  const sb = await Sandbox.create(executor, "specloop-verify-");
  try {
    await seed(sb);
    if (build) await sb.workspace.copyFrom(build.workspace, (f) => f.startsWith("src/"));
    await sb.workspace.copyFrom(tests.workspace, (f) => f.startsWith("tests/"));
    const r = await sb.exec("npx vitest run tests --reporter=json --outputFile=.specloop/report.json", 180_000);
    const raw = await sb.workspace.read(".specloop/report.json").catch(() => undefined);
    if (!raw) {
      const reason = r.timedOut ? "Test run timed out" : (r.stderr || r.stdout).slice(0, 2000);
      return {
        results: targets.map((t) => ({ id: t.id, status: "error", tests: [], failures: [reason] })),
        passed: 0,
        total: targets.length,
        allPassed: false,
      };
    }
    return mapResults(JSON.parse(raw) as VitestReport, targets);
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
  const budget = new Budget(opts.maxTokens ?? 3_000_000);
  const maxIterations = opts.maxIterations ?? 4;
  const kinds = opts.targetKinds ?? ["acceptance"];
  const tokens = () => ({ input: budget.input, output: budget.output });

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
  };
  emit({ type: "run-start", targets: targets.map((t) => t.id), model: opts.llm.model, sandbox: opts.executor.kind });

  const testSb = await Sandbox.create(opts.executor, "specloop-tests-");
  const buildSb = await Sandbox.create(opts.executor, "specloop-build-");
  await seed(testSb);
  await seed(buildSb);

  const events = (agent: AgentName) => ({
    onTool: (name: string, input: Record<string, unknown>, ok: boolean) =>
      emit({ type: "tool", agent, name, ok, ...(typeof input.path === "string" ? { path: input.path } : {}) }),
  });

  const finish = async (status: RunStatus, iterations: number, extra: Partial<RunResult> = {}): Promise<RunResult> => {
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

  try {
    // 1. Hidden tests, written from the spec alone.
    emit({ type: "agent-start", agent: "test-agent", iteration: 1 });
    const t = await runTestAgent({ llm: opts.llm, budget, sandbox: testSb, ctx, events: events("test-agent") });
    emit({ type: "agent-end", agent: "test-agent", iteration: 1, stop: t.stop, turns: t.turns, summary: t.summary });
    if (t.stop === "budget") return finish("budget-exceeded", 0);
    if (t.missing.length) {
      emit({ type: "tests-missing", clauses: t.missing });
      return finish("tests-incomplete", 0);
    }

    // 2. Red check: run the tests with no src/. Every test should fail because the code is missing.
    //    A test that passes proves nothing (vacuous). A file that fails for another reason
    //    (syntax error, bad import) is the test agent's bug, so it goes back to the test agent.
    let red = await verify(opts.executor, undefined, testSb, targets);
    for (let attempt = 1; ; attempt++) {
      const broken = brokenTests(red);
      if (broken.length === 0) break;
      if (attempt > (opts.maxTestRepairs ?? 1)) {
        emit({ type: "tests-broken", clauses: broken.map((b) => b.id) });
        return finish("tests-incomplete", 0);
      }
      emit({ type: "agent-start", agent: "test-agent", iteration: attempt + 1 });
      const repair = broken.map((b) => `### tests/${b.id}.test.ts\n${b.failures.join("\n")}`).join("\n\n");
      const fix = await runTestAgent({ llm: opts.llm, budget, sandbox: testSb, ctx, repair, events: events("test-agent") });
      emit({ type: "agent-end", agent: "test-agent", iteration: attempt + 1, stop: fix.stop, turns: fix.turns, summary: fix.summary });
      if (fix.stop === "budget") return finish("budget-exceeded", 0);
      red = await verify(opts.executor, undefined, testSb, targets);
    }
    const vacuous = red.results.filter((r) => r.status === "passed").map((r) => r.id);
    if (vacuous.length) emit({ type: "vacuous-tests", clauses: vacuous });

    // 3. Build → verify → feedback.
    let feedback: string | undefined;
    let verification: VerificationSummary | undefined;
    for (let i = 1; i <= maxIterations; i++) {
      emit({ type: "agent-start", agent: "builder", iteration: i });
      const b = await runBuilder({
        llm: opts.llm,
        budget,
        sandbox: buildSb,
        ctx,
        iteration: i,
        ...(feedback ? { feedback } : {}),
        events: events("builder"),
      });
      emit({ type: "agent-end", agent: "builder", iteration: i, stop: b.stop, turns: b.turns, summary: b.summary });
      if (b.stop === "refusal") return finish("agent-stopped", i, { vacuous });

      verification = await verify(opts.executor, buildSb, testSb, targets);
      emit({ type: "verify", iteration: i, summary: verification });
      if (verification.allPassed) return finish("passed", i, { verification, vacuous });
      if (budget.exceeded) return finish("budget-exceeded", i, { verification, vacuous });

      feedback = feedbackFor(
        verification.results.filter((r) => r.status !== "passed"),
        targets,
      );
    }
    return finish("failed", maxIterations, { ...(verification ? { verification } : {}), vacuous });
  } catch (e) {
    if (!opts.keepWorkspaces) await Promise.all([testSb.dispose(), buildSb.dispose()]);
    throw e;
  }
}
