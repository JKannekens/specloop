import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fromJUnitXml, parseSpec, planIssues } from "@specloop/core";
import { headCommit, LocalExecutor, makePatch, snapshotCommit } from "@specloop/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectToolchain,
  ProjectLayout,
  runFeature,
  ScriptedLLM,
  toolUse,
  typescriptVitestProject,
  wrapperConfig,
  type ProjectToolchain,
  type RunEvent,
} from "../src/index.js";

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
  return { repo, baseDir, baseFiles, deps: { dir: depsDir, paths: ["node_modules"], scratch: ["node_modules/.vite", "node_modules/.vite-temp"] } };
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
    expect(l.checks).toEqual({
      typecheck: "cd 'packages/core' && npx tsc --noEmit -p .",
      test: "cd 'packages/core' && npx vitest run --reporter=dot --passWithNoTests",
    });
    expect(l.toolchain.testFile("US1-AS2")).toBe("packages/core/tests/acceptance/004-x/US1-AS2.test.ts");
    expect(layout(["package.json"], { checks: { lint: "npx eslint ." } }).checks).toEqual({ lint: "npx eslint ." });

    const project = (files: string[]) => ({ files: new Set(files), acceptanceDir: "packages/core/tests/acceptance", featureDir: "packages/core/tests/acceptance/004-x", featureId: "004-x" });
    const [inPackage] = typescriptVitestProject.testCommands(project(["package.json", "packages/core/package.json", "packages/core/vitest.config.mts"]), "acceptance");
    expect(inPackage).toMatchObject({
      run: "cd 'packages/core' && npx vitest run --config vitest.specloop.config.mjs --reporter=json --outputFile=.specloop/report.json --passWithNoTests 'tests/acceptance/004-x/'",
      report: "packages/core/.specloop/report.json",
    });
    expect(inPackage!.files!["packages/core/vitest.specloop.config.mjs"]).toContain('from "./vitest.config.mts"');
    const [atRoot] = typescriptVitestProject.testCommands(project(["package.json", "vite.config.ts"]), "all");
    expect(atRoot!.run).toBe("npx vitest run --config vitest.specloop.config.mjs --reporter=json --outputFile=.specloop/report.json --passWithNoTests");
    expect(atRoot!.files!["vitest.specloop.config.mjs"]).toContain('from "./vite.config.ts"');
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

describe("typescriptVitestProject", () => {
  it("runs in the Node version from the settings, else .nvmrc, else 22", async () => {
    const dir = await temp();
    await put(dir, { ".nvmrc": "v20.11.0\n" });
    const image = (files: string[], node: number | "auto") => typescriptVitestProject.image({ dir, files }, { node });
    expect(await image([".nvmrc"], "auto")).toBe("node:20-bookworm-slim");
    expect(await image([], "auto")).toBe("node:22-bookworm-slim");
    expect(await image([".nvmrc"], 24)).toBe("node:24-bookworm-slim");
  });
});

describe("detectToolchain", () => {
  const project = (files: Record<string, string>, acceptanceDir = "tests/acceptance") => ({ files: new Set(Object.keys(files)), read: async (p: string) => files[p]!, acceptanceDir });
  const VITEST = JSON.stringify({ devDependencies: { vitest: "^3.0.0" } });

  it("picks the toolchain that fits the project, or says why none does", async () => {
    expect((await detectToolchain(project({ "package.json": VITEST }))).toolchain).toBe(typescriptVitestProject);
    expect((await detectToolchain(project({ "pyproject.toml": "", "web/package.json": VITEST }))).problem).toBe(
      'No toolchain fits the project\'s files. specloop knows typescript-vitest (vitest in the project\'s package.json). For anything else, describe it in "toolchain" in the project\'s settings.',
    );
    const other: ProjectToolchain = { ...typescriptVitestProject, name: "other" };
    expect((await detectToolchain(project({ "package.json": VITEST }), [typescriptVitestProject, other])).problem).toMatch(/^The project's files fit more than one toolchain: typescript-vitest, other\./);
  });

  it("leaves projects with another runner alone, and finds vitest in the acceptance tests' package", async () => {
    expect((await detectToolchain(project({ "package.json": JSON.stringify({ devDependencies: { jest: "^30.0.0" } }) }))).problem).toMatch(/^No toolchain fits/);
    expect((await detectToolchain(project({ "package.json": "not json" }))).problem).toMatch(/^No toolchain fits/);
    const monorepo = { "package.json": "{}", "packages/core/package.json": VITEST };
    expect((await detectToolchain(project(monorepo, "packages/core/tests/acceptance"))).toolchain).toBe(typescriptVitestProject);
    expect((await detectToolchain(project(monorepo))).problem).toMatch(/^No toolchain fits/);
  });
});

/**
 * A toolchain that shares nothing with Node: shell scripts as tests, JUnit XML reports, separate
 * commands for the suite and the acceptance tests, and clause IDs written as identifiers.
 */
const SHELL: ProjectToolchain = {
  name: "shell",
  detect: async ({ files }) => files.has("run-tests.sh"),
  looksFor: "a run-tests.sh",
  image: async () => "busybox",
  deps: { plan: () => undefined, isManifest: () => false, folders: async () => [], scratch: () => [] },
  env: {},
  isTestFile: (p) => p.endsWith("_test.sh"),
  acceptanceFile: (p, id) => `${p.featureDir}/${id.replace("-", "_")}_test.sh`,
  testCommands: (p, only) => {
    const run = (covers: "suite" | "acceptance", dir: string) => ({
      covers,
      run: `sh run-tests.sh ${dir} > ${covers}.xml`,
      report: `${covers}.xml`,
      parse: (xml: string) => fromJUnitXml(xml, { loadError }),
    });
    const acceptance = run("acceptance", p.featureDir);
    return only === "acceptance" ? [acceptance] : [run("suite", "tests"), acceptance];
  },
  missingSource: /not found/,
  protect: [{ globs: ["/run-tests.sh"], refusal: "the test runner", summary: "run-tests.sh" }],
  defaultChecks: () => ({ test: "sh run-tests.sh tests" }),
  prompts: { testNames: "Name tests after the clause.", testFramework: "Write shell scripts.", language: "Use POSIX shell.", needlessChecks: "nothing", testImports: "by running them" },
};
const loadError = (c: { name: string; file: string; problems: { kind: string; message: string }[] }) =>
  c.problems[0]?.kind === "error" ? { file: c.file, message: c.problems[0].message } : undefined;

/** Runs each *_test.sh in a folder. A script that can't load the code (exit 127) is an <error>. */
const RUNNER = `echo '<testsuites><testsuite>'
for f in "$1"/*_test.sh; do
  echo "<testcase file='$f' name='$(basename "$f" .sh)'>"
  out=$(sh "$f" 2>&1); code=$?
  if [ $code = 127 ]; then echo "<error message='src/clamp.sh not found'/>"; elif [ $code != 0 ]; then echo "<failure message='$out'/>"; fi
  echo '</testcase>'
done
echo '</testsuite></testsuites>'
`;

describe("a toolchain for another language", () => {
  it("goes through the whole loop: baseline, red check, regression, feedback and pass", async () => {
    const baseDir = await temp();
    const files = { "run-tests.sh": RUNNER, "src/add.sh": "echo $(($1 + $2))\n", "tests/add_test.sh": '[ "$(sh src/add.sh 2 3)" = 5 ] || { echo "add is broken"; exit 1; }\n' };
    await put(baseDir, files);
    const test = (input: number, want: number) => `[ -f src/clamp.sh ] || exit 127\ngot=$(sh src/clamp.sh ${input})\n[ "$got" = ${want} ] || { echo "got $got"; exit 1; }\n`;
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [
          // The clause ID as an identifier: as in a Python function name.
          toolUse("write_file", { path: "acceptance/003-clamp/US1_AS1_test.sh", content: `# test_US1_AS1\n${test(5, 3)}` }),
          toolUse("write_file", { path: "acceptance/003-clamp/US1_AS2_test.sh", content: `# test_US1_AS2\n${test(-1, 0)}` }),
        ],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(
        /^You are the builder/,
        [
          toolUse("write_file", { path: "run-tests.sh", content: "" }),
          toolUse("write_file", { path: "tests/add_test.sh", content: "" }),
          toolUse("write_file", { path: "src/add.sh", content: "echo 0\n" }),
          toolUse("write_file", { path: "src/clamp.sh", content: "echo 3\n" }),
        ],
        [toolUse("finish", { summary: "one" })],
        [
          toolUse("write_file", { path: "src/add.sh", content: files["src/add.sh"] }),
          toolUse("write_file", { path: "src/clamp.sh", content: "if [ $1 -lt 0 ]; then echo 0; else echo 3; fi\n" }),
        ],
        [toolUse("finish", { summary: "two" })],
      );
    const events: RunEvent[] = [];
    const result = await runFeature({
      llm,
      executor: new LocalExecutor(await temp()),
      spec: parseSpec(SPEC),
      plan: PLAN,
      project: { toolchain: SHELL, baseDir, baseFiles: Object.keys(files), featureId: "003-clamp", acceptanceDir: "acceptance" },
      onEvent: (e) => events.push(e),
    });

    expect(result).toMatchObject({ status: "passed", iterations: 2, vacuous: [] });
    expect(events.find((e) => e.type === "baseline")).toMatchObject({ passed: 1, failed: 0 });
    expect(events.filter((e) => e.type === "verify")).toMatchObject([
      {
        summary: { results: [{ id: "US1-AS1", status: "passed" }, { id: "US1-AS2", status: "failed", failures: ["got 3"] }] },
        regressions: [{ name: "tests/add_test.sh > add_test", message: "add is broken" }],
      },
      { summary: { allPassed: true }, regressions: [] },
    ]);
    const builder = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    expect(builder[0]!.system).toContain("You can't change: the project's existing test files; the acceptance tests in acceptance/; run-tests.sh; .specify/");
    expect(builder[0]!.system).not.toMatch(/vitest|TypeScript|package\.json/);
    expect(JSON.stringify(builder[1]!.messages)).toContain("run-tests.sh is protected: you can't change the test runner.");
  }, 60_000);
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
