import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProjects, PACKAGE_DEFAULTS, ProjectConfigError, type LoadOptions } from "../src/projects.js";

const repo = join(__dirname, "../../..");

let dir: string;
let opts: LoadOptions;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-projects-"));
  await mkdir(join(dir, "shop", "specs"), { recursive: true });
  opts = { file: join(dir, "projects.json"), fallbackFeaturesDir: join(repo, "examples"), baseDir: dir, defaults: PACKAGE_DEFAULTS };
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const write = (projects: unknown) => writeFile(opts.file, JSON.stringify({ projects }));

describe("loadProjects", () => {
  it("without a projects file, serves SPECLOOP_FEATURES_DIR as the examples project", () => {
    const [p, ...rest] = loadProjects(opts);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ id: "examples", root: join(repo, "examples"), specsDir: ".", settings: PACKAGE_DEFAULTS });
    expect(p!.features.ids()).toEqual(["002-slugify"]);
  });

  it("resolves relative roots against the base folder and fills in defaults", async () => {
    await write([{ id: "shop", root: "shop", settings: { maxIterations: 6, effort: "xhigh" } }]);
    const [p] = loadProjects({ ...opts, fromEnv: { tokenBudget: 500_000, maxIterations: 2 } });
    expect(p).toMatchObject({ id: "shop", name: "shop", root: join(dir, "shop"), specsDir: "specs" });
    expect(p!.settings).toEqual({ ...PACKAGE_DEFAULTS, tokenBudget: 500_000, maxIterations: 6, effort: "xhigh" });
    // The project beats the environment, which beats the package default.
    expect(p!.sources).toEqual({
      toolchain: "default",
      backend: "default",
      model: "default",
      effort: "project",
      maxIterations: "project",
      tokenBudget: "env",
      code: "default",
      acceptanceDir: "default",
      checks: "default",
      exclude: "default",
      protect: "default",
      node: "default",
      suiteTimeoutSec: "default",
    });
  });

  it("checks the settings for runs on existing code", async () => {
    await write([{ id: "shop", root: "shop", settings: { code: "project" } }]);
    // The temp folder isn't a git repository.
    expect(() => loadProjects(opts)).toThrow(/code "project" needs root to be in a git repository/);
    for (const settings of [{ acceptanceDir: "../outside" }, { acceptanceDir: "/abs" }, { checks: { "Bad Name": "x" } }, { node: 12 }, { code: "nope" }]) {
      await write([{ id: "shop", root: "shop", settings }]);
      expect(() => loadProjects(opts), JSON.stringify(settings)).toThrow(/settings/);
    }
  });

  it("picks the toolchain from the files by default on existing code, and never from an empty src/", async () => {
    execFileSync("git", ["init", "-q"], { cwd: join(dir, "shop") });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: join(dir, "shop") });
    const toolchain = async (settings: object) => {
      await write([{ id: "shop", root: "shop", settings }]);
      const [p] = loadProjects(opts);
      return [p!.settings.toolchain, p!.sources.toolchain];
    };
    expect(await toolchain({ code: "project" })).toEqual(["auto", "default"]);
    expect(await toolchain({ code: "project", toolchain: "typescript-vitest" })).toEqual(["typescript-vitest", "project"]);
    expect(await toolchain({})).toEqual(["typescript-vitest", "default"]);
    await expect(toolchain({ toolchain: "auto" })).rejects.toThrow(/toolchain "auto" needs code "project"/);
    await expect(toolchain({ code: "project", toolchain: "cobol" })).rejects.toThrow(/unknown toolchain "cobol" \(known: auto, typescript-vitest\)/);
  });

  it("takes a toolchain the project describes, and says which field is wrong", async () => {
    execFileSync("git", ["init", "-q"], { cwd: join(dir, "shop") });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: join(dir, "shop") });
    const run = { run: "go test ./...", report: "out.xml" };
    const toolchain = { name: "go", image: "golang:1.23", suite: run, acceptance: run, acceptanceFile: "{clause}/a_test.go", testFiles: ["*_test.go"], missingCode: "undefined: ", prompts: { language: "Go.", testFramework: "testing." } };
    const load = async (settings: object) => {
      await write([{ id: "shop", root: "shop", settings }]);
      return loadProjects(opts)[0]!;
    };
    const p = await load({ code: "project", toolchain });
    expect([p.settings.toolchain, p.sources.toolchain, p.settings.acceptanceDir, p.sources.acceptanceDir]).toEqual(["go", "project", "tests/acceptance", "default"]);
    expect(p.described).toMatchObject({ image: "golang:1.23", format: "junit-xml", env: {}, checks: {} });
    // The project's own setting wins over the toolchain's folder.
    const inSrc = { ...toolchain, acceptanceDir: "src/acceptance" };
    expect((await load({ code: "project", toolchain: inSrc })).settings.acceptanceDir).toBe("src/acceptance");
    expect((await load({ code: "project", toolchain: inSrc, acceptanceDir: "spec" })).settings.acceptanceDir).toBe("spec");

    await expect(load({ toolchain })).rejects.toThrow(/a toolchain description needs code "project"/);
    const { missingCode: _, ...incomplete } = toolchain;
    await expect(load({ code: "project", toolchain: { ...incomplete, testFiles: [] } })).rejects.toThrow(/settings\.toolchain\.testFiles: [^\n]+\n\s+settings\.toolchain\.missingCode: Required/);
    await expect(load({ code: "project", toolchain: { ...toolchain, name: "typescript-vitest" } })).rejects.toThrow(/settings\.toolchain\.name: "typescript-vitest" is built in/);
    await expect(load({ code: "project", toolchain: { ...toolchain, acceptanceDir: "a b'; rm" } })).rejects.toThrow(/settings\.toolchain\.acceptanceDir/);
  });

  it("runs projects on the API unless they or SPECLOOP_BACKEND choose Claude Code", async () => {
    expect(PACKAGE_DEFAULTS.backend).toBe("api");
    await write([
      { id: "shop", root: "shop", settings: { backend: "claude-code" } },
      { id: "plain", root: "shop" },
    ]);
    const [shop, plain] = loadProjects(opts);
    expect([shop!.settings.backend, shop!.sources.backend]).toEqual(["claude-code", "project"]);
    expect([plain!.settings.backend, plain!.sources.backend]).toEqual(["api", "default"]);
    const [, fromEnv] = loadProjects({ ...opts, fromEnv: { backend: "claude-code" } });
    expect([fromEnv!.settings.backend, fromEnv!.sources.backend]).toEqual(["claude-code", "env"]);
  });

  it("serves the eval cases as a project with no extra code", async () => {
    await write([{ id: "evals", root: "evals", specsDir: "cases" }]);
    const [p] = loadProjects({ ...opts, baseDir: repo });
    expect(p!.features.ids()).toContain("01-slugify");
    // Only spec.md, plan.md and tasks.md are read, never the hidden reference/ folder.
    expect(JSON.stringify(p!.features.get("01-slugify"))).not.toContain("reference/");
  });

  it.each<[string, unknown, RegExp]>([
    ["a specsDir outside root", [{ id: "shop", root: "shop", specsDir: "../.." }], /specsDir must stay inside root/],
    ["an absolute specsDir", [{ id: "shop", root: "shop", specsDir: "/etc" }], /specsDir must stay inside root/],
    ["a missing root", [{ id: "shop", root: "nowhere" }], /root is not a folder/],
    ["a duplicate id", [{ id: "shop", root: "shop" }, { id: "shop", root: "shop" }], /projects\.1 \(shop\): duplicate id/],
    ["an id that isn't URL-safe", [{ id: "../shop", root: "shop" }], /projects\.0\.id: must start with a letter or digit/],
    ["an unknown toolchain", [{ id: "shop", root: "shop", settings: { toolchain: "python-pytest" } }], /unknown toolchain "python-pytest"/],
    ["a toolchain name that is an object property", [{ id: "shop", root: "shop", settings: { toolchain: "constructor" } }], /unknown toolchain "constructor"/],
    ["the per-response maxTokens as a setting", [{ id: "shop", root: "shop", settings: { maxTokens: 1000 } }], /Unrecognized key.*maxTokens/],
    ["an unknown effort", [{ id: "shop", root: "shop", settings: { effort: "extreme" } }], /settings\.effort/],
    ["an unknown backend", [{ id: "shop", root: "shop", settings: { backend: "subscription" } }], /settings\.backend/],
    ["a zero iteration count", [{ id: "shop", root: "shop", settings: { maxIterations: 0 } }], /settings\.maxIterations/],
    ["no projects", [], /projects: Array must contain at least 1/],
  ])("fails at startup on %s", async (_name, projects, message) => {
    await write(projects);
    expect(() => loadProjects(opts)).toThrow(ProjectConfigError);
    expect(() => loadProjects(opts)).toThrow(message);
  });

  it("fails at startup on a specsDir that leaves root through a symlink", async () => {
    await symlink(tmpdir(), join(dir, "shop", "escape"));
    await write([{ id: "shop", root: "shop", specsDir: "escape" }]);
    expect(() => loadProjects(opts)).toThrow(/specsDir must stay inside root/);
  });

  it("fails at startup on a projects file that isn't JSON", async () => {
    await writeFile(opts.file, "{ projects: ");
    expect(() => loadProjects(opts)).toThrow(ProjectConfigError);
  });

  it("fails at startup when there is no projects file and SPECLOOP_FEATURES_DIR is missing", () => {
    expect(() => loadProjects({ ...opts, fallbackFeaturesDir: join(dir, "nowhere") })).toThrow(/SPECLOOP_FEATURES_DIR: root is not a folder/);
  });
});
