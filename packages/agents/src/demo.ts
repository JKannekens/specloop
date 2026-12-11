import { ScriptedLLM, text, toolUse } from "./scripted.js";

/**
 * A scripted run of examples/002-slugify that exercises every path a dashboard needs to show:
 * blocked tool calls, a vacuous test, a failed first build, feedback and a passing second build.
 * Runs real vitest in the sandbox; only the model is scripted.
 */
export const demoFiles = {
  test: (id: string, body: string, imports = 'import { slugify } from "../src/index.js";\n') =>
    `import { it, expect } from "vitest";\n${imports}it("${id}: behaves as specified", () => {\n${body}\n});\n`,
  buggy: `export function slugify(input: string): string {
  return input.toLowerCase().replace(/ /g, "-");
}
`,
  fixed: `export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
`,
};

export function slugifyDemo(delayMs = 0): ScriptedLLM {
  const { test, buggy, fixed } = demoFiles;
  return new ScriptedLLM(delayMs)
    .on(
      /^You are the test author/,
      [
        text("Writing one test file per clause."),
        toolUse("write_file", { path: "tests/US1-AS1.test.ts", content: test("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') }),
        toolUse("write_file", { path: "tests/US1-AS2.test.ts", content: test("US1-AS2", 'expect(slugify("a  --  b!")).toBe("a-b");') }),
        // Deliberately vacuous: never touches slugify, so the red check must flag it.
        toolUse("write_file", { path: "tests/US1-AS3.test.ts", content: test("US1-AS3", 'expect("").toBe("");', "") }),
        // Scope check: the test agent may not write source code.
        toolUse("write_file", { path: "src/index.ts", content: "cheat" }),
      ],
      [toolUse("finish", { summary: "Tests written for US1-AS1..3." })],
    )
    .on(
      /^You are the builder/,
      // Iteration 1: try to peek at hidden tests (denied), write a naive version, typecheck, finish.
      [toolUse("read_file", { path: "tests/US1-AS1.test.ts" }), toolUse("write_file", { path: "src/index.ts", content: buggy })],
      [toolUse("run_check", { check: "typecheck" })],
      (req) => {
        const last = JSON.stringify(req.messages.at(-1));
        if (!last.includes("typecheck: PASSED")) throw new Error(`typecheck did not pass: ${last}`);
        return [toolUse("finish", { summary: "Naive implementation." })];
      },
      // Iteration 2: receives feedback, fixes the root cause.
      (req) => {
        const prompt = String(req.messages[0]!.content);
        if (!prompt.includes("US1-AS2") || prompt.includes("### US1-AS1")) throw new Error(`unexpected feedback: ${prompt}`);
        return [toolUse("write_file", { path: "src/index.ts", content: fixed })];
      },
      [toolUse("finish", { summary: "Collapse runs of separators and trim dashes." })],
    );
}
