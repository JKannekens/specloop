import { clauseIdsIn, type Clause, type ClauseResult, type ParsedSpec, type Task } from "@specloop/core";
import type { Sandbox } from "@specloop/sandbox";
import { renderClause, renderSpec, renderTasks } from "./context.js";
import type { AgentEvents, AgentLoop, AgentResult, Budget } from "./loop.js";
import type { ProjectLayout } from "./project.js";
import type { AgentToolchain } from "./toolchain.js";
import { checkTool, fileTools, finishTool, projectFileTools } from "./tools.js";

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

export function testAgentSystem(toolchain: AgentToolchain, constitution?: string): string {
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

export function builderSystem(toolchain: AgentToolchain, constitution?: string): string {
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

/** The system prompt for the test agent in a run on a project's existing code. */
export function projectTestAgentSystem(toolchain: AgentToolchain, layout: ProjectLayout, constitution?: string): string {
  const p = toolchain.prompts;
  return `You are the test author on a spec-driven team, working in an existing codebase.
You write executable acceptance tests from a specification, BEFORE the feature is implemented.
You can read the project's code and tests as they are before the feature: nothing of this feature exists yet. You will never see the implementation, and the builder will never see your tests.

Rules:
- Write one file per clause: ${toolchain.testFile("<CLAUSE-ID>")}, for example ${toolchain.testFile("US1-AS2")}. You can only write in ${layout.featureTestsDir}/.
- ${p.testNames}
- ${p.testFramework}
- Import the code under test through the public interface defined in the plan and its contracts, and through the project's existing exports, ${layout.testImports}. Do not invent other modules.
- Test observable behaviour from the Given/When/Then, not implementation details.
- Each test must fail until the feature is implemented. No tests that pass trivially.
- Cover the clause precisely: not weaker, not stricter than written.
- Find what you need with list_files, search and read_file. Don't read the whole project.
- When every clause has a test file, call finish.${constitutionSection(constitution, [
    "Follow its rules for how tests are written, unless they conflict with the rules above.",
    "Still test each clause exactly as written. A constitution rule is not a clause: don't add tests or assertions for it.",
  ])}`;
}

/** The system prompt for the builder in a run on a project's existing code. */
export function projectBuilderSystem(toolchain: AgentToolchain, layout: ProjectLayout, constitution?: string): string {
  const p = toolchain.prompts;
  return `You are the builder on a spec-driven team, working in an existing codebase.
You implement a feature by changing the project's code, so that it satisfies every clause of its specification.
Hidden acceptance tests, written independently from the spec, will verify your work. You cannot see them. The project's own test suite runs too: every test that passed before your change must still pass.

Rules:
- Follow the plan's public interface exactly (names, paths, signatures), and change the code where the plan says.
- Follow the plan's approach, and build only what the spec and plan ask for. Leave out lookup tables for inputs the spec doesn't mention, ${p.needlessChecks}, and options or exports beyond the public interface. If you think the spec needs more than the plan describes, say so in your finish summary instead of building it.
- Fit the project: reuse its existing modules and helpers, and follow how its code is written.
- You can't change: ${layout.protectedSummary()}. You can't install packages: use only the dependencies the project already has. If the feature needs a change you can't make, say so in your finish summary.
- ${p.language}
- ${p.runCheck}
- Make sure every clause ID in the spec is handled. Re-read the Given/When/Then wording carefully.
- When you receive failure feedback, fix the root cause; don't special-case the failing input.
- Find what you need with list_files, search and read_file. Don't read the whole project.
- When the code is complete and ${p.readyWhen}, call finish.${constitutionSection(constitution, [
    "Follow its rules in the code you write.",
    "If a rule conflicts with the spec, the plan or the rules above, follow those instead and name the rule in your finish summary.",
  ])}`;
}

/** A Spec Kit document besides the plan that both agents get, such as the contracts or the data model. */
export interface FeatureDoc {
  title: string;
  content: string;
}

export interface FeatureContext {
  spec: ParsedSpec;
  plan: string;
  tasks: Task[];
  targets: Clause[];
  toolchain: AgentToolchain;
  /** The project's constitution, for both agents' system prompts. */
  constitution?: string;
  /** Spec Kit's contracts and data model, after the plan in both agents' prompts. */
  docs?: FeatureDoc[];
  /** Set when the run builds on the project's existing code. */
  project?: ProjectLayout;
}

/** The docs after the plan; nothing at all without any, so those prompts don't change. */
const renderDocs = (docs: FeatureDoc[] | undefined): string[] => (docs ?? []).flatMap((d) => ["", `## ${d.title}`, d.content.trim()]);

/** The project's folders and checks, for an agent's first prompt in a run on existing code. */
const renderProject = (ctx: FeatureContext, withChecks: boolean): string[] =>
  ctx.project
    ? [
        "",
        "## The project",
        "Folders, with their file counts:",
        ctx.project.repoMap(),
        ...(withChecks ? ["", `Checks you can run with run_check: ${Object.keys(ctx.project.checks).join(", ")}.`] : []),
      ]
    : [];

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
        ...renderDocs(ctx.docs),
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
    ...renderDocs(ctx.docs),
    ...renderProject(ctx, false),
  ].join("\n");

  const project = ctx.project;
  const result = await args.loop.run({
    budget: args.budget,
    system: project ? projectTestAgentSystem(ctx.toolchain, project, ctx.constitution) : testAgentSystem(ctx.toolchain, ctx.constitution),
    prompt,
    tools: [
      ...(project
        ? projectFileTools(sandbox.workspace, {
            refusal: (p) => project.testAgentRefusal(p),
            canDelete: false,
            writeHint: `You can only write in ${project.featureTestsDir}/.`,
          })
        : fileTools(sandbox.workspace, { read: ["tests/"], write: ["tests/"] })),
      finishTool("Call when every clause has a test file."),
    ],
    ...(args.events ? { events: args.events } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
  });

  const missing: string[] = [];
  for (const c of ctx.targets) {
    const file = ctx.toolchain.testFile(c.id);
    const source = (await sandbox.workspace.exists(file)) ? await sandbox.workspace.read(file) : "";
    // The ID as the spec writes it, or as the language has to: US1_AS2 in a function name.
    if (!source.includes(c.id) && !clauseIdsIn(source).includes(c.id)) missing.push(c.id);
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
  /** In a run on existing code: collects the paths the builder writes or deletes. */
  touched?: Set<string>;
  events?: AgentEvents;
  signal?: AbortSignal;
}): Promise<AgentResult> {
  const { ctx, sandbox } = args;
  const project = ctx.project;
  const retry = project
    ? [
        `Attempt ${args.iteration}. Your change doesn't pass yet:`,
        "",
        args.feedback,
        "",
        "Your previous changes are still in place. Fix them so every clause passes and the project's tests still pass.",
      ]
    : [
        `Attempt ${args.iteration}. The hidden acceptance tests failed for these clauses:`,
        "",
        args.feedback,
        "",
        "Your previous code is still in src/. Fix it so these clauses pass without breaking the others.",
      ];
  const prompt =
    args.iteration === 1 || !args.feedback
      ? [
          "Implement this feature.",
          "",
          renderSpec(ctx.spec),
          "",
          "## Plan",
          ctx.plan,
          ...renderDocs(ctx.docs),
          ...(ctx.tasks.length ? ["", "## Tasks", renderTasks(ctx.tasks)] : []),
          ...renderProject(ctx, true),
        ].join("\n")
      : [
          ...retry,
          "",
          "Specification for reference:",
          renderSpec(ctx.spec),
          "",
          "## Plan",
          ctx.plan,
          ...renderDocs(ctx.docs),
        ].join("\n");

  return args.loop.run({
    budget: args.budget,
    system: project ? projectBuilderSystem(ctx.toolchain, project, ctx.constitution) : builderSystem(ctx.toolchain, ctx.constitution),
    prompt,
    tools: [
      ...(project
        ? projectFileTools(sandbox.workspace, {
            refusal: (p) => project.builderRefusal(p),
            hidden: (p) => project.installed(p),
            canDelete: true,
            ...(args.touched ? { touched: args.touched } : {}),
            writeHint: "You can't change the protected files your rules list.",
          })
        : fileTools(sandbox.workspace, { read: ["src/"], write: ["src/"] })),
      checkTool(sandbox, ctx.toolchain.builderChecks),
      finishTool(`Call when the implementation is complete and ${ctx.toolchain.prompts.readyWhen}.`),
    ],
    ...(args.events ? { events: args.events } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
  });
}
