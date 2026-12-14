import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSpec, planIssues } from "@specloop/core";
import { headCommit, LocalExecutor, makePatch, snapshotCommit } from "@specloop/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectLayout, runFeature, ScriptedLLM, toolUse, wrapperConfig, type RunEvent } from "../src/index.js";

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "specloop-agents-project-"));
  temps.push(d);
  return d;
};
const put = async (root: string, files: Record<string, string>) => {
  for (const [p, c] of Object.entries(files)) {
    await mkdir(dirname(join(root, p)), { recursive: true });
    await writeFile(join(root, p), c);
  }
};

/** A small TypeScript project with its own vitest suite: one test that passes, and one that needs the network. */
const PROJECT = {
  "package.json": JSON.stringify({ name: "shop", private: true, type: "module" }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: true, types: ["node"] },
    include: ["src"],
  }),
  // Its include patterns don't cover tests/acceptance: verify must widen them.
  "vitest.config.ts": 'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["src/**/*.test.ts"] } });\n',
  "src/math.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
  "src/math.test.ts": 'import { expect, it } from "vitest";\nimport { add } from "./math.js";\nit("adds", () => expect(add(2, 3)).toBe(5));\nit("adds negatives", () => expect(add(-2, -3)).toBe(-5));\n',
  "src/remote.test.ts": 'import { it } from "vitest";\nit("needs the network", () => {\n  throw new Error("no network in the sandbox");\n});\n',
  "src/old.ts": "export const unused = 1;\n",
  "specs/003-clamp/spec.md": "",
  ".env": "TOKEN=secret",
};

const SPEC = `# Feature Specification: Clamp

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Clamp a number (Priority: P1)

A caller keeps a number within a range.

**Acceptance Scenarios**:

1. **Given** 5 with min 0 and max 3, **When** clamp is called, **Then** it returns 3
2. **Given** -1 with min 0 and max 3, **When** clamp is called, **Then** it returns 0
`;
const PLAN = "# Plan: Clamp\n\n## Public interface\n\n`src/math.ts` also exports `clamp(value: number, min: number, max: number): number`.\n";

const ACCEPTANCE = (id: string, input: number, want: number) =>
  `import { expect, it } from "vitest";\nimport { clamp } from "../../../src/math.js";\nit("${id}: clamps ${input}", () => expect(clamp(${input}, 0, 3)).toBe(${want}));\n`;

const CLAMP = "export function clamp(value: number, min: number, max: number): number {\n  return Math.min(max, Math.max(min, value));\n}\n";
const BROKEN_ADD = "export function add(a: number, b: number): number {\n  return a - b;\n}\n";

/** The project at its base commit, with the sandbox package's node_modules (vitest, typescript) as its dependencies. */
async function setup() {
  const repo = await temp();
  await put(repo, PROJECT);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
  const baseDir = await temp();
  const baseFiles = await snapshotCommit(repo, await headCommit(repo), baseDir);
  const depsDir = await temp();
  await symlink(join(__dirname, "../../sandbox/node_modules"), join(depsDir, "node_modules"), "dir");
  return { repo, baseDir, baseFiles, deps: { dir: depsDir, paths: ["node_modules"] } };
}

describe("runFeature on a project's existing code", () => {
  it("builds on the project, catches a regression in its own suite, and returns the change", async () => {
    const { repo, baseDir, baseFiles, deps } = await setup();
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("read_file", { path: ".env" }), toolUse("search", { pattern: "export function" }), toolUse("write_file", { path: "src/x.ts", content: "x" })],
        [
          toolUse("write_file", { path: "tests/acceptance/003-clamp/US1-AS1.test.ts", content: ACCEPTANCE("US1-AS1", 5, 3) }),
          toolUse("write_file", { path: "tests/acceptance/003-clamp/US1-AS2.test.ts", content: ACCEPTANCE("US1-AS2", -1, 0) }),
        ],
        [toolUse("finish", { summary: "Tests written." })],
      )
      .on(
        /^You are the builder/,
        // Build 1: clamp, but add is broken on the way, and protected files are refused.
        [
          toolUse("write_file", { path: "src/math.test.ts", content: "" }),
          toolUse("write_file", { path: "package.json", content: "{}" }),
          toolUse("read_file", { path: "tests/acceptance/003-clamp/US1-AS1.test.ts" }),
          toolUse("write_file", { path: "src/math.ts", content: BROKEN_ADD + CLAMP }),
        ],
        [toolUse("finish", { summary: "Added clamp." })],
        // Build 2: the regression fixed, and an unused file removed.
        [toolUse("write_file", { path: "src/math.ts", content: PROJECT["src/math.ts"] + CLAMP }), toolUse("delete_file", { path: "src/old.ts" })],
        [toolUse("finish", { summary: "Fixed add." })],
      );

    const events: RunEvent[] = [];
    const result = await runFeature({
      llm,
      executor: new LocalExecutor(join(__dirname, "../../sandbox")),
      spec: parseSpec(SPEC),
      plan: PLAN,
      project: { baseDir, baseFiles, deps, featureId: "003-clamp", acceptanceDir: "tests/acceptance", specsDir: "specs" },
      onEvent: (e) => events.push(e),
    });

    expect(result.status).toBe("passed");
    expect(result.iterations).toBe(2);

    // The suite at the base commit: the network test fails there, so it never counts.
    expect(events.find((e) => e.type === "baseline")).toMatchObject({ passed: 2, failed: 1, failing: ["src/remote.test.ts > needs the network"], typecheck: true });

    // Build 1 passed both clauses but broke add: a regression, so the run went on.
    const verifies = events.filter((e) => e.type === "verify");
    expect(verifies[0]).toMatchObject({ summary: { allPassed: true }, typecheck: true, regressions: [{ name: "src/math.test.ts > adds" }, { name: "src/math.test.ts > adds negatives" }] });
    expect(verifies[1]).toMatchObject({ summary: { allPassed: true }, regressions: [], typecheck: true });

    // The second build's prompt carried the regression, never acceptance test source.
    const builderCalls = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    const retry = builderCalls.find((c) => JSON.stringify(c.messages).includes("Attempt 2"));
    expect(JSON.stringify(retry?.messages)).toContain("src/math.test.ts > adds");
    expect(builderCalls.every((c) => !JSON.stringify(c.messages).includes("toBe(3)"))).toBe(true);
    expect(builderCalls[0]!.system).toMatch(/^You are the builder on a spec-driven team, working in an existing codebase\./);

    // Refused: the test agent outside its folder; the builder on an existing test and package.json.
    const refused = events.filter((e) => e.type === "tool" && e.refused).map((e) => e.type === "tool" && [e.agent, e.name, e.path]);
    expect(refused).toEqual([
      ["test-agent", "write_file", "src/x.ts"],
      ["builder", "write_file", "src/math.test.ts"],
      ["builder", "write_file", "package.json"],
    ]);
    // Secrets aren't in the snapshot, and the builder can't see the acceptance tests.
    const missing = events.filter((e) => e.type === "tool" && !e.ok && !e.refused).map((e) => e.type === "tool" && e.path);
    expect(missing).toEqual([".env", "tests/acceptance/003-clamp/US1-AS1.test.ts"]);

    // The change, and a patch that applies to the repository at the base commit.
    expect(result.changes).toEqual({ files: { "src/math.ts": PROJECT["src/math.ts"] + CLAMP }, deleted: ["src/old.ts"] });
    expect(Object.keys(result.acceptanceTests ?? {})).toEqual(["tests/acceptance/003-clamp/US1-AS1.test.ts", "tests/acceptance/003-clamp/US1-AS2.test.ts"]);
    const patch = await makePatch(baseDir, { ...result.changes!.files, ...result.acceptanceTests }, result.changes!.deleted);
    execFileSync("git", ["apply", "--check", "-"], { cwd: repo, input: patch });
  }, 120_000);

  it("blocks before any model call when the project's suite can't run", async () => {
    const { baseDir, baseFiles } = await setup();
    const llm = new ScriptedLLM();
    const result = await runFeature({
      llm,
      // No dependencies at all: there's no vitest to run.
      executor: new LocalExecutor(await temp()),
      spec: parseSpec(SPEC),
      plan: PLAN,
      project: { baseDir, baseFiles, featureId: "003-clamp", acceptanceDir: "tests/acceptance", suiteTimeoutMs: 60_000 },
    });
    expect(result.status).toBe("blocked");
    expect(result.issues[0]).toMatchObject({ code: "project-suite", message: expect.stringMatching(/^The project's tests didn't run/) });
    expect(llm.calls).toHaveLength(0);
  }, 90_000);
});

describe("ProjectLayout", () => {
  const layout = (files: string[], extra: Partial<ConstructorParameters<typeof ProjectLayout>[0]> = {}) =>
    new ProjectLayout({ baseDir: "/nowhere", baseFiles: files, featureId: "004-x", acceptanceDir: "packages/core/tests/acceptance", specsDir: "specs", ...extra });

  it("runs vitest in the package the acceptance tests are in, with its config and checks", () => {
    const l = layout(["package.json", "packages/core/package.json", "packages/core/tsconfig.json", "packages/core/vitest.config.mts"]);
    expect(l.vitestRoot).toBe("packages/core");
    expect(l.vitestConfig).toBe("vitest.config.mts");
    expect(l.checks).toEqual({
      typecheck: "cd 'packages/core' && npx tsc --noEmit -p .",
      test: "cd 'packages/core' && npx vitest run --reporter=dot --passWithNoTests",
    });
    expect(l.toolchain.testFile("US1-AS2")).toBe("packages/core/tests/acceptance/004-x/US1-AS2.test.ts");
    expect(layout(["package.json"], { checks: { lint: "npx eslint ." } }).checks).toEqual({ lint: "npx eslint ." });
  });

  it("protects tests, manifests, config, specs and acceptance tests from the builder", () => {
    const l = layout(["src/a.ts", "src/a.test.ts", "src/__tests__/b.ts"], { protect: ["src/generated/"] });
    for (const p of [
      "src/a.test.ts",
      "src/__tests__/b.ts",
      "package.json",
      "packages/web/package.json",
      "pnpm-lock.yaml",
      "tsconfig.build.json",
      "vitest.config.ts",
      ".github/workflows/ci.yml",
      "specs/004-x/spec.md",
      "packages/core/tests/acceptance/001-old/US1-AS1.test.ts",
      "src/generated/api.ts",
      ".specloop/report.json",
      "vitest.specloop.config.mjs",
    ]) {
      expect([p, l.builderRefusal(p)]).toEqual([p, expect.any(String)]);
    }
    for (const p of ["src/a.ts", "src/new.ts", "src/new.test.ts", "docs/readme.md"]) expect([p, l.builderRefusal(p)]).toEqual([p, undefined]);
    expect(l.testAgentRefusal("packages/core/tests/acceptance/004-x/US1-AS1.test.ts")).toBeUndefined();
    expect(l.testAgentRefusal("src/a.ts")).toMatch(/only write in packages\/core\/tests\/acceptance\/004-x\//);
  });

  it("maps the repository two folders deep", () => {
    expect(layout(["README.md", "src/a.ts", "src/api/b.ts", "src/api/deep/c.ts"]).repoMap()).toBe(". (1 file)\nsrc/ (1 file)\nsrc/api/ (2 files)");
  });

  it("writes a vitest config that extends the project's and adds the acceptance tests", () => {
    const c = wrapperConfig("vitest.config.ts", "tests/acceptance/004-x");
    expect(c).toContain('import * as project from "./vitest.config.ts";');
    expect(c).toContain('"tests/acceptance/004-x/**/*.test.ts"');
    expect(wrapperConfig(undefined, "t")).toContain("const loaded = {};");
  });
});

describe("planIssues", () => {
  it("warns about template text and a missing public interface", () => {
    expect(planIssues("# Plan\n\n## Public interface\n- f()", { hasContracts: false })).toEqual([]);
    expect(planIssues("# Plan\n\n## Approach", { hasContracts: true })).toEqual([]);
    expect(planIssues("# Plan\n<!-- ACTION REQUIRED: fill in -->\n## Approach", { hasContracts: false }).map((i) => i.code)).toEqual([
      "plan-template-text",
      "no-public-interface",
    ]);
  });
});
