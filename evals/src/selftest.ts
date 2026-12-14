/**
 * Check the eval harness end to end without paid calls: scripted models run through specloop's
 * real runFeature and the real grader, and each must score exactly as expected.
 *
 *   pnpm selftest [case filters…] [--local]
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeLoop } from "@specloop/agents";
import { DockerExecutor, LocalExecutor, type Executor } from "@specloop/sandbox";
import { EVALS_DIR, loadCases, type EvalCase } from "./cases.js";
import { checkDocs, checkQuotes } from "./constitution.js";
import { gradeRun, type Scores } from "./grade.js";
import { RunError } from "./record.js";
import { failingLLM, nullLLM, oracleLLM, referenceTestsFor, runCase, vacuousLLM } from "./run-case.js";

const args = process.argv.slice(2);
const executor: Executor = args.includes("--local")
  ? new LocalExecutor(join(EVALS_DIR, "../packages/sandbox"))
  : new DockerExecutor();
const filters = args.filter((a) => !a.startsWith("--"));
const cases = loadCases(filters.length ? filters : ["slugify", "csv", "json-patch"]);

type Expect = Partial<Scores> & { status: string };
const scenarios: { name: string; llm: (c: EvalCase) => ReturnType<typeof oracleLLM>; expect: Expect }[] = [
  {
    name: "oracle",
    llm: oracleLLM,
    expect: { status: "passed", ref_pass: 1, specloop_pass: 1, false_pass: 0, false_fail: 0, ref_acc: 1, ref_frac: 1, test_valid: 1 },
  },
  {
    name: "null",
    llm: nullLLM,
    expect: { status: "failed", ref_pass: 0, specloop_pass: 0, false_pass: 0, false_fail: 0, ref_acc: 0, ref_frac: 0, test_valid: 1 },
  },
  {
    name: "vacuous",
    llm: vacuousLLM,
    expect: { status: "passed", ref_pass: 0, specloop_pass: 1, false_pass: 1, ref_frac: 0, test_valid: 1, mutation: 0 },
  },
];

let problems = 0;

// The constitution checks on code with known answers (no sandbox needed).
{
  const docs = checkDocs({
    "src/index.ts": "/** A. */\nexport function a() {}\nexport const b = 1;\nfunction c() {}\nexport { c };\n",
    "src/index.test.ts": "export const notChecked = 1;\n",
  });
  const quotes = checkQuotes({
    "tests/US1-AS1.test.ts": "// US1-AS1: Given a limiter, When I take one, Then it succeeds\nimport { it } from \"vitest\";\n",
    "tests/US1-AS2.test.ts": "import { it } from \"vitest\";\n// US1-AS2: Given, When, Then\n",
    "tests/helpers.ts": "",
  });
  const want = { docs: { exported: 3, undocumented: ["src/index.ts › b", "src/index.ts › c"] }, quotes: { files: 2, unquoted: ["tests/US1-AS2.test.ts"] } };
  const ok = JSON.stringify({ docs, quotes }) === JSON.stringify(want);
  if (!ok) problems++;
  console.log(`${ok ? "✓" : "✗"} constitution checks${ok ? "" : `: got ${JSON.stringify({ docs, quotes })}`}`);
}

for (const c of cases) {
  for (const s of scenarios) {
    const run = await runCase(c, { llm: s.llm(c), executor });
    const { scores, details } = await gradeRun(c, { src: run.src, tests: run.tests, specloopStatus: run.specloop.status }, executor);
    const got: Record<string, unknown> = { status: run.specloop.status, ...scores };
    const wrong = Object.entries(s.expect).filter(([k, v]) => got[k] !== v);
    // The oracle's tests are the reference tests for acceptance clauses, so only mutants that also
    // break an acceptance clause's reference tests must be caught: check-cases guarantees that for all.
    if (s.name === "oracle" && scores.mutation !== 1) wrong.push(["mutation", 1]);
    const usageOk = run.usage.input_tokens > 0 && run.usage.cache_read_input_tokens > 0 && run.llmCalls > 0;
    const traceOk = run.transcript.some((t) => t.role === "tool_call") && run.transcript.some((t) => t.role === "tool_result");
    // The eval project's constitution reaches both agents' system prompts.
    const systems = run.transcript.filter((t) => t.role === "system").map((t) => t.content);
    const constitutionOk =
      c.constitution !== undefined &&
      new Set(systems.map((t) => t.split("\n")[0])).size === 2 &&
      systems.every((t) => t.endsWith(`<constitution>\n${c.constitution!.trim()}\n</constitution>`));
    if (!constitutionOk) wrong.push(["constitution", "in both agents' system prompts"]);
    if (!usageOk) wrong.push(["usage", "recorded"]);
    if (!traceOk) wrong.push(["transcript", "has tool calls and results"]);
    problems += wrong.length;
    const mark = wrong.length ? "✗" : "✓";
    console.log(
      `${mark} ${c.id.padEnd(16)} ${s.name.padEnd(8)} status=${run.specloop.status} ` +
        Object.entries(scores).map(([k, v]) => `${k}=${Number(v.toFixed(2))}`).join(" ") +
        ` calls=${run.llmCalls} turns=${run.transcript.length}`,
    );
    for (const [k, v] of wrong) console.log(`    ${k}: expected ${String(v)}, got ${String(got[k])}`);
    if (wrong.length) console.log(`    details: ${JSON.stringify(details)}`);
  }

  // An API failure must surface as a RunError carrying the usage already spent, never as a score.
  try {
    await runCase(c, { llm: failingLLM(c), executor });
    problems++;
    console.log(`✗ ${c.id.padEnd(16)} api-error  run did not throw`);
  } catch (e) {
    const ok = e instanceof RunError && e.failure_class === "api_error" && e.usage.input_tokens > 0;
    if (!ok) problems++;
    console.log(`${ok ? "✓" : "✗"} ${c.id.padEnd(16)} api-error  ${e instanceof RunError ? `${e.failure_class}, ${e.usage.input_tokens} input tokens carried` : String(e)}`);
  }
}

// The claude-code backend, through the real ClaudeCodeLoop and tool server, with a fake Claude Code
// CLI (packages/agents/test/fake-claude.mjs) in place of the real one: no model, no plan usage.
{
  const c = cases[0]!;
  const tmp = await mkdtemp(join(tmpdir(), "specloop-selftest-cc-"));
  const model = "claude-opus-5-5";
  const loopFor = async (scenario: object) => {
    const file = join(tmp, `scenario-${Math.random().toString(36).slice(2)}.json`);
    await writeFile(file, JSON.stringify(scenario));
    const fake = join(EVALS_DIR, "../packages/agents/test/fake-claude.mjs");
    return new ClaudeCodeLoop({ model, effort: "high", bin: process.execPath, binArgs: [fake], env: { FAKE_CLAUDE_SCENARIO: file } });
  };
  const usage = { result: { modelUsage: { [model]: { inputTokens: 12, outputTokens: 900, cacheReadInputTokens: 2400, cacheCreationInputTokens: 300 } } } };
  const targets = c.spec.clauses.filter((cl) => cl.kind === "acceptance");
  try {
    const oracle = await loopFor({
      byRole: {
        "test-agent": [
          { text: "Writing the tests." },
          ...targets.map((t) => ({ call: "write_file", input: { path: `tests/${t.id}.test.ts`, content: referenceTestsFor(c, t.id) } })),
          { call: "finish", input: { summary: "Tests written." } },
          usage,
        ],
        builder: [
          ...Object.entries(c.solution).map(([path, content]) => ({ call: "write_file", input: { path, content } })),
          { call: "finish", input: { summary: "Built." } },
          usage,
        ],
      },
    });
    const run = await runCase(c, { loop: oracle, executor, expectModel: model });
    const { scores } = await gradeRun(c, { src: run.src, tests: run.tests, specloopStatus: run.specloop.status }, executor);
    const wrong: string[] = [];
    if (run.backend !== "claude-code") wrong.push(`backend ${run.backend}`);
    if (run.specloop.status !== "passed" || scores.ref_pass !== 1 || scores.test_valid !== 1) wrong.push(`status ${run.specloop.status}, ref_pass ${scores.ref_pass}`);
    if (!(run.usage.cache_read_input_tokens === 4800 && run.usage.output_tokens === 1800 && run.llmCalls > 0)) wrong.push(`usage ${JSON.stringify(run.usage)}`);
    if (run.model !== model) wrong.push(`served model ${run.model}`);
    const systems = run.transcript.filter((t) => t.role === "system").map((t) => t.content);
    if (!systems.every((t) => t.endsWith(`<constitution>\n${c.constitution!.trim()}\n</constitution>`))) wrong.push("constitution");
    if (!run.transcript.some((t) => t.role === "tool_call") || !run.transcript.some((t) => t.role === "tool_result")) wrong.push("transcript");
    problems += wrong.length;
    console.log(`${wrong.length ? "✗" : "✓"} ${c.id.padEnd(16)} claude-code oracle  ${wrong.length ? wrong.join("; ") : `ref_pass=${scores.ref_pass} calls=${run.llmCalls} turns=${run.transcript.length}`}`);

    // A case that meets the Claude plan's limit is an error to resume, never a score.
    const limited = await loopFor({
      steps: [{ raw: { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000 } } }, { hang: true }],
    });
    try {
      await runCase(c, { loop: limited, executor });
      problems++;
      console.log(`✗ ${c.id.padEnd(16)} claude-code limit   run did not throw`);
    } catch (e) {
      const ok = e instanceof RunError && e.failure_class === "rate_limited";
      if (!ok) problems++;
      console.log(`${ok ? "✓" : "✗"} ${c.id.padEnd(16)} claude-code limit   ${e instanceof RunError ? e.failure_class : String(e)}`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

console.log(problems ? `\n${problems} problem(s)` : "\nharness OK");
process.exit(problems ? 1 : 0);
