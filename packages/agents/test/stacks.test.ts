import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSpec } from "@specloop/core";
import { DockerExecutor, dockerInstaller, LocalExecutor, localInstaller, prepareDeps, type Deps } from "@specloop/sandbox";
import { afterAll, describe, expect, it } from "vitest";
import { describedToolchain, runFeature, ScriptedLLM, ToolchainDescription, toolUse, tryToolchain } from "../src/index.js";

/**
 * Small projects in several languages, each with a toolchain.json like one in a projects file.
 * They need Docker and a network, so they run in CI. To run them yourself (Docker required):
 *   SPECLOOP_DOCKER=1 pnpm --filter @specloop/agents exec vitest run test/stacks.test.ts
 * Only node-test also runs without Docker: it needs nothing but Node.
 */
const STACKS = fileURLToPath(new URL("./fixtures/stacks/", import.meta.url));
const docker = process.env.SPECLOOP_DOCKER === "1";
const LOCAL = ["node-test"];
const ACCEPTANCE_DIR = "tests/acceptance";

interface Seed {
  /** Writes the lockfile, so the repository doesn't have to keep one for each language. */
  lock?: string;
  suite: { passed: number; failed: number };
}

const temps: string[] = [];
afterAll(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "specloop-stack-"));
  temps.push(d);
  return d;
};

/** A seed project with its lockfile, its toolchain, and how to install and run it. */
async function open(stack: string) {
  const json = async (f: string) => JSON.parse(await readFile(join(STACKS, stack, f), "utf8")) as unknown;
  const seed = (await json("seed.json")) as Seed;
  const description = ToolchainDescription.parse(await json("toolchain.json"));
  const toolchain = describedToolchain(description);
  const baseDir = await temp();
  await cp(join(STACKS, stack, "project"), baseDir, { recursive: true });
  if (seed.lock) {
    const r = await dockerInstaller(description.image)(baseDir, seed.lock, 5 * 60_000);
    if (r.code !== 0) throw new Error(`${seed.lock} failed:\n${r.stdout}\n${r.stderr}`);
  }
  const baseFiles = (await readdir(baseDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(baseDir.length + 1));
  const cacheDir = await temp();
  return {
    seed,
    description,
    toolchain,
    baseDir,
    baseFiles,
    acceptanceDir: description.acceptanceDir ?? ACCEPTANCE_DIR,
    install: () =>
      prepareDeps({
        recipe: toolchain.deps,
        snapshotDir: baseDir,
        files: baseFiles,
        cacheDir,
        image: description.image,
        install: docker ? dockerInstaller(description.image) : localInstaller(),
      }),
    executor: (deps: Deps) =>
      docker
        ? new DockerExecutor({ image: description.image, linkDeps: false, readOnly: deps.paths, writable: deps.scratch, env: toolchain.env })
        : new LocalExecutor(cacheDir, toolchain.env),
  };
}

describe("described toolchains on real projects", () => {
  for (const stack of readdirSync(STACKS)) {
    it.skipIf(!docker && !LOCAL.includes(stack))(
      `${stack} passes every check`,
      async () => {
        const { seed, ...project } = await open(stack);
        const r = await tryToolchain(project);
        expect(r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
        expect(r).toMatchObject({ ok: true, samples: true, suite: seed.suite });
      },
      15 * 60_000,
    );
  }
});

const SPEC = `# Feature Specification: Clamp

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Clamp a number (Priority: P1)

A caller keeps a number within a range.

**Acceptance Scenarios**:

1. **Given** 5 with min 0 and max 3, **When** clamp is called, **Then** it returns 3
`;

it.skipIf(!docker)(
  "builds a feature in a Python project",
  async () => {
    const { toolchain, baseDir, baseFiles, acceptanceDir, install, executor } = await open("python-uv");
    const deps = await install();
    const math = await readFile(join(baseDir, "src/shop/math.py"), "utf8");
    const clamp = (body: string) => `${math}\n\ndef clamp(value: int, low: int, high: int) -> int:\n    return ${body}\n`;
    const llm = new ScriptedLLM()
      .on(
        /^You are the test author/,
        [
          toolUse("write_file", {
            path: "tests/acceptance/003-clamp/test_f003_clamp_US1_AS1.py",
            content: "from shop.math import clamp\n\n\ndef test_US1_AS1_clamps():\n    secret_input = 5\n    assert clamp(secret_input, 0, 3) == 3\n",
          }),
        ],
        [toolUse("finish", { summary: "ok" })],
      )
      .on(
        /^You are the builder/,
        [toolUse("write_file", { path: "src/shop/math.py", content: clamp("value") })],
        [toolUse("finish", { summary: "one" })],
        [toolUse("write_file", { path: "src/shop/math.py", content: clamp("max(low, min(value, high))") })],
        [toolUse("finish", { summary: "two" })],
      );
    const result = await runFeature({
      llm,
      executor: executor(deps),
      spec: parseSpec(SPEC),
      plan: "# Plan\n\n## Public interface\n\n`shop.math.clamp(value, low, high)`\n",
      project: { toolchain, baseDir, baseFiles, deps, featureId: "003-clamp", acceptanceDir },
    });
    expect(result).toMatchObject({ status: "passed", iterations: 2, vacuous: [], changes: { files: { "src/shop/math.py": expect.any(String) } } });
    const builder = JSON.stringify(llm.calls.filter((c) => /^You are the builder/.test(c.system)).map((c) => c.messages));
    expect(builder).toContain("assert 5 == 3");
    expect(builder).not.toContain("secret_input");
  },
  15 * 60_000,
);
