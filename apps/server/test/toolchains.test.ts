import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedLLM, toolUse, type AgentLoop, type Block } from "@specloop/agents";
import { buildApp } from "../src/app.js";
import { loadProjects, PACKAGE_DEFAULTS, ProjectRepo } from "../src/projects.js";
import { RunManager, type RunnerConfig } from "../src/runner.js";
import { RunStore } from "../src/store.js";
import type { ToolchainSearch, ToolchainStatus } from "../src/toolchains.js";

const repo = join(__dirname, "../../..");
/** Plain JavaScript with Node's own test runner: not built in, and it needs nothing but Node. */
const seed = join(repo, "packages/agents/test/fixtures/stacks/node-test");
const DIGEST = `sha256:${"d".repeat(64)}`;
const IMAGE = "node:22-bookworm-slim";

const SPEC = `# Feature Specification: Clamp

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Clamp a number (Priority: P1)

A caller keeps a number within a range.

**Acceptance Scenarios**:

1. **Given** 5 with min 0 and max 3, **When** clamp is called, **Then** it returns 3
`;

/**
 * Stands in for the docker CLI: it knows one image, and runs a container's command in the folder
 * mounted at /work. Every call goes to a log. A file named "down" next to it stops it.
 */
const DOCKER = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const args = process.argv.slice(2);
if (existsSync(join(__dirname, "down"))) { console.error("Cannot connect to the Docker daemon"); process.exit(1); }
const flag = (f) => args.flatMap((a, i) => (a === f ? [args[i + 1]] : []));
const image = args[0] === "run" ? args.at(-4) : args.at(-1);
appendFileSync(join(__dirname, "log"), JSON.stringify({ what: args[0], image, network: flag("--network")[0], command: args.at(-1) }) + "\\n");
if (args[0] === "version") console.log("29");
else if (args[0] === "image") {
  if (!image.startsWith("node:22")) { console.error("No such image"); process.exit(1); }
  console.log(JSON.stringify(["node@${DIGEST}"]));
} else if (args[0] === "pull") { console.error("manifest for " + image + " not found: manifest unknown"); process.exit(1); }
else if (args[0] === "run") {
  const work = flag("-v").find((v) => v.endsWith(":/work:rw")).split(":")[0];
  const env = Object.fromEntries(flag("-e").map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
  const r = spawnSync("sh", ["-c", args.at(-1)], { cwd: work, env: { PATH: process.env.PATH, ...env, HOME: work }, stdio: "inherit" });
  process.exit(r.status ?? 1);
}
`;

let dir: string;
let root: string;
let toolchain: Record<string, unknown>;
let runs: RunManager | undefined;
let app: FastifyInstance | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-toolchains-"));
  root = join(dir, "js");
  await cp(join(seed, "project"), root, { recursive: true });
  await mkdir(join(root, "specs/003-clamp"), { recursive: true });
  await writeFile(join(root, "specs/003-clamp/spec.md"), SPEC);
  await writeFile(join(root, "specs/003-clamp/plan.md"), "# Plan\n\n## Public interface\n\n`src/math.js` exports clamp.\n");
  await writeFile(join(root, "lock.txt"), "1\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
  toolchain = {
    ...(JSON.parse(await readFile(join(seed, "toolchain.json"), "utf8")) as object),
    install: { command: "mkdir vendored && cp lock.txt vendored/", inputs: ["lock.txt"], folders: ["vendored"] },
  };
  await mkdir(join(dir, "bin"));
  await writeFile(join(dir, "bin/docker"), DOCKER);
  await chmod(join(dir, "bin/docker"), 0o755);
});
afterEach(async () => {
  await runs?.idle();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

/** A server on the project, as after a restart when it's called again. `steps` are the finding agent's turns. */
async function serve(steps: Block[][] = [], opts: { settings?: object; config?: Partial<RunnerConfig> } = {}) {
  const file = join(dir, "projects.json");
  await writeFile(file, JSON.stringify({ projects: [{ id: "js", root, settings: { code: "project", ...opts.settings } }] }));
  const projects = new ProjectRepo(loadProjects({ file, fallbackFeaturesDir: root, baseDir: repo, defaults: PACKAGE_DEFAULTS }));
  const llm = new ScriptedLLM().on(/^You are the setup engineer/, ...steps);
  const store = await RunStore.open(join(dir, "runs"));
  runs = new RunManager(store, projects, {
    localDepsDir: join(repo, "packages/sandbox"),
    sandbox: "docker",
    dockerBin: join(dir, "bin/docker"),
    depsCacheDir: join(dir, "deps"),
    toolchainsDir: join(dir, "toolchains"),
    demoDelayMs: 0,
    loopbackOnly: true,
    makeFinderLLM: () => llm,
    ...opts.config,
  });
  app = buildApp({ store, runs, projects, webOrigin: "http://localhost:5173" });
  return llm;
}

const propose = (change: object = {}) => [toolUse("propose_toolchain", { toolchain: { ...toolchain, ...change }, pinnedBy: "lock.txt", basedOn: [{ file: "package.json", shows: "npm test runs node --test" }] })];
const post = async (action: string, payload?: object) => {
  const r = await app!.inject({ method: "POST", url: `/projects/js/toolchain/${action}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() as ToolchainSearch & { error?: string } };
};
const status = async () => (await app!.inject("/projects/js/toolchain")).json() as ToolchainStatus;
const search = async () => (await status()).search!;
/** Starts a search and waits until it needs an answer or ends. */
const find = async () => {
  const r = await post("find");
  expect(r, r.body.error).toMatchObject({ status: 202 });
  await runs!.idle();
  return search();
};
const approve = async () => {
  const r = await post("approve", { proposal: (await search()).proposal!.id });
  expect(r, r.body.error).toMatchObject({ status: 202 });
  await runs!.idle();
  return search();
};
type Call = { what: string; image: string; network?: string; command: string };
const dockerCalls = async (what: string) =>
  (await readFile(join(dir, "bin/log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call).filter((c) => c.what === what);
const brokenSuite = { suite: { run: "node --tset", report: ".specloop/suite.xml" } };

describe("finding a toolchain", () => {
  it("reads, waits for approval, proves it, and runs use it from then on", async () => {
    await serve([[toolUse("read_file", { path: "package.json" })], propose()]);
    expect(await status()).toMatchObject({ toolchain: "auto", source: "none", name: null, description: null, found: null, search: null, cannotFind: null });
    const start = () => app!.inject({ method: "POST", url: "/runs", payload: { project: "js", feature: "003-clamp", mode: "claude" } });

    const waiting = await find();
    expect(waiting).toMatchObject({
      state: "approval",
      round: 1,
      commit: git("rev-parse", "HEAD"),
      backend: "api",
      proposal: { description: { image: IMAGE, install: { command: "mkdir vendored && cp lock.txt vendored/" } }, pinnedBy: "lock.txt", basedOn: [{ file: "package.json" }], officialImage: true },
      tokens: { input: 2000, output: 400 },
    });
    expect(waiting.log.map((e) => e.type)).toEqual(["reading", "tool", "tool", "proposed"]);
    // Nothing of the proposal has run, and the image isn't even looked up.
    expect([await dockerCalls("run"), await dockerCalls("image"), await dockerCalls("pull")]).toEqual([[], [], []]);
    expect(await status()).toMatchObject({ source: "none" });

    const found = await approve();
    expect(found, found.error).toMatchObject({ state: "found", round: 1 });
    expect(found.checks).toHaveLength(8);
    const now = await status();
    expect(now).toMatchObject({
      source: "found",
      name: "node-test",
      found: { image: `${IMAGE}@${DIGEST}`, pinnedBy: "lock.txt", commit: git("rev-parse", "HEAD"), model: "scripted" },
      try: { state: "passed", sandbox: "docker", suite: { passed: 1, failed: 0 }, samples: true },
    });

    expect((await app!.inject("/projects/js")).json()).toMatchObject({ settings: { toolchain: "auto", acceptanceDir: "acceptance" }, sources: { acceptanceDir: "toolchain" } });

    // Only the install had a network, and everything ran in the image with its digest.
    const containers = await dockerCalls("run");
    expect(containers.filter((c) => c.network !== "none").map((c) => c.command)).toEqual(["mkdir vendored && cp lock.txt vendored/"]);
    expect(new Set(containers.map((c) => c.image))).toEqual(new Set([`${IMAGE}@${DIGEST}`]));

    // After a restart it's still there. A run uses it, with the install from the cache and no model call to find it.
    const src = await readFile(join(root, "src/math.js"), "utf8");
    const test = `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { clamp } from "../../src/math.js";\ntest("US1-AS1: clamps", () => assert.equal(clamp(5, 0, 3), 3));\n`;
    const llm = await serve([], {
      config: {
        makeLLM: () =>
          new ScriptedLLM()
            .on(/^You are the test author/, [toolUse("write_file", { path: "acceptance/003-clamp/US1_AS1.test.js", content: test })], [toolUse("finish", { summary: "ok" })])
            .on(/^You are the builder/, [toolUse("write_file", { path: "src/math.js", content: `${src}export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));\n` })], [toolUse("finish", { summary: "ok" })]),
      },
    });
    const run = await start();
    expect(run.json()).toMatchObject({ toolchain: "node-test", toolchainFound: true });
    await runs!.idle();
    expect((await app!.inject(`/runs/${run.json().id}`)).json()).toMatchObject({ state: "passed", result: { passed: 1, total: 1, regressions: 0 } });
    expect((await dockerCalls("run")).filter((c) => c.network !== "none")).toHaveLength(1);
    expect(llm.calls).toEqual([]);
  }, 60_000);

  it("repairs a failed proposal without asking again when the install stays the same", async () => {
    const llm = await serve([propose(brokenSuite), propose()]);
    await find();
    const found = await approve();
    expect(found).toMatchObject({ state: "found", round: 2, tokens: { input: 2000 } });
    expect(found.log.map((e) => e.type)).toEqual(["reading", "tool", "proposed", "approved", "tried", "reading", "tool", "proposed", "tried"]);
    expect(found.log.find((e) => e.type === "tried")).toMatchObject({ round: 1, failed: expect.arrayContaining(["The project's tests run"]) });
    // Claude got the reason.
    expect(llm.calls[1]!.messages[0]!.content).toContain("bad option: --tset");
    expect((await status()).description!.suite.run).not.toContain("--tset");
  }, 60_000);

  it("asks again when a repair changes the image or the install", async () => {
    const other = { install: { command: "mkdir vendored && cp lock.txt vendored/copy.txt", inputs: ["lock.txt"], folders: ["vendored"] } };
    await serve([propose({ install: { ...other.install, command: "exit 3" } }), propose(other)]);
    const first = await find();
    const second = await approve();
    expect(second).toMatchObject({ state: "approval", round: 2, proposal: { description: other } });
    expect((await dockerCalls("run")).map((c) => c.command)).toEqual(["exit 3"]);

    // An approval names the proposal that was on the screen.
    expect(await post("approve", { proposal: first.proposal!.id })).toMatchObject({ status: 409, body: { error: expect.stringContaining("isn't the last proposal") } });
    expect(await post("approve", {})).toMatchObject({ status: 400 });
    expect((await search()).state).toBe("approval");
    expect(await approve()).toMatchObject({ state: "found" });
    expect(await post("approve", { proposal: second.proposal!.id })).toMatchObject({ status: 409 });

    // The same image and install later: approved before, so it goes on by itself.
    await serve([propose(other)]);
    expect(await find()).toMatchObject({ state: "found", round: 1 });
  }, 60_000);

  it("sends an image that doesn't exist back to Claude, but not a Docker that's down", async () => {
    await serve([propose({ image: "node:99" }), propose()]);
    await find();
    const second = await approve();
    expect(second).toMatchObject({ state: "approval", round: 2, proposal: { description: { image: IMAGE } } });
    expect(second.log.find((e) => e.type === "tried")).toMatchObject({ failed: ["The install works"], why: expect.stringContaining("manifest unknown") });

    await writeFile(join(dir, "bin/down"), "");
    expect(await post("approve", { proposal: second.proposal!.id })).toMatchObject({ status: 400, body: { error: expect.stringContaining("Docker isn't available: Cannot connect") } });
    expect((await search()).state).toBe("approval");
    await rm(join(dir, "bin/down"));
    expect(await approve()).toMatchObject({ state: "found" });
  }, 60_000);

  it("waits for you again when Docker goes away during the checks", async () => {
    const down = join(dir, "bin/down");
    // The suite's command takes Docker down, as if it stopped right then.
    const llm = await serve([propose({ suite: { run: `touch '${down}'`, report: ".specloop/suite.xml" } })]);
    await find();
    const s = await approve();
    expect(s).toMatchObject({ state: "approval", round: 1, notice: expect.stringContaining("Cannot connect to the Docker daemon") });
    expect(llm.calls).toHaveLength(1);
  });

  it("gives up after the last repair, and keeps what was there", async () => {
    await serve([propose(brokenSuite), propose(brokenSuite), propose(brokenSuite), propose(brokenSuite)]);
    await find();
    const s = await approve();
    expect(s).toMatchObject({ state: "failed", round: 4, error: expect.stringMatching(/^None of Claude's 4 proposals passed/), proposal: { description: { name: "node-test" } } });
    expect(s.checks.find((c) => c.id === "suite")).toMatchObject({ ok: false, detail: expect.stringContaining("--tset") });
    expect(await status()).toMatchObject({ source: "none", found: null, cannotFind: null });
  }, 60_000);

  it.each([
    ["Claude says it can't", [[toolUse("cannot_propose", { reason: "The tests need a database." })]], /^The tests need a database\.$/],
    ["Claude just stops", [[{ type: "text", text: "Looks fine." }]], /stopped without a proposal \(end_turn\)\. Its last message: Looks fine\./],
    ["the model fails", [], /no step left/],
  ])("ends when %s", async (_, steps, error) => {
    await serve(steps);
    expect(await find()).toMatchObject({ state: "failed", error: expect.stringMatching(error), endedAt: expect.any(Number) });
    // And can be started again.
    expect((await status()).cannotFind).toBeNull();
  });

  it("stops while it waits and while it works", async () => {
    await serve([propose(), propose()]);
    expect(await post("stop")).toMatchObject({ status: 409 });
    await find();
    expect(await post("stop")).toMatchObject({ status: 202, body: { state: "stopped" } });
    expect(await post("approve", { proposal: (await search()).proposal!.id })).toMatchObject({ status: 409 });

    await find();
    const waiting = await search();
    expect((await post("approve", { proposal: waiting.proposal!.id })).status).toBe(202);
    await post("stop");
    await runs!.idle();
    expect(await status()).toMatchObject({ source: "none", search: { state: "stopped" } });
    expect(await dockerCalls("run")).toEqual([]);
  });

  it("starts one search at a time", async () => {
    const llm = await serve([propose()]);
    const [a, b] = await Promise.all([post("find"), post("find")]);
    expect(a.body.id).toBe(b.body.id);
    await runs!.idle();
    expect((await post("find")).body).toMatchObject({ id: a.body.id, state: "approval" });
    expect(llm.calls).toHaveLength(1);
  });

  it("keeps a proposal over a restart, and ends a search that was reading", async () => {
    await serve([propose()]);
    const id = (await find()).proposal!.id;
    await serve();
    expect(await search()).toMatchObject({ state: "approval", proposal: { id } });

    const file = join(dir, "toolchains/js.json");
    const saved = JSON.parse(await readFile(file, "utf8")) as { search: ToolchainSearch };
    const restartedFrom = async (state: string) => {
      await writeFile(file, JSON.stringify({ ...saved, search: { ...saved.search, state } }));
      await serve();
      return search();
    };
    expect(await restartedFrom("trying")).toMatchObject({ state: "approval", notice: expect.stringContaining("The server stopped before") });
    expect(await restartedFrom("reading")).toMatchObject({ state: "interrupted", endedAt: expect.any(Number) });
    await writeFile(file, JSON.stringify({ toolchain: { description: { name: "x" }, image: IMAGE } }));
    await expect(serve()).rejects.toThrow(/toolchains\/js\.json: toolchain\.description\.suite: Required.*\n.*delete the file/);
  });

  it("stops at the plan's limit, and holds other claude-code work until it resets", async () => {
    const resetsAt = Date.now() + 3_600_000;
    const loop: AgentLoop = { backend: "claude-code", model: "m", run: async () => ({ stop: "rate-limited", turns: 1, summary: "", toolCalls: [], resetsAt }) };
    await serve([], { settings: { backend: "claude-code" }, config: { makeClaudeCodeLoop: () => loop } });
    expect(await find()).toMatchObject({ state: "failed", backend: "claude-code", error: expect.stringContaining("Claude plan's usage limit") });
    expect(runs!.queueStatus().pausedUntil).toBeGreaterThan(resetsAt);
    expect(await post("find")).toMatchObject({ status: 400, body: { error: expect.stringContaining("usage limit was reached") } });
    await runs!.resume();
  });

  it("says why it can't look for one", async () => {
    const why = async (opts: Parameters<typeof serve>[1]) => {
      await serve([], opts);
      const { cannotFind } = await status();
      expect((await post("find")).body.error).toBe(cannotFind);
      return cannotFind;
    };
    expect(await why({ config: { sandbox: "local" } })).toMatch(/needs Docker.*SPECLOOP_SANDBOX=local/);
    expect(await why({ settings: { toolchain } })).toContain("settings name its toolchain");
    expect(await why({ settings: { code: "empty" } })).toContain("start from an empty src/");
    await writeFile(join(root, "package.json"), '{"type":"module","devDependencies":{"vitest":"3"}}');
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "vitest");
    expect(await why({})).toContain("typescript-vitest is built in and fits");
    git("reset", "-q", "--hard", "HEAD^");
    await writeFile(join(dir, "bin/down"), "");
    await serve();
    expect((await post("find")).body.error).toContain("Finding a toolchain needs Docker. Docker isn't available");
  });
});

// Needs Docker, like the tests of the sandbox: SPECLOOP_DOCKER=1 (set in CI's docker job).
it.skipIf(process.env.SPECLOOP_DOCKER !== "1")(
  "finds a toolchain with real containers, and pins its image",
  async () => {
    await serve([propose({ install: { command: "exit 3", inputs: ["lock.txt"], folders: ["vendored"] } }), propose(brokenSuite), propose()], { config: { dockerBin: "docker" } });
    await find();
    expect(await approve()).toMatchObject({ state: "approval", round: 2 });
    const found = await approve();
    expect(found, JSON.stringify(found.checks)).toMatchObject({ state: "found", round: 3 });
    expect((await status()).found!.image).toMatch(/^node:22-bookworm-slim@sha256:[0-9a-f]{64}$/);
  },
  15 * 60_000,
);

describe("a found toolchain", () => {
  it("can be tried again, and only runs in Docker", async () => {
    await serve([propose()]);
    await find();
    await approve();
    await writeFile(join(root, "test/math.test.js"), 'import { test } from "node:test";\ntest("x", () => { throw new Error("no"); });\n');
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "break");
    expect((await post("try")).status).toBe(202);
    await runs!.idle();
    // It's kept: a toolchain never changes by itself.
    await serve();
    expect(await status()).toMatchObject({ source: "found", try: { state: "failed", commit: git("rev-parse", "HEAD") } });

    await serve([], { config: { sandbox: "local", makeLLM: () => new ScriptedLLM() } });
    expect((await post("try")).body.error).toContain("only runs in Docker");
    const run = await app!.inject({ method: "POST", url: "/runs", payload: { project: "js", feature: "003-clamp", mode: "claude" } });
    expect(run).toMatchObject({ statusCode: 400 });
    expect(run.json().error).toContain("only runs in Docker");
    // A toolchain in the settings goes first.
    await serve([], { settings: { toolchain: { ...toolchain, name: "mine" } } });
    expect(await status()).toMatchObject({ source: "settings", name: "mine", found: null });
  }, 60_000);

  it("is only started from the dashboard's origin", async () => {
    await serve([propose()]);
    const from = (origin: string) => app!.inject({ method: "POST", url: "/projects/js/toolchain/find", headers: { origin } });
    expect((await from("https://evil.example")).statusCode).toBe(403);
    expect((await status()).search).toBeNull();
    expect((await from("http://localhost:5173")).statusCode).toBe(202);
  });
});
