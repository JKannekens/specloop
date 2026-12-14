import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSpec, parseTasks } from "@specloop/core";
import { LocalExecutor } from "@specloop/sandbox";
import { describe, expect, it } from "vitest";
import {
  builderSystem,
  demoFiles,
  runFeature,
  ScriptedLLM,
  slugifyDemo,
  testAgentSystem,
  toolUse,
  typescriptVitest,
  type FileSnapshot,
  type RunEvent,
  type Toolchain,
} from "../src/index.js";

const ex = (f: string) => readFileSync(join(__dirname, "../../../examples/002-slugify", f), "utf8");
// The sandbox package has vitest, typescript and @types/node installed: use it as the deps folder.
const executor = new LocalExecutor(join(__dirname, "../../sandbox"));

const { test: TEST, fixed: FIXED, buggy: BUGGY } = demoFiles;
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
    expect(denied.map((e) => e.type === "tool" && [e.agent, e.name, e.path, e.refused])).toEqual([
      ["test-agent", "write_file", "src/index.ts", true],
      ["builder", "read_file", "tests/US1-AS1.test.ts", true],
    ]);
    expect(events.filter((e) => e.type === "tool" && e.ok).every((e) => !("refused" in e))).toBe(true);

    // The builder's prompts never contain hidden test source.
    const builderCalls = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    expect(builderCalls.every((c) => !JSON.stringify(c.messages).includes("toBe(\\\"a-b\\\")"))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "passed", iterations: 2 });
  });

  it("reports limits, live token totals, check results and file snapshots", async () => {
    const llm = scripted();
    const events: RunEvent[] = [];
    const snapshots: FileSnapshot[] = [];
    const result = await runFeature({
      llm,
      executor,
      spec: parseSpec(ex("spec.md")),
      plan: ex("plan.md"),
      maxIterations: 3,
      maxTokens: 50_000,
      onEvent: (e) => events.push(e),
      onFiles: (s) => void snapshots.push(s),
    });
    expect(result.status).toBe("passed");

    expect(events[0]).toMatchObject({ type: "run-start", limits: { iterations: 3, tokens: 50_000 } });

    // One usage event per model call, carrying the run's totals so far.
    const usage = events.filter((e) => e.type === "usage");
    expect(usage).toHaveLength(llm.calls.length);
    expect(usage.at(-1)).toMatchObject({ agent: "builder", tokens: result.tokens });
    expect(usage[0]).toMatchObject({ agent: "test-agent", tokens: { input: 1000, output: 200 } });

    const checks = events.filter((e) => e.type === "tool" && e.name === "run_check");
    expect(checks).toEqual([expect.objectContaining({ agent: "builder", ok: true, check: "typecheck", passed: true })]);

    expect(snapshots.map((s) => `${s.stage}#${s.iteration}`)).toEqual(["tests#1", "src#1", "src#2"]);
    expect(Object.keys(snapshots[0]!.files)).toEqual(["tests/US1-AS1.test.ts", "tests/US1-AS2.test.ts", "tests/US1-AS3.test.ts"]);
    expect(snapshots[1]!.files).toEqual({ "src/index.ts": BUGGY });
    expect(snapshots[2]!.files).toEqual({ "src/index.ts": FIXED });
    const files = events.filter((e) => e.type === "files");
    expect(files.map((e) => e.type === "files" && [e.stage, e.iteration, e.paths.length])).toEqual([
      ["tests", 1, 3],
      ["src", 1, 1],
      ["src", 2, 1],
    ]);
    // The tests snapshot is announced before the builder starts.
    const order = events.map((e) => (e.type === "files" ? `files:${e.stage}` : e.type === "agent-start" ? `start:${e.agent}` : ""));
    expect(order.indexOf("files:tests")).toBeLessThan(order.indexOf("start:builder"));
  });

  it("reports a failing check as not passed", async () => {
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: TEST("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') })],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(
        /^You are the builder/,
        [toolUse("write_file", { path: "src/index.ts", content: "export const slugify = (s: string): number => s;" }), toolUse("run_check", { check: "typecheck" })],
        [toolUse("write_file", { path: "src/index.ts", content: FIXED }), toolUse("finish", { summary: "done" })],
      );
    const spec = parseSpec(ex("spec.md"));
    spec.clauses = spec.clauses.filter((c) => c.id === "US1-AS1" || c.kind !== "acceptance");
    const events: RunEvent[] = [];
    await runFeature({ llm, executor, spec, plan: ex("plan.md"), onEvent: (e) => events.push(e) });
    const check = events.find((e) => e.type === "tool" && e.name === "run_check");
    expect(check).toMatchObject({ ok: true, check: "typecheck", passed: false });
  });

  it("stops when its signal is aborted and ignores the reply that arrives after", async () => {
    const stop = new AbortController();
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: TEST("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') })],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(/^You are the builder/, () => {
        stop.abort(); // the user presses Stop while the builder's first call is in flight
        return [toolUse("write_file", { path: "src/index.ts", content: FIXED }), toolUse("finish", { summary: "done" })];
      });
    const spec = parseSpec(ex("spec.md"));
    spec.clauses = spec.clauses.filter((c) => c.id === "US1-AS1" || c.kind !== "acceptance");
    const events: RunEvent[] = [];
    const snapshots: FileSnapshot[] = [];
    const result = await runFeature({
      llm,
      executor,
      spec,
      plan: ex("plan.md"),
      signal: stop.signal,
      onEvent: (e) => events.push(e),
      onFiles: (s) => void snapshots.push(s),
    });

    expect(result.status).toBe("stopped");
    expect(result.iterations).toBe(1);
    expect(events.some((e) => e.type === "verify")).toBe(false);
    expect(events.some((e) => e.type === "tool" && e.agent === "builder")).toBe(false);
    expect(events.find((e) => e.type === "agent-end" && e.agent === "builder")).toMatchObject({ stop: "stopped" });
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "stopped", iterations: 1 });
    expect(snapshots.map((s) => s.stage)).toEqual(["tests"]);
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

  it("uses the toolchain it is given for files, checks, verification and prompts", async () => {
    let summarized = 0;
    const toolchain: Toolchain = {
      ...typescriptVitest,
      name: "custom",
      seed: { ...typescriptVitest.seed, "marker.txt": "seeded by the custom toolchain" },
      testFile: (id) => `tests/${id}.spec.ts`,
      builderChecks: { compile: "npx tsc --noEmit -p .", marker: "cat marker.txt" },
      verify: {
        ...typescriptVitest.verify,
        summarize: (report, targets) => {
          summarized++;
          return typescriptVitest.verify.summarize(report, targets);
        },
      },
      prompts: { ...typescriptVitest.prompts, testFramework: "Use the custom framework.", readyWhen: "compiles" },
    };
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: "tests/US1-AS1.spec.ts", content: TEST("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') })],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(
        /^You are the builder/,
        [
          toolUse("write_file", { path: "src/index.ts", content: FIXED }),
          toolUse("run_check", { check: "compile" }),
          toolUse("run_check", { check: "marker" }),
        ],
        (req) => {
          const results = JSON.stringify(req.messages.at(-1));
          if (!results.includes("compile: PASSED") || !results.includes("seeded by the custom toolchain")) throw new Error(results);
          return [toolUse("finish", { summary: "done" })];
        },
      );
    const spec = parseSpec(ex("spec.md"));
    spec.clauses = spec.clauses.filter((c) => c.id === "US1-AS1" || c.kind !== "acceptance");
    const result = await runFeature({ llm, executor, spec, plan: ex("plan.md"), toolchain });

    expect(result.status).toBe("passed");
    expect(summarized).toBe(2); // the red check and one verify
    const [testAgent, builder] = [llm.calls[0]!, llm.calls.at(-1)!];
    expect(testAgent.system).toContain("tests/<CLAUSE-ID>.spec.ts, for example tests/US1-AS2.spec.ts");
    expect(testAgent.system).toContain("- Use the custom framework.");
    expect(builder.system).toContain("When the code is complete and compiles, call finish.");
    const tool = (name: string) => builder.tools.find((t) => t.name === name)!;
    expect(tool("run_check").input_schema).toMatchObject({ properties: { check: { enum: ["compile", "marker"] } } });
    expect(tool("finish").description).toBe("Call when the implementation is complete and compiles.");
  });

  it("gives both agents the project's constitution, and still no test source to the builder", async () => {
    const constitution = "# Shop Constitution\n\n### I. No runtime dependencies\nImport only node: built-ins.\n";
    const llm = scripted();
    const result = await runFeature({
      llm,
      executor,
      spec: parseSpec(ex("spec.md")),
      plan: ex("plan.md"),
      tasks: parseTasks(ex("tasks.md")),
      constitution,
    });
    expect(result.status).toBe("passed");

    const section = `<constitution>\n${constitution.trim()}\n</constitution>`;
    const testAgent = llm.calls.filter((c) => /^You are the test author/.test(c.system));
    const builder = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    expect(testAgent.length).toBeGreaterThan(0);
    expect(builder.length).toBeGreaterThan(1); // the first build and the one after feedback
    for (const c of [...testAgent, ...builder]) expect(c.system.endsWith(section)).toBe(true);
    expect(testAgent[0]!.system).toBe(testAgentSystem(typescriptVitest, constitution));
    expect(builder[0]!.system).toBe(builderSystem(typescriptVitest, constitution));
    expect(testAgent[0]!.system).toContain("A constitution rule is not a clause");
    expect(builder[0]!.system).toContain("If a rule conflicts with the spec, the plan or the rules above");
    expect(builder.every((c) => !JSON.stringify(c.messages).includes("toBe(\\\"a-b\\\")"))).toBe(true);
  });

  it("keeps the prompts unchanged without a constitution", async () => {
    const llm = scripted();
    await runFeature({ llm, executor, spec: parseSpec(ex("spec.md")), plan: ex("plan.md") });
    for (const c of llm.calls) expect(c.system).not.toContain("constitution");
    for (const blank of [undefined, "", "  \n"]) {
      expect(testAgentSystem(typescriptVitest, blank)).toBe(testAgentSystem(typescriptVitest));
      expect(builderSystem(typescriptVitest, blank)).toBe(builderSystem(typescriptVitest));
    }
    expect(testAgentSystem(typescriptVitest)).toMatch(/When every clause has a test file, call finish\.$/);
    expect(builderSystem(typescriptVitest)).toMatch(/call finish\.$/);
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
