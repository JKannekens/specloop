import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { FeatureRepo } from "../src/features.js";
import { RunManager } from "../src/runner.js";
import { RunStore, type RunMeta, type StoredEvent } from "../src/store.js";

const repo = join(__dirname, "../../..");
const examples = join(repo, "examples");

let dir: string;
let store: RunStore;
let runs: RunManager;
let app: FastifyInstance;

async function setup(delayMs = 0) {
  store = await RunStore.open(join(dir, "runs"));
  const features = new FeatureRepo(examples);
  runs = new RunManager(store, features, {
    localDepsDir: join(repo, "packages/sandbox"),
    sandbox: "local",
    demoDelayMs: delayMs,
    maxIterations: 4,
    maxTokens: 1_000_000,
  });
  app = buildApp({ store, runs, features, webOrigin: "http://localhost:5173", heartbeatMs: 50 });
}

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

describe("features", () => {
  beforeEach(() => setup());

  it("lists example features with a readiness flag", async () => {
    const res = await app.inject("/features");
    expect(res.json()).toContainEqual({ id: "002-slugify", title: "Slugify", stories: 1, clauses: 7, tasks: 2, blocked: false });
  });

  it("returns a parsed feature without leaking its folder path", async () => {
    const body = (await app.inject("/features/002-slugify")).json();
    expect(body.spec.stories[0].id).toBe("US1");
    expect(body.dir).toBeUndefined();
  });

  it.each(["..", "..%2F..%2Fetc", "nope", ".hidden"])("404s for %j", async (id) => {
    expect((await app.inject(`/features/${id}`)).statusCode).toBe(404);
  });
});

describe("runs", () => {
  it("runs the demo end to end and records every event", async () => {
    await setup();
    const res = await app.inject({ method: "POST", url: "/runs", payload: { feature: "002-slugify", mode: "demo" } });
    expect(res.statusCode).toBe(202);
    const { id, state } = res.json<RunMeta>();
    expect(state).toBe("queued");
    expect(res.headers.location).toBe(`/runs/${id}`);

    await runs.idle();
    const meta = (await app.inject(`/runs/${id}`)).json<RunMeta>();
    expect(meta).toMatchObject({ state: "passed", model: "scripted", result: { iterations: 2, passed: 3, total: 3, vacuous: ["US1-AS3"] } });

    const events = (await app.inject(`/runs/${id}/events`)).json<StoredEvent[]>();
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events[0]!.type).toBe("run-start");
    expect(events.at(-1)).toMatchObject({ type: "run-end", status: "passed" });
    expect(events.filter((e) => e.type === "verify")).toHaveLength(2);
    expect(meta.eventCount).toBe(events.length);

    const after = (await app.inject(`/runs/${id}/events?after=${events.length - 2}`)).json<StoredEvent[]>();
    expect(after.map((e) => e.seq)).toEqual([events.length - 1, events.length]);
    expect((await app.inject("/runs")).json<RunMeta[]>()[0]!.id).toBe(id);
  });

  it("validates requests", async () => {
    await setup();
    const post = (payload: unknown) => app.inject({ method: "POST", url: "/runs", payload: payload as object });
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ feature: "002-slugify", mode: "rm -rf" })).statusCode).toBe(400);
    expect((await post({ feature: "../../etc" })).json().error).toMatch(/Unknown feature/);
    expect((await post({ feature: "002-slugify", mode: "claude" })).json().error).toMatch(/ant auth login/);
    expect((await app.inject("/runs/nope")).statusCode).toBe(404);
    expect((await app.inject("/runs/nope/events")).statusCode).toBe(404);
  });

  it("queues runs and executes them one at a time", async () => {
    await setup(20);
    const start = () => app.inject({ method: "POST", url: "/runs", payload: { feature: "002-slugify" } }).then((r) => r.json<RunMeta>().id);
    const a = await start();
    const b = await start();
    await new Promise((r) => setTimeout(r, 30));
    expect(store.get(a)!.state).toBe("running");
    expect(store.get(b)!.state).toBe("queued");
    await runs.idle();
    expect(store.get(b)!.startedAt!).toBeGreaterThanOrEqual(store.get(a)!.endedAt!);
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
    const { id } = (await app.inject({ method: "POST", url: "/runs", payload: { feature: "002-slugify" } })).json<RunMeta>();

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
});
