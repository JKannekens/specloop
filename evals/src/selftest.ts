/**
 * Check the eval harness end to end without paid calls: scripted models run through specloop's
 * real runFeature and the real grader, and each must score exactly as expected.
 *
 *   pnpm selftest [case filters…] [--local]
 */
import { join } from "node:path";
import { DockerExecutor, LocalExecutor, type Executor } from "@specloop/sandbox";
import { EVALS_DIR, loadCases, type EvalCase } from "./cases.js";
import { checkDocs, checkQuotes } from "./constitution.js";
import { gradeRun, type Scores } from "./grade.js";
import { RunError } from "./record.js";
import { failingLLM, nullLLM, oracleLLM, runCase, vacuousLLM } from "./run-case.js";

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

console.log(problems ? `\n${problems} problem(s)` : "\nharness OK");
process.exit(problems ? 1 : 0);
