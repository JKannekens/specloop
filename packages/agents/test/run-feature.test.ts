import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSpec, parseTasks } from "@specloop/core";
import { LocalExecutor } from "@specloop/sandbox";
import { describe, expect, it } from "vitest";
import { demoFiles, runFeature, ScriptedLLM, slugifyDemo, toolUse, type RunEvent } from "../src/index.js";

const ex = (f: string) => readFileSync(join(__dirname, "../../../examples/002-slugify", f), "utf8");
// The sandbox package has vitest, typescript and @types/node installed: use it as the deps folder.
const executor = new LocalExecutor(join(__dirname, "../../sandbox"));

const { test: TEST, fixed: FIXED } = demoFiles;
const scripted = () => slugifyDemo();

describe("runFeature", () => {
  it("writes hidden tests, builds, gets feedback and converges", async () => {
    const llm = scripted();
    const events: RunEvent[] = [];
    const result = await runFeature({
      llm,
      executor,
      spec: parseSpec(ex("spec.md")),
      plan: ex("plan.md"),
      tasks: parseTasks(ex("tasks.md")),
      onEvent: (e) => events.push(e),
    });

    expect(result.status).toBe("passed");
    expect(result.iterations).toBe(2);
    expect(result.vacuous).toEqual(["US1-AS3"]);
    expect(result.verification!.results.map((r) => [r.id, r.status])).toEqual([
      ["US1-AS1", "passed"],
      ["US1-AS2", "passed"],
      ["US1-AS3", "passed"],
    ]);

    const verifies = events.filter((e) => e.type === "verify");
    expect(verifies.map((v) => v.type === "verify" && v.summary.passed)).toEqual([2, 3]);

    // Isolation: neither agent could cross into the other's folder.
    const denied = events.filter((e) => e.type === "tool" && !e.ok);
    expect(denied.map((e) => e.type === "tool" && [e.agent, e.name, e.path])).toEqual([
      ["test-agent", "write_file", "src/index.ts"],
      ["builder", "read_file", "tests/US1-AS1.test.ts"],
    ]);

    // The builder's prompts never contain hidden test source.
    const builderCalls = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    expect(builderCalls.every((c) => !JSON.stringify(c.messages).includes("toBe(\\\"a-b\\\")"))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "passed", iterations: 2 });
  });

  it("sends broken test files back to the test agent, not the builder", async () => {
    const spec = parseSpec(ex("spec.md"));
    spec.clauses = spec.clauses.filter((c) => c.id === "US1-AS1" || c.kind !== "acceptance");
    const good = TEST("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");');
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: good.replace("toBe(", "toBe((") })],
        [toolUse("finish", { summary: "oops" })],
        (req) => {
          const prompt = String(req.messages[0]!.content);
          if (!prompt.includes("broken") || !prompt.includes("tests/US1-AS1.test.ts")) throw new Error(prompt);
          return [toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: good }), toolUse("finish", { summary: "fixed" })];
        },
      )
      .on(/^You are the builder/, [toolUse("write_file", { path: "src/index.ts", content: FIXED }), toolUse("finish", { summary: "done" })]);
    const events: RunEvent[] = [];
    const result = await runFeature({ llm, executor, spec, plan: ex("plan.md"), onEvent: (e) => events.push(e) });
    expect(result.status).toBe("passed");
    expect(events.filter((e) => e.type === "agent-start").map((e) => e.type === "agent-start" && `${e.agent}#${e.iteration}`))
      .toEqual(["test-agent#1", "test-agent#2", "builder#1"]);
  });

  it("refuses to start when the spec has open clarifications", async () => {
    const spec = parseSpec(ex("spec.md").replace("hello-world", "[NEEDS CLARIFICATION: casing?]"));
    const result = await runFeature({ llm: new ScriptedLLM(), executor, spec, plan: "" });
    expect(result.status).toBe("blocked");
    expect(result.issues.map((i) => i.code)).toContain("needs-clarification");
  });

  it("stops with failed after max iterations", async () => {
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: TEST("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') })],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(
        /^You are the builder/,
        [toolUse("write_file", { path: "src/index.ts", content: "export const slugify = (s: string) => s;" }), toolUse("finish", { summary: "a" })],
        [toolUse("finish", { summary: "b" })],
      );
    const spec = parseSpec(ex("spec.md"));
    spec.clauses = spec.clauses.filter((c) => c.id === "US1-AS1" || c.kind !== "acceptance");
    const result = await runFeature({ llm, executor, spec, plan: ex("plan.md"), maxIterations: 2 });
    expect(result.status).toBe("failed");
    expect(result.verification!.results[0]).toMatchObject({ id: "US1-AS1", status: "failed" });
    expect(result.verification!.results[0]!.failures[0]).toContain("expected 'Hello World' to be 'hello-world'");
  });
});
