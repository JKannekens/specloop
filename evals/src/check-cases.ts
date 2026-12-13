/**
 * Check the eval cases themselves, with no model calls:
 *   - the spec passes specloop's validation and every acceptance clause has reference tests
 *   - the reference solution passes every reference test (oracle)
 *   - no reference test passes without any code (null), or against a stub that exports nothing
 *   - every mutant fails the reference tests of the clause it claims to break
 *
 *   pnpm --filter @specloop/evals check-cases [case-filter…] [--docker]
 *
 * Runs locally by default: it only executes the reference code in this repo.
 */
import { join } from "node:path";
import { validate } from "@specloop/core";
import { DockerExecutor, LocalExecutor, type Executor } from "@specloop/sandbox";
import { applyMutant, EVALS_DIR, loadCases, type EvalCase } from "./cases.js";
import { runTests } from "./tests.js";

const args = process.argv.slice(2);
const executor: Executor = args.includes("--docker")
  ? new DockerExecutor()
  : new LocalExecutor(join(EVALS_DIR, "../packages/sandbox"));
const cases = loadCases(args.filter((a) => !a.startsWith("--")));

const ID_AT_START = /^(US\d+-AS\d+|FR-\d+|EC-\d+|SC-\d+)\b/;

async function check(c: EvalCase): Promise<string[]> {
  const problems: string[] = [];
  for (const i of validate(c.spec, c.tasks)) problems.push(`spec ${i.level}: ${i.message}`);

  const ids = new Set(c.spec.clauses.map((cl) => cl.id));
  const acceptance = c.spec.clauses.filter((cl) => cl.kind === "acceptance").map((cl) => cl.id);

  const oracle = await runTests(executor, { ...c.solution, ...c.referenceTests });
  if (!oracle.reported) problems.push(`oracle: no report (${oracle.output})`);
  for (const e of oracle.loadErrors) problems.push(`oracle: ${e.file} failed to load: ${e.message}`);
  for (const t of oracle.tests) {
    const id = ID_AT_START.exec(t.name)?.[1];
    if (!id) problems.push(`test name does not start with a clause ID: ${t.name}`);
    else if (!ids.has(id)) problems.push(`test names a clause the spec doesn't have: ${t.name}`);
    if (t.status !== "passed") problems.push(`oracle: ${t.name} ${t.status}: ${t.failure ?? ""}`);
  }
  const tested = new Set(oracle.tests.map((t) => ID_AT_START.exec(t.name)?.[1]));
  for (const id of acceptance) if (!tested.has(id)) problems.push(`no reference test for ${id}`);

  const nul = await runTests(executor, c.referenceTests);
  for (const t of nul.tests) if (t.status === "passed") problems.push(`null: ${t.name} passes without any code`);
  // Without src/ every file fails to load, which hides tests that would pass against an empty module
  // (for example a bare toThrow() on a function that does not exist).
  const stub = await runTests(executor, { ...c.referenceTests, "src/index.ts": "export {};\n" });
  for (const t of stub.tests) if (t.status === "passed") problems.push(`stub: ${t.name} passes against an empty module`);

  for (const m of c.mutants) {
    if (!acceptance.includes(m.breaks)) problems.push(`mutant ${m.name}: ${m.breaks} is not an acceptance clause`);
    let src: Record<string, string>;
    try {
      src = applyMutant(c.solution, m);
    } catch (e) {
      problems.push((e as Error).message);
      continue;
    }
    const run = await runTests(executor, { ...src, ...c.referenceTests });
    const hit = run.tests.filter((t) => t.name.startsWith(m.breaks) && t.status === "failed");
    if (run.reported && hit.length === 0) problems.push(`mutant ${m.name}: no ${m.breaks} reference test fails`);
  }

  const kinds = c.spec.clauses.reduce<Record<string, number>>((n, cl) => ({ ...n, [cl.kind]: (n[cl.kind] ?? 0) + 1 }), {});
  console.log(
    `${problems.length ? "✗" : "✓"} ${c.id.padEnd(22)} ${c.tier.padEnd(6)} ` +
      `${String(acceptance.length).padStart(2)} acceptance, ${Object.entries(kinds).filter(([k]) => k !== "acceptance").map(([k, v]) => `${v} ${k}`).join(", ")}; ` +
      `${oracle.tests.length} reference tests, ${c.mutants.length} mutants`,
  );
  for (const p of problems) console.log(`    ${p}`);
  return problems;
}

let failed = 0;
for (const c of cases) if ((await check(c)).length) failed++;
console.log(`\n${cases.length - failed}/${cases.length} cases OK`);
process.exit(failed ? 1 : 0);
