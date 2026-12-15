import { execFileSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoFiles, ScriptedLLM as ScriptedLLMClass, slugifyDemo, toolUse, type LLM, type ScriptedLLM } from "@specloop/agents";
import { buildApp } from "../src/app.js";
import { loadProjects, PACKAGE_DEFAULTS, ProjectRepo, type Project, type RunSettings } from "../src/projects.js";
import { RunManager, type RunnerConfig } from "../src/runner.js";
import { RunStore, type RunMeta, type StoredEvent } from "../src/store.js";

const repo = join(__dirname, "../../..");
const examples = join(repo, "examples");

let dir: string;
let store: RunStore;
let runs: RunManager;
let app: FastifyInstance;

/**
 * Two projects: `examples` (this repo's examples/) and `other`, a Spec Kit-style repo in a temp
 * folder with one feature under specs/ and a constitution.
 */
async function setup(
  delayMs = 0,
  opts: { examples?: Partial<RunSettings> } & Pick<RunnerConfig, "makeLLM" | "claude" | "loopbackOnly" | "resumeMarginMs"> = {},
) {
  const other = join(dir, "other");
  await cp(join(examples, "002-slugify"), join(other, "specs", "001-copy"), { recursive: true });
  await mkdir(join(other, ".specify", "memory"), { recursive: true });
  await writeFile(join(other, ".specify", "memory", "constitution.md"), "# Constitution\n");
  const file = join(dir, "projects.json");
  await writeFile(
    file,
    JSON.stringify({
      projects: [
        { id: "examples", name: "Examples", root: examples, specsDir: ".", settings: opts.examples ?? {} },
        { id: "other", name: "Other", root: other },
      ],
    }),
  );
  const projects = new ProjectRepo(loadProjects({ file, fallbackFeaturesDir: examples, baseDir: repo, defaults: PACKAGE_DEFAULTS }));
  store = await RunStore.open(join(dir, "runs"));
  runs = new RunManager(store, projects, {
    localDepsDir: join(repo, "packages/sandbox"),
    sandbox: "local",
    demoDelayMs: delayMs,
    ...(opts.makeLLM ? { makeLLM: opts.makeLLM } : {}),
    ...(opts.claude ? { claude: opts.claude } : {}),
    loopbackOnly: opts.loopbackOnly ?? true,
    ...(opts.resumeMarginMs !== undefined ? { resumeMarginMs: opts.resumeMarginMs } : {}),
  });
  app = buildApp({ store, runs, projects, webOrigin: "http://localhost:5173", heartbeatMs: 50 });
}

const demoRun = (project = "examples", feature = "002-slugify") =>
  app.inject({ method: "POST", url: "/runs", payload: { project, feature, mode: "demo" } });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-server-"));
  // Make sure no credentials leak in from the machine running the tests (env or `ant auth login`).
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"]) delete process.env[k];
  process.env.ANTHROPIC_CONFIG_DIR = join(dir, "no-ant-config");
});
afterEach(async () => {
  await runs?.idle();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

/** Read an SSE stream to the end and return its events. */
async function readSse(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers: { Accept: "text/event-stream", ...headers } });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const text = await res.text(); // the server ends the stream when the run finishes
  const events: { id?: string; event?: string; data?: string }[] = [];
  let heartbeats = 0;
  for (const block of text.split("\n\n").filter(Boolean)) {
    if (block.startsWith(":")) { heartbeats++; continue; }
    const e: Record<string, string> = {};
    for (const line of block.split("\n")) {
      const i = line.indexOf(": ");
      e[line.slice(0, i)] = line.slice(i + 2);
    }
    events.push(e);
  }
  return { events, heartbeats };
}

describe("projects", () => {
  beforeEach(() => setup());

  it("lists projects without their folder paths", async () => {
    const res = await app.inject("/projects");
    expect(res.json()).toEqual([
      { id: "examples", name: "Examples", toolchain: "typescript-vitest", features: 1, lastRun: null },
      { id: "other", name: "Other", toolchain: "typescript-vitest", features: 1, lastRun: null },
    ]);
    expect(res.body).not.toContain(dir);
    expect(res.body).not.toContain(examples);
  });

  it("returns a project's settings and its constitution", async () => {
    const other = await app.inject("/projects/other");
    expect(other.json()).toEqual({
      id: "other",
      name: "Other",
      specsDir: "specs",
      settings: PACKAGE_DEFAULTS,
      sources: { toolchain: "default", backend: "default", model: "default", effort: "default", maxIterations: "default", tokenBudget: "default", code: "default", acceptanceDir: "default", checks: "default", exclude: "default", protect: "default", node: "default", suiteTimeoutSec: "default" },
      constitution: ".specify/memory/constitution.md",
      features: 1,
    });
    expect(other.body).not.toContain(dir);
    expect((await app.inject("/projects/examples")).json().constitution).toBeNull();
  });

  it("reports the older constitution path, and ignores one that leads out of the project", async () => {
    const other = join(dir, "other");
    const constitution = async () => (await app.inject("/projects/other")).json().constitution;
    await rm(join(other, ".specify"), { recursive: true });
    expect(await constitution()).toBeNull();

    await mkdir(join(other, "memory"));
    await writeFile(join(other, "memory", "constitution.md"), "# Older Constitution\n");
    expect(await constitution()).toBe("memory/constitution.md");

    await rm(join(other, "memory"), { recursive: true });
    await writeFile(join(dir, "outside.md"), "# Not this project's\n");
    await mkdir(join(other, ".specify", "memory"), { recursive: true });
    await symlink(join(dir, "outside.md"), join(other, ".specify", "memory", "constitution.md"));
    expect(await constitution()).toBeNull();
  });

  it.each(["/projects/nope", "/projects/nope/features", "/projects/nope/features/002-slugify", "/projects/..", "/projects/%2E%2E/features"])(
    "404s for %s",
    async (url) => {
      expect((await app.inject(url)).statusCode).toBe(404);
    },
  );
});

describe("features", () => {
  beforeEach(() => setup());

  it("lists a project's features with a readiness flag", async () => {
    const res = await app.inject("/projects/examples/features");
    expect(res.json()).toEqual([{ id: "002-slugify", title: "Slugify", stories: 1, clauses: 7, tasks: 2, blocked: false }]);
    expect((await app.inject("/projects/other/features")).json().map((f: { id: string }) => f.id)).toEqual(["001-copy"]);
  });

  it("returns a parsed feature without leaking its folder path", async () => {
    const body = (await app.inject("/projects/examples/features/002-slugify")).json();
    expect(body.spec.stories[0].id).toBe("US1");
    expect(body.dir).toBeUndefined();
  });

  it.each(["..", "..%2F..%2Fetc", "nope", ".hidden", "..%2Fother%2Fspecs%2F001-copy"])("404s for %j", async (id) => {
    expect((await app.inject(`/projects/examples/features/${id}`)).statusCode).toBe(404);
  });

  it("links each task to its user story's clauses", async () => {
    const f = (await app.inject("/projects/examples/features/002-slugify")).json();
    const t001 = f.tasks.tasks.find((t: { id: string }) => t.id === "T001");
    expect(t001.story).toBe("US1");
    expect(t001.clauseIds).toEqual(expect.arrayContaining(["US1-AS1", "US1-AS2", "US1-AS3"]));
  });

  it("only finds a feature in its own project", async () => {
    expect((await app.inject("/projects/examples/features/001-copy")).statusCode).toBe(404);
    expect((await app.inject("/projects/other/features/002-slugify")).statusCode).toBe(404);
    expect((await demoRun("examples", "001-copy")).json().error).toMatch(/Unknown feature in examples: 001-copy/);
  });
});

describe("runs", () => {
  it("runs the demo end to end and records every event", async () => {
    await setup();
    const res = await demoRun();
    expect(res.statusCode).toBe(202);
    const { id, state } = res.json<RunMeta>();
    expect(state).toBe("queued");
    expect(res.headers.location).toBe(`/runs/${id}`);

    await runs.idle();
    const meta = (await app.inject(`/runs/${id}`)).json<RunMeta>();
    expect(meta).toMatchObject({
      project: "examples",
      state: "passed",
      model: "scripted",
      result: { iterations: 2, passed: 3, total: 3, vacuous: ["US1-AS3"] },
    });

    const events = (await app.inject(`/runs/${id}/events`)).json<StoredEvent[]>();
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events[0]!.type).toBe("run-start");
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "passed" });
    expect(events.filter((e) => e.type === "verify")).toHaveLength(2);
    expect(meta.eventCount).toBe(events.length);

    const after = (await app.inject(`/runs/${id}/events?after=${events.length - 2}`)).json<StoredEvent[]>();
    expect(after.map((e) => e.seq)).toEqual([events.length - 1, events.length]);
    expect((await app.inject("/runs")).json<RunMeta[]>()[0]!.id).toBe(id);
    expect((await app.inject("/projects")).json()[0].lastRun).toMatchObject({ id, state: "passed" });
  });

  it("saves the tests and each build's source, and serves them", async () => {
    await setup();
    const { id } = (await demoRun()).json<RunMeta>();
    await runs.idle();
    expect(store.get(id)!.limits).toEqual({ iterations: PACKAGE_DEFAULTS.maxIterations, tokens: PACKAGE_DEFAULTS.tokenBudget });

    expect((await app.inject(`/runs/${id}/files`)).json()).toEqual([
      { stage: "tests", iteration: 1, files: ["tests/US1-AS1.test.ts", "tests/US1-AS2.test.ts", "tests/US1-AS3.test.ts"] },
      { stage: "src", iteration: 1, files: ["src/index.ts"] },
      { stage: "src", iteration: 2, files: ["src/index.ts"] },
    ]);
    const first = await app.inject(`/runs/${id}/files/src/1/src/index.ts`);
    expect(first.statusCode).toBe(200);
    expect(first.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    expect(first.body).toBe(demoFiles.buggy);
    expect((await app.inject(`/runs/${id}/files/src/2/src/index.ts`)).body).toBe(demoFiles.fixed);
    expect((await app.inject(`/runs/${id}/files/tests/1/tests/US1-AS2.test.ts`)).body).toContain('toBe("a-b")');

    // The events say when each snapshot was taken.
    const events = (await app.inject(`/runs/${id}/events`)).json<StoredEvent[]>();
    expect(events.filter((e) => e.type === "files").map((e) => e.type === "files" && `${e.stage}-${e.iteration}`)).toEqual([
      "tests-1", "src-1", "src-2",
    ]);

    for (const url of [
      `/runs/${id}/files/src/3/src/index.ts`,
      `/runs/${id}/files/bin/1/src/index.ts`,
      `/runs/${id}/files/src/0/src/index.ts`,
      `/runs/${id}/files/src/1/src/missing.ts`,
      `/runs/${id}/files/src/1/..%2F..%2Fmeta.json`,
      `/runs/${id}/files/src/1/src/..%2F..%2F..%2Fmeta.json`,
      `/runs/${id}/files/src/1/%2Fetc%2Fpasswd`,
      `/runs/nope/files/src/1/src/index.ts`,
    ]) {
      expect((await app.inject(url)).statusCode, url).toBe(404);
    }
    expect((await app.inject("/runs/nope/files")).statusCode).toBe(404);
    // The guard itself, not just the router: meta.json exists two folders up.
    expect(await store.snapshotFile(id, "src", 1, "../../meta.json")).toBeUndefined();
    expect(await store.snapshotFile(id, "src", 1, "src/index.ts")).toBe(demoFiles.buggy);
    await expect(store.saveFiles(id, { stage: "src", iteration: 9, files: { "../../escape.ts": "x" } })).rejects.toThrow(/leaves its folder/);
  });

  it("stops a queued run at once and a running one at its next step", async () => {
    await setup(100);
    const a = (await demoRun()).json<RunMeta>().id;
    const b = (await demoRun()).json<RunMeta>().id;
    await new Promise((r) => setTimeout(r, 150));
    expect(store.get(a)!.state).toBe("running");

    const queued = await app.inject({ method: "POST", url: `/runs/${b}/stop` });
    expect(queued.statusCode).toBe(202);
    expect(queued.json()).toMatchObject({ id: b, state: "stopped" });

    expect((await app.inject({ method: "POST", url: `/runs/${a}/stop` })).statusCode).toBe(202);
    await runs.idle();
    expect(store.get(a)).toMatchObject({ state: "stopped" });
    const events = (await app.inject(`/runs/${a}/events`)).json<StoredEvent[]>();
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "stopped" });
    expect(events.some((e) => e.type === "verify")).toBe(false);
    expect((await app.inject(`/runs/${b}/events`)).json()).toEqual([]);

    expect((await app.inject({ method: "POST", url: `/runs/${a}/stop` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/runs/nope/stop" })).statusCode).toBe(404);
  });

  it("validates requests", async () => {
    await setup();
    const post = (payload: unknown) => app.inject({ method: "POST", url: "/runs", payload: payload as object });
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ feature: "002-slugify" })).statusCode).toBe(400);
    expect((await post({ project: "examples", feature: "002-slugify", mode: "rm -rf" })).statusCode).toBe(400);
    expect((await post({ project: "nope", feature: "002-slugify" })).json().error).toMatch(/Unknown project: nope/);
    expect((await post({ project: "examples", feature: "../../etc" })).json().error).toMatch(/Unknown feature/);
    expect((await post({ project: "other", feature: "001-copy" })).json().error).toMatch(/Demo mode replays a scripted run of 002-slugify/);
    expect((await post({ project: "examples", feature: "002-slugify", mode: "claude" })).json().error).toMatch(/ant auth login/);
    expect((await app.inject("/runs/nope")).statusCode).toBe(404);
    expect((await app.inject("/runs/nope/events")).statusCode).toBe(404);
  });

  it("queues runs and executes them one at a time", async () => {
    await setup(20);
    const start = () => demoRun().then((r) => r.json<RunMeta>().id);
    const a = await start();
    const b = await start();
    await new Promise((r) => setTimeout(r, 30));
    expect(store.get(a)!.state).toBe("running");
    expect(store.get(b)!.state).toBe("queued");
    await runs.idle();
    expect(store.get(b)!.startedAt!).toBeGreaterThanOrEqual(store.get(a)!.endedAt!);
  });

  it("filters runs by project", async () => {
    await setup();
    const { id } = (await demoRun()).json<RunMeta>();
    await runs.idle();
    await store.create({ id: "elsewhere", project: "other", feature: "001-copy", mode: "demo", state: "passed", createdAt: 0 });
    const ids = async (url: string) => (await app.inject(url)).json<RunMeta[]>().map((m) => m.id);
    expect(await ids("/runs?project=examples")).toEqual([id]);
    expect(await ids("/runs?project=other")).toEqual(["elsewhere"]);
    expect(await ids("/runs?project=nope")).toEqual([]);
    expect(await ids("/runs")).toEqual([id, "elsewhere"]);
  });

  it("runs with the project's settings", async () => {
    const seen: Project[] = [];
    const makeLLM = (_mode: unknown, project: Project): LLM => {
      seen.push(project);
      return slugifyDemo(0);
    };
    // The scripted demo needs two iterations to pass, so one iteration fails it.
    await setup(0, { examples: { maxIterations: 1, model: "claude-sonnet-5-5", effort: "low" }, makeLLM });
    const { id } = (await demoRun()).json<RunMeta>();
    await runs.idle();
    expect(store.get(id)).toMatchObject({ state: "failed", result: { iterations: 1 } });
    expect(seen[0]!.settings).toEqual({ ...PACKAGE_DEFAULTS, maxIterations: 1, model: "claude-sonnet-5-5", effort: "low" });
    await app.close();

    // Every scripted model call reports 1,200 tokens.
    await setup(0, { examples: { tokenBudget: 1000 } });
    const second = (await demoRun()).json<RunMeta>();
    await runs.idle();
    expect(store.get(second.id)!.state).toBe("budget-exceeded");
  });

  it("gives both agents the project's constitution and records which one", async () => {
    const llms: ScriptedLLM[] = [];
    const makeLLM = (): LLM => {
      const llm = slugifyDemo(0);
      llms.push(llm);
      return llm;
    };
    await setup(0, { makeLLM });
    const withIt = (await demoRun("other", "001-copy")).json<RunMeta>();
    const without = (await demoRun()).json<RunMeta>();
    expect(withIt.constitution).toBe(".specify/memory/constitution.md");
    expect(without.constitution).toBeNull();
    await runs.idle();
    expect(store.get(withIt.id)).toMatchObject({ state: "passed", constitution: ".specify/memory/constitution.md" });

    const [other, examples] = llms.map((l) => l.calls.map((c) => c.system));
    const agents = (systems: string[]) => new Set(systems.map((s) => s.split("\n")[0]));
    expect(agents(other!)).toEqual(new Set(["You are the test author on a spec-driven team.", "You are the builder on a spec-driven team."]));
    for (const system of other!) expect(system).toContain("<constitution>\n# Constitution\n</constitution>");
    for (const system of examples!) expect(system).not.toContain("constitution");
  });

  describe("on the claude-code backend", () => {
    const fakeClaude = join(repo, "packages/agents/test/fake-claude.mjs");
    const claudeRun = (project = "examples", feature = "002-slugify") =>
      app.inject({ method: "POST", url: "/runs", payload: { project, feature, mode: "claude" } });
    /** The fake Claude Code CLI with a scenario: no model, no network beyond 127.0.0.1. */
    const fake = async (scenario: object): Promise<RunnerConfig["claude"]> => {
      const file = join(dir, "claude-scenario.json");
      await writeFile(file, JSON.stringify(scenario));
      return { bin: process.execPath, binArgs: [fakeClaude], env: { FAKE_CLAUDE_SCENARIO: file } };
    };

    it("runs a project through Claude Code and records the backend", async () => {
      const { test, fixed } = demoFiles;
      const claude = await fake({
        byRole: {
          "test-agent": [
            { call: "write_file", input: { path: "tests/US1-AS1.test.ts", content: test("US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");') } },
            { call: "write_file", input: { path: "tests/US1-AS2.test.ts", content: test("US1-AS2", 'expect(slugify("a  --  b!")).toBe("a-b");') } },
            { call: "write_file", input: { path: "tests/US1-AS3.test.ts", content: test("US1-AS3", 'expect(slugify("x")).toBe("x");') } },
            { call: "finish", input: { summary: "Tests written." } },
          ],
          builder: [{ call: "write_file", input: { path: "src/index.ts", content: fixed } }, { call: "finish", input: { summary: "Built." } }],
        },
      });
      await setup(0, { examples: { backend: "claude-code", model: "claude-sonnet-5-5" }, claude });
      const res = await claudeRun();
      expect(res.statusCode).toBe(202);
      const meta = res.json<RunMeta>();
      expect(meta).toMatchObject({ backend: "claude-code", model: "claude-sonnet-5-5" });
      await runs.idle();
      expect(store.get(meta.id)).toMatchObject({ state: "passed", backend: "claude-code" });
      const events = (await app.inject(`/runs/${meta.id}/events`)).json<StoredEvent[]>();
      expect(events[0]).toMatchObject({ type: "run-start", backend: "claude-code", model: "claude-sonnet-5-5" });
    });

    /** A scenario whose every attempt meets the plan's limit at once. */
    const limited = (resetsAtSeconds: number) => ({
      steps: [
        { raw: { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: resetsAtSeconds, rateLimitType: "five_hour" } } },
        { hang: true },
      ],
    });

    it("holds the other claude-code runs until the plan's limit resets, and lets demo runs through", async () => {
      const resetsAt = Math.floor(Date.now() / 1000) + 3600;
      await setup(0, { examples: { backend: "claude-code" }, claude: await fake(limited(resetsAt)) });
      expect((await app.inject("/queue")).json()).toEqual({});
      const first = (await claudeRun()).json<RunMeta>();
      await runs.idle();
      expect(store.get(first.id)).toMatchObject({ state: "rate-limited", resetsAt: resetsAt * 1000 });
      // A minute after the reset, so the first run doesn't arrive a moment early.
      const pausedUntil = resetsAt * 1000 + 60_000;
      expect((await app.inject("/queue")).json()).toEqual({ pausedUntil });

      const held = (await claudeRun()).json<RunMeta>();
      expect(held).toMatchObject({ state: "queued", waitingUntil: pausedUntil });
      const demo = (await demoRun()).json<RunMeta>();
      await runs.idle();
      expect(store.get(demo.id)!.state).toBe("passed");
      expect(store.get(held.id)).toMatchObject({ state: "queued", waitingUntil: pausedUntil });

      // Resuming early starts it; here it meets the limit again and pauses the queue again.
      expect((await app.inject({ method: "POST", url: "/queue/resume" })).json()).toEqual({});
      expect(store.get(held.id)!.waitingUntil).toBeUndefined();
      await runs.idle();
      expect(store.get(held.id)!.state).toBe("rate-limited");
      expect(runs.queueStatus()).toEqual({ pausedUntil });
    });

    it("starts the held runs by itself once the limit has reset", async () => {
      const resetsAt = Math.ceil(Date.now() / 1000) + 1;
      await setup(0, { examples: { backend: "claude-code" }, claude: await fake(limited(resetsAt)), resumeMarginMs: 0 });
      await claudeRun();
      await runs.idle();
      const held = (await claudeRun()).json<RunMeta>();
      expect(held.waitingUntil).toBe(resetsAt * 1000);
      await vi.waitFor(() => expect(store.get(held.id)!.state).toBe("rate-limited"), { timeout: 8_000, interval: 100 });
      // The second run met a limit that had already reset, so nothing waits now.
      expect(runs.queueStatus()).toEqual({});
    });

    it("checks Claude Code before queueing, for free", async () => {
      await setup(0, { examples: { backend: "claude-code" }, claude: await fake({ auth: { loggedIn: false } }) });
      const notSignedIn = await claudeRun();
      expect(notSignedIn.statusCode).toBe(400);
      expect(notSignedIn.json().error).toMatch(/isn't signed in.*claude auth login/);
      await app.close();

      await setup(0, { examples: { backend: "claude-code" }, claude: { bin: join(dir, "no-claude-here") } });
      const missing = await claudeRun();
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error).toMatch(/isn't installed/);
      expect(store.list()).toEqual([]);
    });

    it("is refused on a server that listens beyond loopback", async () => {
      await setup(0, { examples: { backend: "claude-code" }, claude: await fake({}), loopbackOnly: false });
      const res = await claudeRun();
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(/personal, local use/);
    });
  });

  it("allows the dashboard origin via CORS", async () => {
    await setup();
    const pre = await app.inject({ method: "OPTIONS", url: "/runs", headers: { origin: "http://localhost:5173" } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const other = await app.inject({ url: "/runs", headers: { origin: "https://evil.example" } });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("SSE", () => {
  it("streams a live run to the end, then replays it from Last-Event-ID", async () => {
    await setup(60);
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const { id } = (await demoRun()).json<RunMeta>();

    const live = await readSse(`${base}/runs/${id}/events`, { Origin: "http://localhost:5173" });
    const runEvents = live.events.filter((e) => e.event === "run-event");
    expect(runEvents.map((e) => Number(e.id))).toEqual(runEvents.map((_, i) => i + 1));
    expect(JSON.parse(runEvents.at(-1)!.data!)).toMatchObject({ type: "run-end", status: "passed" });
    expect(live.events.at(-1)!.event).toBe("end");
    expect(JSON.parse(live.events.at(-1)!.data!)).toMatchObject({ id, state: "passed" });
    expect(live.heartbeats).toBeGreaterThan(0);

    const resumed = await readSse(`${base}/runs/${id}/events`, { "Last-Event-ID": String(runEvents.length - 3) });
    expect(resumed.events.filter((e) => e.event === "run-event").map((e) => Number(e.id))).toEqual([
      runEvents.length - 2, runEvents.length - 1, runEvents.length,
    ]);
    expect(resumed.events.at(-1)!.event).toBe("end");
  });
});

describe("RunStore", () => {
  it("marks runs that were in progress at shutdown as interrupted", async () => {
    const runsDir = join(dir, "runs");
    await mkdir(join(runsDir, "r1"), { recursive: true });
    await writeFile(join(runsDir, "r1", "meta.json"), JSON.stringify({ id: "r1", feature: "x", mode: "demo", state: "running", createdAt: 1, eventCount: 0 }));
    await writeFile(join(runsDir, "r1", "events.jsonl"), "");
    const s = await RunStore.open(runsDir);
    expect(s.get("r1")!.state).toBe("interrupted");
    expect((await RunStore.open(runsDir)).get("r1")!.state).toBe("interrupted");
  });

  it("puts runs saved before projects existed in the default project", async () => {
    const runsDir = join(dir, "runs");
    await mkdir(join(runsDir, "r1"), { recursive: true });
    await writeFile(join(runsDir, "r1", "meta.json"), JSON.stringify({ id: "r1", feature: "002-slugify", mode: "demo", state: "passed", createdAt: 1, eventCount: 0 }));
    const s = await RunStore.open(runsDir);
    expect(s.get("r1")!.project).toBe("examples");
    expect(s.list("examples").map((m) => m.id)).toEqual(["r1"]);
    expect(JSON.parse(await readFile(join(runsDir, "r1", "meta.json"), "utf8")).project).toBe("examples");
  });
});

describe("runs on a project's existing code", () => {
  const SPEC = `# Feature Specification: Clamp

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Clamp a number (Priority: P1)

A caller keeps a number within a range.

**Acceptance Scenarios**:

1. **Given** 5 with min 0 and max 3, **When** clamp is called, **Then** it returns 3
`;
  const ADD = "export function add(a: number, b: number): number {\n  return a + b;\n}\n";
  const CLAMP = "export function clamp(value: number, min: number, max: number): number {\n  return Math.min(max, Math.max(min, value));\n}\n";
  const TEST = 'import { expect, it } from "vitest";\nimport { clamp } from "../../../src/math.js";\nit("US1-AS1: clamps 5", () => expect(clamp(5, 0, 3)).toBe(3));\n';

  /** A git repository with a TypeScript project, its own test, and one feature with a contract. */
  async function setupShop() {
    const shop = join(dir, "shop");
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "shop", private: true, type: "module", devDependencies: { vitest: "^3.0.0" } }),
      "package-lock.json": "{}",
      "src/math.ts": ADD,
      "src/math.test.ts": 'import { expect, it } from "vitest";\nimport { add } from "./math.js";\nit("adds", () => expect(add(2, 3)).toBe(5));\n',
      "specs/003-clamp/spec.md": SPEC,
      "specs/003-clamp/plan.md": "# Plan: Clamp\n\nAdd clamp to src/math.ts.\n",
      "specs/003-clamp/contracts/math.md": "`clamp(value: number, min: number, max: number): number` in `src/math.ts`\n",
    };
    for (const [p, c] of Object.entries(files)) {
      await mkdir(join(shop, p, ".."), { recursive: true });
      await writeFile(join(shop, p), c);
    }
    const git = (...args: string[]) => execFileSync("git", args, { cwd: shop, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
    // Your own identity in the repository: applied commits are from you.
    git("config", "user.name", "Dev");
    git("config", "user.email", "dev@example.com");

    const file = join(dir, "projects.json");
    await writeFile(file, JSON.stringify({ projects: [{ id: "shop", root: shop, settings: { code: "project" } }] }));
    const projects = new ProjectRepo(loadProjects({ file, fallbackFeaturesDir: examples, baseDir: repo, defaults: PACKAGE_DEFAULTS }));
    store = await RunStore.open(join(dir, "runs"));
    const installs: string[] = [];
    runs = new RunManager(store, projects, {
      localDepsDir: join(repo, "packages/sandbox"),
      sandbox: "local",
      demoDelayMs: 0,
      depsCacheDir: join(dir, "deps"),
      // Stands in for npm ci: the sandbox package's vitest and typescript as the project's dependencies.
      makeInstaller: () => async (d, command) => {
        installs.push(command);
        await symlink(join(repo, "packages/sandbox/node_modules"), join(d, "node_modules"), "dir");
        return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
      },
      makeLLM: () =>
        new ScriptedLLMClass()
          .on(/^You are the test author/, [toolUse("write_file", { path: "tests/acceptance/003-clamp/US1-AS1.test.ts", content: TEST })], [toolUse("finish", { summary: "ok" })])
          .on(/^You are the builder/, [toolUse("write_file", { path: "src/math.ts", content: ADD + CLAMP })], [toolUse("finish", { summary: "ok" })]),
    });
    app = buildApp({ store, runs, projects, webOrigin: "http://localhost:5173", heartbeatMs: 50 });
    return { shop, installs };
  }

  it("starts from the commit, installs once per lockfile, and serves the change as a patch", async () => {
    const { shop, installs } = await setupShop();
    const feature = (await app.inject("/projects/shop/features/003-clamp")).json();
    expect(feature.docs).toEqual([{ title: "Contract: contracts/math.md", content: expect.stringContaining("clamp(") }]);
    // The plan names no interface, but contracts/ does: no warning.
    expect(feature.issues.map((i: { code: string }) => i.code)).not.toContain("no-public-interface");

    const start = await app.inject({ method: "POST", url: "/runs", payload: { project: "shop", feature: "003-clamp", mode: "claude" } });
    expect(start.statusCode).toBe(202);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: shop, encoding: "utf8" }).trim();
    // The toolchain isn't set, so it's the one that fits the files at that commit.
    expect((await app.inject("/projects/shop")).json()).toMatchObject({ settings: { toolchain: "auto" }, sources: { toolchain: "default" } });
    expect(start.json()).toMatchObject({ code: "project", baseCommit: head, dirty: false, toolchain: "typescript-vitest" });
    await runs.idle();

    const meta = (await app.inject(`/runs/${start.json().id}`)).json();
    expect(meta).toMatchObject({ state: "passed", result: { passed: 1, total: 1, regressions: 0, changed: 1 } });
    const events = (await app.inject(`/runs/${meta.id}/events`)).json() as StoredEvent[];
    expect(events.filter((e) => e.type === "prepare").map((e) => e.type === "prepare" && [e.step, e.cached ?? e.files])).toEqual([
      ["snapshot", 7],
      ["dependencies", false],
    ]);
    expect(events.find((e) => e.type === "baseline")).toMatchObject({ passed: 1, failed: 0 });

    const patch = await app.inject(`/runs/${meta.id}/patch`);
    expect(patch.headers["content-disposition"]).toBe(`attachment; filename="003-clamp-${meta.id.slice(0, 8)}.patch"`);
    expect(patch.body).toContain("diff --git a/src/math.ts b/src/math.ts");
    expect(patch.body).not.toContain("US1-AS1");
    const withTests = await app.inject(`/runs/${meta.id}/patch?tests=1`);
    expect(withTests.body).toContain("+++ b/tests/acceptance/003-clamp/US1-AS1.test.ts");
    execFileSync("git", ["apply", "--check", "-"], { cwd: shop, input: withTests.body });

    // A second run with the same lockfile reuses the install, and says the tree was dirty.
    await writeFile(join(shop, "src/math.ts"), ADD + "// edited\n");
    const again = await app.inject({ method: "POST", url: "/runs", payload: { project: "shop", feature: "003-clamp", mode: "claude" } });
    expect(again.json()).toMatchObject({ dirty: true });
    await runs.idle();
    const againEvents = (await app.inject(`/runs/${again.json().id}/events`)).json() as StoredEvent[];
    expect(againEvents.find((e) => e.type === "prepare" && e.step === "dependencies")).toMatchObject({ cached: true });
    expect(installs).toEqual(["npm ci --no-audit --no-fund"]);
    // The uncommitted edit isn't in the run: the patch is against the commit.
    expect((await app.inject(`/runs/${again.json().id}/patch`)).body).not.toContain("edited");
  }, 120_000);

  it("tries a toolchain the project describes, and builds with it", async () => {
    // Node's own test runner: not built in, and it needs nothing installed.
    const seed = join(repo, "packages/agents/test/fixtures/stacks/node-test");
    const root = join(dir, "js");
    await cp(join(seed, "project"), root, { recursive: true });
    await mkdir(join(root, "specs/003-clamp"), { recursive: true });
    await writeFile(join(root, "specs/003-clamp/spec.md"), SPEC);
    await writeFile(join(root, "specs/003-clamp/plan.md"), "# Plan\n\n## Public interface\n\n`src/math.js` exports clamp.\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");

    const toolchain = JSON.parse(await readFile(join(seed, "toolchain.json"), "utf8")) as Record<string, unknown>;
    const file = join(dir, "projects.json");
    await writeFile(file, JSON.stringify({ projects: [{ id: "js", root, settings: { code: "project", toolchain } }, { id: "examples", root: examples, specsDir: "." }] }));
    const projects = new ProjectRepo(loadProjects({ file, fallbackFeaturesDir: examples, baseDir: repo, defaults: PACKAGE_DEFAULTS }));
    store = await RunStore.open(join(dir, "runs"));
    const src = await readFile(join(root, "src/math.js"), "utf8");
    const test = `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { clamp } from "../../src/math.js";\ntest("US1-AS1: clamps", () => assert.equal(clamp(5, 0, 3), 3));\n`;
    runs = new RunManager(store, projects, {
      localDepsDir: join(repo, "packages/sandbox"),
      sandbox: "local",
      demoDelayMs: 0,
      makeLLM: () =>
        new ScriptedLLMClass()
          .on(/^You are the test author/, [toolUse("write_file", { path: "acceptance/003-clamp/US1_AS1.test.js", content: test })], [toolUse("finish", { summary: "ok" })])
          .on(/^You are the builder/, [toolUse("write_file", { path: "src/math.js", content: `${src}export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));\n` })], [toolUse("finish", { summary: "ok" })]),
    });
    app = buildApp({ store, runs, projects, webOrigin: "http://localhost:5173", heartbeatMs: 50 });

    expect((await app.inject("/projects/js")).json()).toMatchObject({ settings: { toolchain: "node-test", acceptanceDir: "acceptance" }, sources: { toolchain: "project", acceptanceDir: "project" } });
    expect((await app.inject("/projects/js/toolchain")).json()).toMatchObject({ toolchain: "node-test", description: { image: "node:22-bookworm-slim" }, try: null });

    const post = (id: string) => app.inject({ method: "POST", url: `/projects/${id}/toolchain/try` });
    const [first, second] = await Promise.all([post("js"), post("js")]);
    expect([first.statusCode, second.statusCode]).toEqual([202, 202]);
    const start = await app.inject({ method: "POST", url: "/runs", payload: { project: "js", feature: "003-clamp", mode: "claude" } });
    expect(start.json()).toMatchObject({ toolchain: "node-test" });
    await runs.idle();

    const tried = (await app.inject("/projects/js/toolchain")).json().try;
    expect(tried).toMatchObject({ state: "passed", commit: git("rev-parse", "HEAD").trim(), sandbox: "local", suite: { passed: 1, failed: 0 }, samples: true });
    expect(tried.checks).toHaveLength(8);
    expect((await app.inject(`/runs/${start.json().id}`)).json()).toMatchObject({ state: "passed", result: { passed: 1, total: 1, regressions: 0, changed: 1 } });

    // Built-in toolchains have nothing to try.
    expect((await post("examples")).json()).toEqual({ error: expect.stringContaining("has no toolchain of its own") });
    expect((await app.inject("/projects/examples/toolchain")).json()).toMatchObject({ toolchain: "typescript-vitest", source: "built-in", description: null, try: null });
    expect([(await post("nope")).statusCode, (await app.inject("/projects/nope/toolchain")).statusCode]).toEqual([404, 404]);
  });

  it("refuses a run when no toolchain fits the project's files at the commit", async () => {
    const { shop } = await setupShop();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: shop, encoding: "utf8" });
    git("rm", "-q", "package.json", "package-lock.json");
    git("commit", "-q", "-m", "not a Node project any more");
    // Only the commit counts: an untracked package.json doesn't make it one.
    await writeFile(join(shop, "package.json"), "{}");
    const res = await app.inject({ method: "POST", url: "/runs", payload: { project: "shop", feature: "003-clamp", mode: "claude" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/^No toolchain fits the project's files\. specloop knows typescript-vitest/);
    expect((await app.inject("/runs?project=shop")).json()).toEqual([]);
  });

  it("applies a passed run to a new branch, once, without touching the checkout", async () => {
    const { shop } = await setupShop();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: shop, encoding: "utf8" });
    const base = git("rev-parse", "HEAD").trim();
    const start = await app.inject({ method: "POST", url: "/runs", payload: { project: "shop", feature: "003-clamp", mode: "claude" } });
    const id = start.json().id as string;
    // Not before it has passed.
    expect((await app.inject({ method: "POST", url: `/runs/${id}/apply` })).statusCode).toBe(409);
    await runs.idle();
    await writeFile(join(shop, "src/math.ts"), ADD + "// work in progress\n");

    const res = await app.inject({ method: "POST", url: `/runs/${id}/apply` });
    expect(res.statusCode).toBe(201);
    const branch = `specloop/003-clamp-${id.slice(0, 8)}`;
    expect(res.json().applied).toMatchObject({ branch, commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect((await app.inject(`/runs/${id}`)).json().applied.branch).toBe(branch);
    expect(git("show", `${branch}:src/math.ts`)).toBe(ADD + CLAMP);
    expect(git("show", `${branch}:tests/acceptance/003-clamp/US1-AS1.test.ts`)).toBe(TEST);
    expect(git("rev-parse", `${branch}^`).trim()).toBe(base);
    const log = git("log", "-1", "--format=%an%n%B", branch);
    expect(log).toContain("Dev\nspecloop: 003-clamp (run ");
    expect(log).toContain("Clamp.\n1 of 1 clauses pass after 1 build, with no regressions.");
    expect(log).toContain(`Generated-by: specloop run ${id}`);
    // The checkout: same branch, and the uncommitted edit is still there.
    expect(git("branch", "--show-current").trim()).toBe("main");
    expect(await readFile(join(shop, "src/math.ts"), "utf8")).toBe(ADD + "// work in progress\n");

    const again = await app.inject({ method: "POST", url: `/runs/${id}/apply` });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe(`This run is already applied to ${branch}`);
    expect((await app.inject({ method: "POST", url: "/runs/nope/apply" })).statusCode).toBe(404);
  }, 120_000);

  it("has no patch for a run that didn't build on existing code", async () => {
    await setup();
    const res = await demoRun();
    await runs.idle();
    expect((await app.inject(`/runs/${res.json().id}/patch`)).statusCode).toBe(404);
    const apply = await app.inject({ method: "POST", url: `/runs/${res.json().id}/apply` });
    expect([apply.statusCode, apply.json().error]).toEqual([409, "This run didn't build on the project's code, so there's no change to apply"]);
  });
});
