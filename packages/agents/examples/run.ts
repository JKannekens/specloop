/**
 * Run the full loop on a Spec Kit feature folder with Claude Opus.
 *
 *   ant auth login        # once (or set ANTHROPIC_API_KEY)
 *   pnpm --filter @specloop/agents example ../../examples/002-slugify
 *
 * Flags:
 *   --local         run commands on the host instead of Docker (NOT isolated, dev only)
 *   --keep          keep the build and test folders afterwards
 *   --iterations=N  max build attempts (default 4)
 *   --effort=LEVEL  low | medium | high | xhigh | max (default high)
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSpec, parseTasks } from "@specloop/core";
import { DockerExecutor, LocalExecutor } from "@specloop/sandbox";
import { ClaudeLLM, claudeCredentialSource, NO_CREDENTIALS_MESSAGE, runFeature, type ClaudeOptions, type RunEvent } from "../src/index.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}`));
const dir = args.find((a) => !a.startsWith("--"));
if (!dir) {
  console.error("Usage: example <feature-dir> [--local] [--keep] [--iterations=N] [--effort=high]");
  process.exit(2);
}
const credentials = await claudeCredentialSource();
if (!credentials) {
  console.error(NO_CREDENTIALS_MESSAGE);
  process.exit(2);
}

const read = (f: string) => readFileSync(join(dir, f), "utf8");
const spec = parseSpec(read("spec.md"), "spec.md");
const plan = existsSync(join(dir, "plan.md")) ? read("plan.md") : "";
const tasks = existsSync(join(dir, "tasks.md")) ? parseTasks(read("tasks.md"), "tasks.md") : undefined;

const local = Boolean(flag("local"));
if (local) console.warn("⚠ --local: agent commands run on this machine without isolation.\n");
const executor = local ? new LocalExecutor(resolve(import.meta.dirname, "../../sandbox")) : new DockerExecutor();
const effort = (flag("effort")?.split("=")[1] ?? "high") as ClaudeOptions["effort"];
const llm = new ClaudeLLM({ effort });

const t0 = Date.now();
const secs = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`.padStart(7);
const log = (e: RunEvent) => {
  switch (e.type) {
    case "run-start":
      return console.log(`${secs()}  ▶ ${spec.title}: ${e.targets.length} clauses, ${e.model} (${credentials}), ${e.sandbox} sandbox`);
    case "blocked":
      return e.issues.forEach((i) => console.log(`${secs()}  ✗ ${i.message}`));
    case "agent-start":
      return console.log(`${secs()}  ● ${e.agent} #${e.iteration}`);
    case "tool":
      return console.log(`${secs()}    ${e.ok ? "·" : "✗"} ${e.name}${e.path ? ` ${e.path}` : ""}`);
    case "agent-end":
      return console.log(`${secs()}  ○ ${e.agent} ${e.stop} after ${e.turns} turns: ${e.summary}`);
    case "vacuous-tests":
      return console.log(`${secs()}  ! tests that pass without any code: ${e.clauses.join(", ")}`);
    case "tests-missing":
    case "tests-broken":
      return console.log(`${secs()}  ✗ ${e.type}: ${e.clauses.join(", ")}`);
    case "verify": {
      const row = e.summary.results.map((r) => `${r.status === "passed" ? "✓" : "✗"} ${r.id}`).join("  ");
      return console.log(`${secs()}  ◆ verify #${e.iteration}: ${e.summary.passed}/${e.summary.total}  ${row}`);
    }
    case "run-end":
      return console.log(
        `${secs()}  ■ ${e.status.toUpperCase()} after ${e.iterations} iteration(s), ` +
          `${e.tokens.input.toLocaleString()} in / ${e.tokens.output.toLocaleString()} out tokens`,
      );
  }
};

const iterations = flag("iterations")?.split("=")[1];
const result = await runFeature({
  llm,
  executor,
  spec,
  plan,
  ...(tasks ? { tasks } : {}),
  ...(iterations ? { maxIterations: Number(iterations) } : {}),
  keepWorkspaces: Boolean(flag("keep")),
  onEvent: log,
});
if (result.buildDir) console.log(`\nCode:  ${result.buildDir}/src\nTests: ${result.testsDir}/tests`);
process.exit(result.status === "passed" ? 0 : 1);
