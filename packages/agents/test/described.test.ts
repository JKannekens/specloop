import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSpec } from "@specloop/core";
import { LocalExecutor, localInstaller, prepareDeps, Workspace } from "@specloop/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import {
  asIdentifier,
  describedToolchain,
  ProjectLayout,
  runFeature,
  ScriptedLLM,
  ToolchainDescription,
  toolUse,
  tryToolchain,
  type RunEvent,
} from "../src/index.js";
import { withoutTestLines } from "../src/hidden-lines.js";

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "specloop-described-"));
  temps.push(d);
  return d;
};
const put = async (root: string, files: Record<string, string>) => {
  for (const [p, c] of Object.entries(files)) {
    await mkdir(dirname(join(root, p)), { recursive: true });
    await writeFile(join(root, p), c);
  }
};

/** Plain JavaScript tested with Node's own runner: a real runner that needs nothing installed. */
const REPORTERS = "--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=";
const IMPORTS = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';
const NODE_TEST = {
  name: "node-test",
  image: "node:22-bookworm-slim",
  install: { command: "mkdir vendored && cp lock.txt vendored/", inputs: ["lock.txt"], folders: ["vendored"] },
  suite: { run: `mkdir -p .specloop && node --test ${REPORTERS}.specloop/suite.xml 'test/*.test.js'`, report: ".specloop/suite.xml" },
  acceptance: { run: `mkdir -p .specloop && node --test ${REPORTERS}.specloop/acceptance.xml {dir}/*.test.js`, report: ".specloop/acceptance.xml" },
  acceptanceDir: "acceptance",
  acceptanceFile: "{feature}_{clause}.test.js",
  testFiles: ["*.test.js"],
  protect: ["helpers/"],
  loadError: "\\.test\\.js$",
  missingCode: "ERR_MODULE_NOT_FOUND|does not provide an export named",
  prompts: { language: "JavaScript with ES modules.", testFramework: "node:test and node:assert." },
  samples: {
    passes: `${IMPORTS}import { add } from "../../src/math.js";\ntest("{clause}: adds", () => assert.equal(add(1, 1), 2));\n`,
    fails: `${IMPORTS}test("{clause}: fails", () => {\n  assert.equal(1, 2); // specloop-hidden\n});\n`,
    missingCode: `${IMPORTS}import { x } from "../../src/not-there.js";\ntest("{clause}: x", () => x());\n`,
    broken: `${IMPORTS}test("{clause}: x", () => {\n`,
  },
};
const PROJECT = {
  "package.json": '{"type":"module"}',
  "lock.txt": "1",
  "src/math.js": "export function add(a, b) {\n  return a + b;\n}\n",
  "test/math.test.js": `${IMPORTS}import { add } from "../src/math.js";\ntest("adds", () => assert.equal(add(2, 3), 5));\ntest("needs the network", () => assert.fail("no network"));\n`,
};

type Description = Omit<typeof NODE_TEST, "samples" | "loadError" | "format"> & { samples?: typeof NODE_TEST.samples; loadError?: string; format?: string };

async function attempt(change: Partial<Description> = {}, files: Record<string, string> = PROJECT) {
  const description = ToolchainDescription.parse({ ...NODE_TEST, ...change });
  const baseDir = await temp();
  await put(baseDir, files);
  const cacheDir = await temp();
  const baseFiles = Object.keys(files);
  const toolchain = describedToolchain(description);
  const install = () => prepareDeps({ recipe: toolchain.deps, snapshotDir: baseDir, files: baseFiles, cacheDir, image: description.image, install: localInstaller() });
  return { description, toolchain, baseDir, baseFiles, install, result: () => tryToolchain({ description, baseDir, baseFiles, acceptanceDir: "acceptance", install, executor: () => new LocalExecutor(cacheDir, toolchain.env) }) };
}
const failed = async (change: Partial<Description>, files?: Record<string, string>) => {
  const r = await (await attempt(change, files)).result();
  return Object.fromEntries(r.checks.filter((c) => !c.ok).map((c) => [c.id, c.detail]));
};

describe("tryToolchain", () => {
  it("proves a toolchain that works, and reports the project's own tests", async () => {
    const r = await (await attempt()).result();
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(r).toMatchObject({ ok: true, samples: true, suite: { passed: 1, failed: 1, failing: ["test needs the network"] } });
    expect(r.checks.map((c) => c.id)).toEqual(["install", "suite", "test-files", "passes", "fails", "hidden", "missingCode", "broken"]);
  });

  it.each<[string, string, Partial<Description>, RegExp]>([
    ["an install that fails", "install", { install: { ...NODE_TEST.install, command: "echo no such package; exit 1" } }, /failed:\nno such package/],
    ["an install that doesn't leave its folder", "install", { install: { ...NODE_TEST.install, command: "true" } }, /left no vendored folder/],
    ["install inputs the project doesn't have", "install", { install: { ...NODE_TEST.install, inputs: ["uv.lock"] } }, /installs from uv\.lock, which the project doesn't have/],
    ["a report in the wrong place", "suite", { suite: { ...NODE_TEST.suite, report: ".specloop/other.xml" } }, /The project's tests didn't run/],
    ["test files it doesn't know", "test-files", { testFiles: ["*_test.js"] }, /no file in the project matches testFiles/],
    ["tests that lose their clause ID", "passes", { samples: { ...NODE_TEST.samples, passes: NODE_TEST.samples.passes.replace("{clause}: ", "") } }, /isn't in the report under its clause ID, US1-AS1\. The report has: test adds/],
    ["an acceptance command that also runs the suite", "passes", { acceptance: { ...NODE_TEST.acceptance, run: `${NODE_TEST.acceptance.run} test/*.test.js` } }, /has to run only the tests in \{dir\}.*It also ran: test adds/],
    ["a command that hides failures", "fails", { acceptance: { ...NODE_TEST.acceptance, run: `${NODE_TEST.acceptance.run}; sed -i 's/failure/system-out/g' .specloop/acceptance.xml` } }, /should fail came back as passed/],
    ["a message that quotes the test in other words", "hidden", { acceptance: { ...NODE_TEST.acceptance, run: `${NODE_TEST.acceptance.run}; sed -i 's/strictly equal/specloop-hidden/g' .specloop/acceptance.xml` } }, /The builder would see a line of the test/],
    ["a pattern that misses missing code", "missingCode", { missingCode: "ModuleNotFoundError" }, /doesn't match missingCode:[^]*ERR_MODULE_NOT_FOUND/],
    ["a pattern that takes a syntax error for missing code", "broken", { missingCode: "Error" }, /syntax error matches missingCode/],
    ["no way to recognise a file that doesn't load", "broken", { loadError: undefined }, /came back as failed, not as a file that doesn't load\. Set loadError/],
  ])("rejects %s", async (_what, check, change, detail) => {
    const problems = await failed(change);
    expect(Object.keys(problems)).toContain(check);
    expect(problems[check]).toMatch(detail);
  });

  it("accepts a runner whose report leaves out files that don't load, as Go's does", async () => {
    const drop = `node -e 'const fs = require("fs"), f = ".specloop/acceptance.xml"; fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/<testcase name="[^"]*[.]test[.]js"[^]*?<.testcase>/g, ""))'`;
    const r = await (await attempt({ loadError: undefined, acceptance: { ...NODE_TEST.acceptance, run: `${NODE_TEST.acceptance.run}; code=$?; ${drop}; exit $code` } })).result();
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("accepts a project without tests, and says when samples are missing", async () => {
    const { "test/math.test.js": _, ...files } = PROJECT;
    const r = await (await attempt({ samples: undefined, suite: { ...NODE_TEST.suite, run: "true" } }, files)).result();
    expect(r).toMatchObject({ ok: true, samples: false, suite: { passed: 0, failed: 0 } });
  });
});

const SPEC = `# Feature Specification: Clamp

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Clamp a number (Priority: P1)

A caller keeps a number within a range.

**Acceptance Scenarios**:

1. **Given** 5 with min 0 and max 3, **When** clamp is called, **Then** it returns 3
2. **Given** -1 with min 0 and max 3, **When** clamp is called, **Then** it returns 0
`;

describe("a run on a described toolchain", () => {
  it("goes from a broken test to a passed run, and never shows the builder a test", async () => {
    const { toolchain, baseDir, baseFiles, install } = await attempt();
    const deps = await install();
    const file = (n: number) => `acceptance/003-clamp/f003_clamp_US1_AS${n}.test.js`;
    const test = (n: number, input: number, want: number) =>
      `${IMPORTS}import { clamp } from "../../src/math.js";\ntest("US1-AS${n}: clamps", () => {\n  const secretInput = ${input};\n  assert.equal(clamp(secretInput, 0, 3), ${want});\n});\n`;
    const add = PROJECT["src/math.js"];
    const clamp = "export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));\n";
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [toolUse("write_file", { path: file(1), content: test(1, 5, 3) }), toolUse("write_file", { path: file(2), content: `// US1-AS2\n${test(2, -1, 0).slice(0, -4)}` })],
        [toolUse("finish", { summary: "ok" })],
        [toolUse("write_file", { path: file(2), content: test(2, -1, 0) })],
        [toolUse("finish", { summary: "fixed" })],
      )
      .on(
        /^You are the builder/,
        [
          toolUse("list_files", {}),
          toolUse("write_file", { path: "vendored/lock.txt", content: "changed" }),
          toolUse("write_file", { path: "lock.txt", content: "2" }),
          toolUse("write_file", { path: "helpers/x.js", content: "" }),
          toolUse("write_file", { path: "package.json", content: "{}" }),
          toolUse("write_file", { path: "test/math.test.js", content: "" }),
          toolUse("write_file", { path: "src/math.js", content: `${add.replace("a + b", "a - b")}export const clamp = () => 3;\n` }),
        ],
        [toolUse("finish", { summary: "one" })],
        [toolUse("write_file", { path: "src/math.js", content: "export const add = ;\n" })],
        [toolUse("finish", { summary: "two" })],
        [toolUse("write_file", { path: "src/math.js", content: add + clamp })],
        [toolUse("finish", { summary: "three" })],
      );
    const events: RunEvent[] = [];
    const result = await runFeature({
      llm,
      executor: new LocalExecutor(await temp(), toolchain.env),
      spec: parseSpec(SPEC),
      plan: "# Plan\n\n## Public interface\n\n`src/math.js` exports clamp.\n",
      project: { toolchain, baseDir, baseFiles, deps, featureId: "003-clamp", acceptanceDir: "acceptance" },
      onEvent: (e) => events.push(e),
    });
    expect(result).toMatchObject({ status: "passed", iterations: 3, vacuous: [] });

    // Only the broken file goes back to the test agent, with the runner's own error.
    const repair = llm.calls.filter((c) => /^You are the test author/.test(c.system)).map((c) => JSON.stringify(c.messages)).find((m) => m.includes("Some of your test files are broken"))!;
    expect(repair).toContain(file(2));
    expect(repair).toContain("SyntaxError");
    expect(repair).not.toContain(file(1));

    const builder = llm.calls.filter((c) => /^You are the builder/.test(c.system));
    const seen = JSON.stringify(builder.map((c) => c.messages));
    expect(seen).toContain("vendored/lock.txt is in the project's installed dependencies, which you can't change.");
    expect(seen).toContain("lock.txt is protected: you can't change dependency manifests, lockfiles or test config");
    expect(seen).toContain("helpers/x.js is protected");
    expect(seen).toContain("test/math.test.js is one of the project's existing tests");
    const listing = builder[1]!.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((c) => c.type === "tool_result" && JSON.stringify(c.content).includes("src/math.js"));
    expect(JSON.stringify(listing)).not.toContain("vendored");
    expect(seen).not.toContain("secretInput");
    expect(builder[0]!.system).not.toMatch(/vitest|TypeScript|\.ts\b/);

    expect(events.filter((e) => e.type === "verify")).toMatchObject([
      { summary: { results: [{ status: "passed" }, { status: "failed", failures: [expect.stringContaining("3 !== 0")] }] }, regressions: [{ name: "test adds" }] },
      { summary: { results: [{ status: "error" }, { status: "error" }] }, regressions: [{ name: "test adds", message: expect.stringMatching(/^This test didn't run\. The end of what the suite printed:[^]*SyntaxError/) }] },
      { summary: { allPassed: true }, regressions: [] },
    ]);
    expect(JSON.stringify(events.filter((e) => e.type === "verify"))).not.toContain('"output"');
  });

  it("handles a compiler that stops everything, without quoting the test to the builder", async () => {
    // One bad file and nothing runs: the output names each file and quotes its line, as javac does.
    const compile = `bad=0; for f in $(find spec -name '*.t'); do if ! grep -q "$(sed -n 2p $f | cut -d'(' -f1)" src/code; then echo "$f:2: error: cannot find symbol"; sed -n 2p $f; bad=1; fi; done; [ $bad = 0 ] || exit 1; `;
    const report = (name: string) => `echo "<testsuite><testcase name='${name}'/></testsuite>" > out/${name}.xml`;
    const d = ToolchainDescription.parse({
      name: "compiled",
      image: "i",
      suite: { run: `${compile} mkdir -p out; ${report("old")}`, report: "out/*.xml" },
      acceptance: { run: `${compile} ${report("US1_AS1")}; ${report("US1_AS2")}`, report: "out/*.xml" },
      acceptanceFile: "{clause}.t",
      testFiles: ["*.t"],
      missingCode: "cannot find symbol",
      prompts: { language: "x", testFramework: "x" },
    });
    const baseDir = await temp();
    await put(baseDir, { "src/code": "add\n", "spec/old.t": "# old\nadd(1)\n" });
    const tests = await temp();
    await put(tests, { "spec/acceptance/003-clamp/US1_AS1.t": "# one\nclamp(5) == 3\n", "spec/acceptance/003-clamp/US1_AS2.t": "# two\nadd(-1) == 0\n" });
    const layout = new ProjectLayout({ toolchain: describedToolchain(d), baseDir, baseFiles: ["src/code", "spec/old.t"], featureId: "003-clamp", acceptanceDir: "spec/acceptance" });
    const executor = new LocalExecutor(await temp());
    const targets = [{ id: "US1-AS1" }, { id: "US1-AS2" }];

    const red = await layout.redCheck(executor, Workspace.at(tests), targets);
    expect(red.results.map((r) => [r.status, r.failures[0]])).toEqual([
      ["error", "spec/acceptance/003-clamp/US1_AS1.t:2: error: cannot find symbol\nclamp(5) == 3"],
      ["error", "This test didn't run, because another one doesn't load."],
    ]);

    const baseline = await layout.baseline(executor);
    expect([...baseline.passed]).toEqual(["old"]);
    const build = await temp();
    await put(build, { "src/code": "add\n" });
    const verify = (touched: string[]) => layout.verify(executor, { build: Workspace.at(build), touched: new Set(touched), tests: Workspace.at(tests), targets, baseline });
    // The project's own tests still run: the acceptance tests aren't there yet when they do.
    const v = await verify([]);
    expect(v.regressions).toEqual([]);
    expect(v.summary.results[0]!.failures).toEqual(["spec/acceptance/003-clamp/US1_AS1.t:2: error: cannot find symbol"]);
    expect(JSON.stringify(v)).not.toContain("clamp(5)");
    // Breaking the project's own tests so badly that they don't compile is a regression.
    await put(build, { "src/code": "clamp\n" });
    expect((await verify(["src/code"])).regressions).toEqual([{ name: "The project's test suite", message: expect.stringContaining("spec/old.t:2: error: cannot find symbol") }]);
    // Reports of the suite aren't taken for the acceptance tests'.
    await put(build, { "src/code": "add clamp\n" });
    expect(await verify(["src/code"])).toMatchObject({ summary: { allPassed: true }, regressions: [] });
  });
});

describe("ToolchainDescription", () => {
  it.each<[string, object, RegExp]>([
    ["a path outside the project", { testFiles: ["../x"] }, /inside the project/],
    ["a file name without the clause", { acceptanceFile: "test.js" }, /must contain \{clause\}/],
    ["a bad pattern", { missingCode: "(" }, /regular expression/],
    ["an unknown field", { instal: {} }, /Unrecognized key/],
    ["an image that is an option", { image: "--privileged" }, /Docker image/],
    ["a failing sample without the marker", { samples: { ...NODE_TEST.samples, fails: "x" } }, /needs "specloop-hidden"/],
  ])("refuses %s", (_what, change, message) => {
    const r = ToolchainDescription.safeParse({ ...NODE_TEST, ...change });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.message).join()).toMatch(message);
  });

  it("writes IDs as identifiers", () => {
    expect([asIdentifier("003-export-csv"), asIdentifier("US1-AS2"), asIdentifier("a.b")]).toEqual(["f003_export_csv", "US1_AS2", "a_b"]);
  });

  it("protects manifests and test config of any language, whatever the description says", () => {
    const layout = new ProjectLayout({ toolchain: describedToolchain(ToolchainDescription.parse(NODE_TEST)), baseDir: "/x", baseFiles: ["src/a.js"], featureId: "f", acceptanceDir: "acceptance" });
    for (const p of ["web/pom.xml", "conftest.py", "tests/unit/conftest.py", "go.mod", "lock.txt"]) expect(layout.builderRefusal(p), p).toMatch(/is protected/);
    expect(layout.builderRefusal("src/a.js")).toBeUndefined();
    expect(layout.builderRefusal("docs/lock.txt")).toBeUndefined();
  });

  it("reads Jest's JSON report, with the cause of a load error first", async () => {
    const t = describedToolchain(ToolchainDescription.parse({ ...NODE_TEST, format: "jest-json", missingCode: "Cannot find module" }));
    const parse = t.testCommands({ files: new Set(), acceptanceDir: "a", featureDir: "a/f", featureId: "f" }, "acceptance")[0]!.parse;
    const r = parse(
      JSON.stringify({
        testResults: [
          { name: "/work/a/f/US1_AS1.test.js", status: "passed", message: "", assertionResults: [{ fullName: "US1-AS1: ok", status: "passed", failureMessages: [] }] },
          { name: "/work/a/f/US1_AS2.test.js", status: "failed", message: "  ● Test suite failed to run\n\n    Cannot find module '../x' from 'a/f/US1_AS2.test.js'\n\n    > 1 | const x = require('../x');", assertionResults: [] },
        ],
      }),
      "",
    );
    expect(r.tests).toMatchObject([{ name: "US1-AS1: ok", status: "passed" }]);
    expect(r.loadErrors[0]!.message).toMatch(/^Cannot find module '\.\.\/x'/);
  });
});

describe("withoutTestLines", () => {
  it("drops quoted lines, and keeps the rest", () => {
    const source = "def test_US1_AS1():\n    assert clamp(5, 0, 3) == 3\n})\n";
    const message = "AssertionError: assert 5 == 3\n>       assert clamp(5, 0, 3) == 3  # x\nE       assert 5 == 3\n})";
    expect(withoutTestLines(message, [source])).toBe("AssertionError: assert 5 == 3\nE       assert 5 == 3\n})");
    expect(withoutTestLines(message, [])).toBe(message);
  });
});
