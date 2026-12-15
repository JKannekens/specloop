import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  apiLoop,
  Budget,
  EXAMPLE_TOOLCHAIN,
  FINDER_SYSTEM,
  proposeToolchain,
  ScriptedLLM,
  text,
  TOOLCHAIN_SCHEMA,
  ToolchainDescription,
  toolUse,
  type ProposeOptions,
  type ToolchainProposal,
} from "../src/index.js";

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const FILES: Record<string, string> = {
  "pyproject.toml": '[project]\nname = "shop"\n',
  "uv.lock": "version = 1\n",
  ".github/workflows/ci.yml": "run: uv sync --frozen && uv run pytest\n",
  "src/shop/math.py": "def add(a, b):\n    return a + b\n",
  "tests/unit/test_math.py": "from shop.math import add\n",
};
const GOOD = { toolchain: EXAMPLE_TOOLCHAIN, pinnedBy: "uv.lock", basedOn: [{ file: ".github/workflows/ci.yml", shows: "CI installs with uv sync --frozen" }] };
/** What a search does: an agent that ends with a proposal. */
const FINDER = /^You are the setup engineer/;

async function find(llm: ScriptedLLM, over: Partial<ProposeOptions> = {}) {
  const baseDir = await mkdtemp(join(tmpdir(), "specloop-find-"));
  temps.push(baseDir);
  for (const [p, c] of Object.entries(FILES)) {
    await mkdir(dirname(join(baseDir, p)), { recursive: true });
    await writeFile(join(baseDir, p), c);
  }
  const budget = new Budget(1_000_000);
  return { baseDir, budget, result: await proposeToolchain({ loop: apiLoop(llm), budget, baseDir, baseFiles: Object.keys(FILES), ...over }) };
}
const answers = (llm: ScriptedLLM, call: number) => JSON.stringify(llm.calls[call]!.messages.at(-1)!.content);

describe("proposeToolchain", () => {
  it("reads the project and proposes", async () => {
    const llm = new ScriptedLLM().on(FINDER, [toolUse("read_file", { path: ".github/workflows/ci.yml" }), toolUse("search", { pattern: "def " })], [toolUse("propose_toolchain", GOOD)]);
    const { result, budget } = await find(llm);
    expect(result.proposal).toEqual({ description: ToolchainDescription.parse(EXAMPLE_TOOLCHAIN), pinnedBy: "uv.lock", basedOn: GOOD.basedOn });
    expect(result.cannot).toBeUndefined();
    expect(budget.used).toBe(2400);
    const prompt = llm.calls[0]!.messages[0]!.content as string;
    expect(prompt).toContain("src/shop/ (1 file)");
    expect(prompt).toContain("Files at the root:\npyproject.toml, uv.lock");
    expect(answers(llm, 1)).toContain("uv sync --frozen");
    expect(answers(llm, 1)).toContain("src/shop/math.py:1: def add(a, b):");
  });

  it("can only read, and only inside the project", async () => {
    const outside = await mkdtemp(join(tmpdir(), "specloop-outside-"));
    temps.push(outside);
    await writeFile(join(outside, "id.txt"), "private");
    const llm = new ScriptedLLM().on(
      FINDER,
      () => [toolUse("read_file", { path: "docs/id.txt" }), toolUse("read_file", { path: "../../etc/passwd" }), toolUse("write_file", { path: "x", content: "x" }), toolUse("run_check", { check: "test" })],
      [toolUse("cannot_propose", { reason: "No." })],
    );
    // A folder symlink in the repository, as git archive would write it.
    const complete = llm.complete.bind(llm);
    let linked = false;
    const loop = apiLoop({ model: "scripted", complete: async (r) => (linked ||= (await symlink(outside, join(temps.find((t) => t.includes("specloop-find-"))!, "docs")), true), complete(r)) });
    const { result } = await find(llm, { loop });
    expect(llm.calls[0]!.tools.map((t) => t.name)).toEqual(["read_file", "list_files", "search", "propose_toolchain", "cannot_propose"]);
    expect(result.agent.toolCalls.map((c) => c.ok)).toEqual([false, false, false, false, true]);
    expect(answers(llm, 1)).not.toContain("private");
    expect(answers(llm, 1)).toContain("Unknown tool: write_file");
  });

  it("lists everything that's wrong with a proposal, and lets the agent correct it", async () => {
    const { samples: _, ...noSamples } = EXAMPLE_TOOLCHAIN;
    const llm = new ScriptedLLM().on(
      FINDER,
      [toolUse("propose_toolchain", { toolchain: { ...EXAMPLE_TOOLCHAIN, image: "Not an image", missingCode: "(" }, basedOn: [] })],
      [
        toolUse("propose_toolchain", {
          toolchain: { ...noSamples, name: "typescript-vitest", install: { ...EXAMPLE_TOOLCHAIN.install, inputs: ["pyproject.toml", "poetry.lock"] } },
          pinnedBy: "uv.lock",
          basedOn: [{ file: "README.md", shows: "x" }],
        }),
      ],
      [toolUse("propose_toolchain", { ...GOOD, pinnedBy: undefined })],
      [toolUse("propose_toolchain", GOOD)],
    );
    const { result } = await find(llm);
    expect(result.proposal?.pinnedBy).toBe("uv.lock");
    for (const s of ["toolchain.image: must be a Docker image", "toolchain.missingCode: must be a regular expression", "basedOn:"]) expect(answers(llm, 1)).toContain(s);
    for (const s of [
      'toolchain.name: \\"typescript-vitest\\" is built in',
      "toolchain.samples: needed",
      "installs from poetry.lock, which the project doesn't have",
      "pinnedBy: uv.lock must be one of the project's files and in toolchain.install.inputs",
      "basedOn: the project has no file README.md",
    ])
      expect(answers(llm, 2)).toContain(s);
    expect(answers(llm, 3)).toContain("pinnedBy: name the install input that pins the versions");
  });

  it("keeps to the acceptance folder the project's settings name", async () => {
    const at = (acceptanceDir: string) => toolUse("propose_toolchain", { ...GOOD, toolchain: { ...EXAMPLE_TOOLCHAIN, acceptanceDir } });
    const llm = new ScriptedLLM().on(FINDER, [at("tests/spec'; rm -rf")], [at("tests/other")], [at("spec")]);
    const { result } = await find(llm, { acceptanceDir: "spec" });
    expect(result.proposal?.description.acceptanceDir).toBe("spec");
    expect(llm.calls[0]!.messages[0]!.content).toContain("put acceptance tests in spec.");
    expect(answers(llm, 1)).toContain("toolchain.acceptanceDir: use only letters");
    expect(answers(llm, 2)).toContain("toolchain.acceptanceDir: the project's settings say spec");
  });

  it("repairs a proposal from the checks that failed", async () => {
    const previous: ToolchainProposal = { description: ToolchainDescription.parse(EXAMPLE_TOOLCHAIN), pinnedBy: "uv.lock", basedOn: GOOD.basedOn };
    const checks = [
      { id: "install", title: "The install works", ok: true, detail: "It left .venv." },
      { id: "suite", title: "The project's tests run", ok: false, detail: "pytest: error: unrecognized arguments: --junitxm" },
    ] as const;
    const llm = new ScriptedLLM().on(FINDER, [toolUse("propose_toolchain", GOOD)]);
    const { result } = await find(llm, { fix: { previous, checks } });
    expect(result.proposal).toBeDefined();
    const prompt = llm.calls[0]!.messages[0]!.content as string;
    expect(prompt).toContain("### The project's tests run\npytest: error: unrecognized arguments");
    expect(prompt).toContain("These passed: The install works.");
    // The previous proposal, in the form the tool takes.
    expect(prompt).toContain('"toolchain": {\n  "name": "python-pytest"');
    expect(prompt).toContain("any change has to be approved again");
  });

  it("says why there's nothing to propose, or that the agent stopped", async () => {
    const none = await find(new ScriptedLLM().on(FINDER, [toolUse("cannot_propose", { reason: " " })], [toolUse("cannot_propose", { reason: "No test runner." })]));
    expect(none.result).toMatchObject({ cannot: "No test runner.", agent: { stop: "finished" } });
    const quiet = await find(new ScriptedLLM().on(FINDER, [text("Looks like Python.")]));
    expect(quiet.result).toMatchObject({ agent: { stop: "end_turn", summary: "Looks like Python." } });
    expect(quiet.result.proposal ?? quiet.result.cannot).toBeUndefined();
  });
});

describe("what the agent is told", () => {
  it("shows an example that CI proves", async () => {
    const seed = await readFile(fileURLToPath(new URL("./fixtures/stacks/python-uv/toolchain.json", import.meta.url)), "utf8");
    expect(EXAMPLE_TOOLCHAIN).toEqual(JSON.parse(seed));
    expect(FINDER_SYSTEM).toContain(EXAMPLE_TOOLCHAIN.install.command);
  });

  it("has a schema with the fields that are checked", () => {
    type Json = { properties?: Record<string, Json>; required?: string[]; additionalProperties?: unknown };
    const inner = (t: z.ZodTypeAny): z.ZodTypeAny =>
      t instanceof z.ZodOptional || t instanceof z.ZodDefault ? inner(t._def.innerType as z.ZodTypeAny) : t instanceof z.ZodEffects ? inner(t.innerType() as z.ZodTypeAny) : t;
    const compare = (zod: z.ZodTypeAny, json: Json, at: string) => {
      const o = inner(zod);
      if (!(o instanceof z.ZodObject)) return;
      const shape = o.shape as Record<string, z.ZodTypeAny>;
      expect(Object.keys(json.properties!).sort(), at).toEqual(Object.keys(shape).sort());
      // Samples are optional in a project's settings, but not in a proposal.
      const required = Object.keys(shape).filter((k) => !shape[k]!.isOptional() || (at === "toolchain" && k === "samples"));
      expect([...(json.required ?? [])].sort(), at).toEqual(required.sort());
      expect(json.additionalProperties, at).toBe(false);
      for (const k of Object.keys(shape)) compare(shape[k]!, json.properties![k]!, `${at}.${k}`);
    };
    compare(ToolchainDescription, TOOLCHAIN_SCHEMA as Json, "toolchain");
  });
});
