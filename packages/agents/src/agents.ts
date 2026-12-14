import type { Clause, ClauseResult, ParsedSpec, Task } from "@specloop/core";
import type { Sandbox } from "@specloop/sandbox";
import { renderClause, renderSpec, renderTasks } from "./context.js";
import type { AgentEvents, AgentLoop, AgentResult, Budget } from "./loop.js";
import type { Toolchain } from "./toolchain.js";
import { checkTool, fileTools, finishTool } from "./tools.js";

/**
 * The project's constitution, appended to a system prompt with what the agent should do with it.
 * Empty without one, so a project without a constitution gets the same prompts as before.
 */
function constitutionSection(constitution: string | undefined, use: string[]): string {
  if (!constitution?.trim()) return "";
  return [
    "",
    "",
    "The project's constitution is below. Its rules apply to every feature in the project.",
    ...use.map((u) => `- ${u}`),
    "",
    "<constitution>",
    constitution.trim(),
    "</constitution>",
  ].join("\n");
}

export function testAgentSystem(toolchain: Toolchain, constitution?: string): string {
  const p = toolchain.prompts;
  return `You are the test author on a spec-driven team.
You write executable acceptance tests from a specification, BEFORE any implementation exists.
You will never see the implementation, and the builder will never see your tests.

Rules:
- Write one file per clause: ${toolchain.testFile("<CLAUSE-ID>")}, for example ${toolchain.testFile("US1-AS2")}.
- ${p.testNames}
- ${p.testFramework}
- Import the code under test only through the public interface defined in the plan. Do not invent other modules.
- Test observable behaviour from the Given/When/Then, not implementation details.
- Each test must fail against an empty implementation. No tests that pass trivially.
- Cover the clause precisely: not weaker, not stricter than written.
- When every clause has a test file, call finish.${constitutionSection(constitution, [
    "Follow its rules for how tests are written, unless they conflict with the rules above.",
    "Still test each clause exactly as written. A constitution rule is not a clause: don't add tests or assertions for it.",
  ])}`;
}

export function builderSystem(toolchain: Toolchain, constitution?: string): string {
  const p = toolchain.prompts;
  return `You are the builder on a spec-driven team.
You implement a feature so that it satisfies every clause of its specification.
Hidden acceptance tests, written independently from the spec, will verify your work. You cannot see them.

Rules:
- Write source code in src/ only, following the plan's public interface exactly (names, paths, signatures).
- Follow the plan's approach, and build only what the spec and plan ask for. Leave out lookup tables for inputs the spec doesn't mention, ${p.needlessChecks}, and options or exports beyond the public interface. If you think the spec needs more than the plan describes, say so in your finish summary instead of building it.
- ${p.language}
- ${p.runCheck}
- Make sure every clause ID in the spec is handled. Re-read the Given/When/Then wording carefully.
- When you receive failure feedback, fix the root cause; don't special-case the failing input.
- When the code is complete and ${p.readyWhen}, call finish.${constitutionSection(constitution, [
    "Follow its rules in the code you write.",
    "If a rule conflicts with the spec, the plan or the rules above, follow those instead and name the rule in your finish summary.",
  ])}`;
}

export interface FeatureContext {
  spec: ParsedSpec;
  plan: string;
  tasks: Task[];
  targets: Clause[];
  toolchain: Toolchain;
  /** The project's constitution, for both agents' system prompts. */
  constitution?: string;
}

export async function runTestAgent(args: {
  /** Runs the agent: the API backend or Claude Code. */
  loop: AgentLoop;
  budget: Budget;
  sandbox: Sandbox;
  ctx: FeatureContext;
  /** Errors from a previous attempt's test files that the agent must fix. */
  repair?: string;
  events?: AgentEvents;
  signal?: AbortSignal;
}): Promise<AgentResult & { missing: string[] }> {
  const { ctx, sandbox } = args;
  const prompt = args.repair
    ? [
        "Some of your test files are broken: they fail to load before any implementation is involved.",
        "Fix them. Keep each file's clause ID and intent.",
        "",
        args.repair,
        "",
        "Implementation plan (public interface):",
        ctx.plan,
      ].join("\n")
    : [
    "Write acceptance tests for these clauses:",
    ...ctx.targets.map((c) => `- ${renderClause(c)}`),
    "",
    "Full specification for context:",
    renderSpec(ctx.spec),
    "",
    "Implementation plan (defines the public interface you must import):",
    ctx.plan,
  ].join("\n");

  const result = await args.loop.run({
    budget: args.budget,
    system: testAgentSystem(ctx.toolchain, ctx.constitution),
    prompt,
    tools: [
      ...fileTools(sandbox.workspace, { read: ["tests/"], write: ["tests/"] }),
      finishTool("Call when every clause has a test file."),
    ],
    ...(args.events ? { events: args.events } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
  });

  const missing: string[] = [];
  for (const c of ctx.targets) {
    const file = ctx.toolchain.testFile(c.id);
    const ok = (await sandbox.workspace.exists(file)) && (await sandbox.workspace.read(file)).includes(c.id);
    if (!ok) missing.push(c.id);
  }
  return { ...result, missing };
}

export function feedbackFor(failed: ClauseResult[], clauses: Clause[]): string {
  const byId = new Map(clauses.map((c) => [c.id, c]));
  return failed
    .map((r) => {
      const c = byId.get(r.id);
      const head = c ? renderClause(c) : r.id;
      const why = r.status === "untested" ? "No test ran for this clause." : r.failures.slice(0, 3).join("\n---\n");
      return `### ${head}\nStatus: ${r.status}\n${why}`;
    })
    .join("\n\n");
}

export async function runBuilder(args: {
  /** Runs the agent: the API backend or Claude Code. */
  loop: AgentLoop;
  budget: Budget;
  sandbox: Sandbox;
  ctx: FeatureContext;
  iteration: number;
  feedback?: string;
  events?: AgentEvents;
  signal?: AbortSignal;
}): Promise<AgentResult> {
  const { ctx, sandbox } = args;
  const prompt =
    args.iteration === 1 || !args.feedback
      ? [
          "Implement this feature.",
          "",
          renderSpec(ctx.spec),
          "",
          "## Plan",
          ctx.plan,
          ...(ctx.tasks.length ? ["", "## Tasks", renderTasks(ctx.tasks)] : []),
        ].join("\n")
      : [
          `Attempt ${args.iteration}. The hidden acceptance tests failed for these clauses:`,
          "",
          args.feedback,
          "",
          "Your previous code is still in src/. Fix it so these clauses pass without breaking the others.",
          "",
          "Specification for reference:",
          renderSpec(ctx.spec),
          "",
          "## Plan",
          ctx.plan,
        ].join("\n");

  return args.loop.run({
    budget: args.budget,
    system: builderSystem(ctx.toolchain, ctx.constitution),
    prompt,
    tools: [
      ...fileTools(sandbox.workspace, { read: ["src/"], write: ["src/"] }),
      checkTool(sandbox, ctx.toolchain.builderChecks),
      finishTool(`Call when the implementation is complete and ${ctx.toolchain.prompts.readyWhen}.`),
    ],
    ...(args.events ? { events: args.events } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
  });
}
