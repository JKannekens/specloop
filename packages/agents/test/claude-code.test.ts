import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { parseSpec, parseTasks } from "@specloop/core";
import { LocalExecutor, Workspace } from "@specloop/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Budget,
  claudeCodeStatus,
  ClaudeCodeLoop,
  demoFiles,
  EXAMPLE_TOOLCHAIN,
  fileTools,
  FINDER_SYSTEM,
  finishTool,
  olderVersion,
  proposeToolchain,
  runFeature,
  startCheckProblems,
  ToolServer,
  type AgentEvents,
  type PlanUsageInfo,
  type RetryInfo,
  type RunEvent,
} from "../src/index.js";

const FAKE = join(__dirname, "fake-claude.mjs");
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-cc-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A ClaudeCodeLoop that runs the fake CLI with the given scenario. */
async function fake(scenario: object, opts: { idleTimeoutMs?: number; afterFinishMs?: number } = {}) {
  const file = join(dir, `scenario-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(file, JSON.stringify(scenario));
  const record = join(dir, "record.jsonl");
  const loop = new ClaudeCodeLoop({
    model: "claude-opus-5-5",
    effort: "high",
    bin: process.execPath,
    binArgs: [FAKE],
    env: { FAKE_CLAUDE_SCENARIO: file, FAKE_CLAUDE_RECORD: record },
    ...opts,
  });
  const recorded = async () =>
    (await readFile(record, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { args: string[]; env: string[]; cwd: string; prompt: string; system: string; role: string });
  return { loop, recorded };
}

async function builderWorkspace() {
  const ws = await Workspace.create("specloop-cc-ws-");
  await ws.write("src/index.ts", "export const x = 1;\n");
  return ws;
}

function builderTools(ws: Workspace) {
  return [...fileTools(ws, { read: ["src/"], write: ["src/"] }), finishTool("Call when done.")];
}

function recorder() {
  const tools: { name: string; ok: boolean; refused: boolean; output: string }[] = [];
  const plan: PlanUsageInfo[] = [];
  const retries: RetryInfo[] = [];
  let modelCalls = 0;
  const events: AgentEvents = {
    onTool: (name, _input, ok, output, refused) => tools.push({ name, ok, refused, output }),
    onModelCall: () => modelCalls++,
    onPlanUsage: (i) => plan.push(i),
    onRetry: (i) => retries.push(i),
  };
  return { events, tools, plan, retries, modelCalls: () => modelCalls };
}

describe("ClaudeCodeLoop", () => {
  it("serves only the agent's own tools, refuses the rest, and stops on finish", async () => {
    const ws = await builderWorkspace();
    const { loop, recorded } = await fake({
      steps: [
        { call: "read_file", input: { path: "src/index.ts" } },
        { call: "read_file", input: { path: "tests/US1-AS1.test.ts" } },
        { call: "write_file", input: { path: "../escape.ts", content: "x" } },
        { call: "write_file", input: { path: "src/index.ts", content: "export const x = 2;\n" } },
        { call: "finish", input: { summary: "Implemented x." } },
        { text: "Done." },
      ],
    });
    const r = recorder();
    const budget = new Budget(1e6);
    const result = await loop.run({ system: "You are the builder.", prompt: "Build it.", tools: builderTools(ws), budget, events: r.events });

    expect(result.stop).toBe("finished");
    expect(result.summary).toBe("Implemented x.");
    expect(result.turns).toBe(6);
    expect(result.listPriceUsd).toBe(0.01);
    expect(result.toolCalls).toEqual([
      { name: "read_file", ok: true },
      { name: "read_file", ok: false },
      { name: "write_file", ok: false },
      { name: "write_file", ok: true },
      { name: "finish", ok: true },
    ]);
    expect(r.tools.map((t) => [t.name, t.ok, t.refused])).toEqual([
      ["read_file", true, false],
      ["read_file", false, true],
      ["write_file", false, true],
      ["write_file", true, false],
      ["finish", true, false],
    ]);
    expect(r.tools[0]!.output).toBe("export const x = 1;\n");
    expect(await ws.read("src/index.ts")).toBe("export const x = 2;\n");
    expect(budget.input).toBe(600);
    expect(budget.output).toBe(300);
    expect(r.modelCalls()).toBe(6);

    const [call] = await recorded();
    expect(call!.prompt).toBe("Build it.");
    expect(call!.system).toBe("You are the builder.");
    await ws.dispose();
  });

  it("finds a toolchain, with only the tools that read and propose", async () => {
    await writeFile(join(dir, "uv.lock"), "version = 1\n");
    const propose = (basedOn: object[]) => ({ call: "propose_toolchain", input: { toolchain: { ...EXAMPLE_TOOLCHAIN, install: { ...EXAMPLE_TOOLCHAIN.install, inputs: ["uv.lock"] } }, pinnedBy: "uv.lock", basedOn } });
    const { loop, recorded } = await fake({ steps: [{ call: "read_file", input: { path: "uv.lock" } }, propose([]), propose([{ file: "uv.lock", shows: "the versions" }])] });
    const result = await proposeToolchain({ loop, budget: new Budget(1e6), baseDir: dir, baseFiles: ["uv.lock"] });
    expect(result.proposal).toMatchObject({ pinnedBy: "uv.lock", description: { name: "python-pytest", samples: EXAMPLE_TOOLCHAIN.samples } });
    expect(result.agent.toolCalls).toEqual([
      { name: "read_file", ok: true },
      { name: "propose_toolchain", ok: false },
      { name: "propose_toolchain", ok: true },
    ]);
    expect((await recorded())[0]!.system).toBe(FINDER_SYSTEM);
  });

  it("starts Claude Code with no built-in tools, no prompts and none of the user's setup", async () => {
    const ws = await builderWorkspace();
    const { loop, recorded } = await fake({ steps: [{ text: "Nothing to do." }] });
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6), maxTurns: 7 });
    expect(result.stop).toBe("end_turn");
    expect(result.summary).toBe("Nothing to do.");

    const { args, cwd } = (await recorded())[0]!;
    const value = (f: string) => args[args.indexOf(f) + 1];
    expect(args).toContain("-p");
    expect(value("--tools")).toBe("");
    expect(value("--permission-mode")).toBe("dontAsk");
    expect(value("--permission-prompts")).toBe("none");
    expect(value("--allowedTools")).toBe("mcp__specloop__*");
    expect(value("--model")).toBe("claude-opus-5-5");
    expect(value("--effort")).toBe("high");
    expect(value("--max-turns")).toBe("7");
    expect(value("--output-format")).toBe("stream-json");
    for (const f of ["--strict-mcp-config", "--restricted", "--disable-slash-commands", "--no-session-persistence", "--verbose"]) {
      expect(args).toContain(f);
    }
    // --safe-mode also drops the --mcp-config server: the first smoke run had no tools at all.
    expect(args).not.toContain("--safe-mode");
    const { env } = (await recorded())[0]!;
    for (const k of ["CLAUDE_CODE_DISABLE_CLAUDE_MDS", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "CLAUDE_CODE_DISABLE_BUNDLED_SKILLS"]) {
      expect(env).toContain(k);
    }
    // An empty folder of its own, not the agent's workspace.
    expect(cwd).not.toBe(ws.root);
    await ws.dispose();
  });

  describe("with API credentials in the server's environment", () => {
    const saved = { ...process.env };
    afterEach(() => {
      process.env = { ...saved };
    });

    it("never passes them to Claude Code, so it can't bill API credit", async () => {
      process.env.ANTHROPIC_API_KEY = "sk-ant-test";
      process.env.ANTHROPIC_AUTH_TOKEN = "token";
      process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth";
      process.env.CLAUDE_CODE_EFFORT_LEVEL = "low";
      process.env.CLAUDE_CODE_USE_BEDROCK = "1";
      const ws = await builderWorkspace();
      const { loop, recorded } = await fake({ steps: [{ text: "ok" }] });
      // The fake reports apiKeySource "ANTHROPIC_API_KEY" if the key reaches it, failing the start check.
      const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6) });
      expect(result.stop).toBe("end_turn");
      const { env } = (await recorded())[0]!;
      expect(env.filter((k) => /^ANTHROPIC_|^CLAUDE_CODE_(USE_|OAUTH_TOKEN|EFFORT_LEVEL)/.test(k))).toEqual([]);
      expect(env).toContain("DISABLE_AUTOUPDATER");
      await ws.dispose();
    });
  });

  it("refuses to go on when Claude Code has a tool specloop didn't give it", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({
      init: { tools: ["Bash", "mcp__specloop__read_file", "mcp__specloop__write_file", "mcp__specloop__list_files", "mcp__specloop__finish"] },
      steps: [{ call: "write_file", input: { path: "src/index.ts", content: "changed" } }, { text: "done" }],
    });
    const r = recorder();
    await expect(loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6), events: r.events })).rejects.toThrow(
      /start check failed: tool Bash is available/,
    );
    // The tool server stopped accepting calls as soon as the check failed.
    expect(await ws.read("src/index.ts")).toBe("export const x = 1;\n");
    await ws.dispose();
  });

  it("stops the attempt when the token budget runs out", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({ steps: [{ text: "thinking", usage: { input_tokens: 900, output_tokens: 200 } }, { hang: true }] });
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1000) });
    expect(result.stop).toBe("budget");
    await ws.dispose();
  });

  it("stops when the run is stopped", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({ steps: [{ text: "working" }, { hang: true }] });
    const stop = new AbortController();
    const r = recorder();
    r.events.onText = () => stop.abort();
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6), events: r.events, signal: stop.signal });
    expect(result.stop).toBe("stopped");
    await ws.dispose();
  });

  it("stops at the subscription's usage limit instead of waiting or spending credits", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({
      steps: [
        { raw: { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", utilization: 0.9, resetsAt: 1_900_000_000 } } },
        { raw: { type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 2000, error: "rate_limit" } },
        { raw: { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000 } } },
        { hang: true },
      ],
    });
    const r = recorder();
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6), events: r.events });
    expect(result).toMatchObject({ stop: "rate-limited", resetsAt: 1_900_000_000_000 });
    expect(r.plan).toEqual([
      { status: "allowed_warning", utilization: 0.9, resetsAt: 1_900_000_000_000 },
      { status: "rejected", resetsAt: 1_900_000_000_000 },
    ]);
    expect(r.retries).toEqual([{ attempt: 1, maxRetries: 10, delayMs: 2000, error: "rate_limit" }]);
    await ws.dispose();
  });

  it("stops rather than go on with usage credits past the limit", async () => {
    const ws = await builderWorkspace();
    // The shape Claude Code 2.1.332 writes, as in the second smoke run, but with credits on.
    const info = { status: "allowed", resetsAt: 1_900_000_000, rateLimitType: "five_hour", utilization: 1, overageStatus: "allowed", isUsingOverage: true };
    const { loop } = await fake({ steps: [{ raw: { type: "rate_limit_event", rate_limit_info: info } }, { hang: true }] });
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6) });
    expect(result).toMatchObject({ stop: "rate-limited", resetsAt: 1_900_000_000_000 });
    await ws.dispose();
  });

  it("counts a model response once when Claude Code writes it as several lines", async () => {
    const ws = await builderWorkspace();
    const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 40 };
    const { loop } = await fake({
      steps: [
        { text: "part one", id: "msg_a", usage },
        { text: "part two", id: "msg_a", usage: { ...usage, output_tokens: 60 } },
      ],
    });
    const budget = new Budget(1e6);
    const result = await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget });
    expect(result.turns).toBe(1);
    expect(budget.input).toBe(1100);
    expect(budget.output).toBe(60);
    await ws.dispose();
  });

  it("adds calls only the final totals show, such as compaction", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({
      steps: [
        { text: "ok" },
        { result: { modelUsage: { "claude-opus-5-5": { inputTokens: 150, outputTokens: 50 }, "claude-haiku-5-5": { inputTokens: 50, outputTokens: 30 } } } },
      ],
    });
    const budget = new Budget(1e6);
    await loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget });
    expect(budget.input).toBe(200);
    expect(budget.output).toBe(80);
    await ws.dispose();
  });

  it("maps Claude Code's endings", async () => {
    const ws = await builderWorkspace();
    const run = async (scenario: object) => {
      const { loop } = await fake(scenario);
      return loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6) });
    };
    expect((await run({ steps: [{ text: "hm" }, { result: { subtype: "error_max_turns", is_error: true } }] })).stop).toBe("max_turns");
    expect((await run({ steps: [{ text: "no", stop_reason: "refusal" }] })).stop).toBe("refusal");
    expect((await run({ steps: [{ result: { is_error: true, result: "Claude AI usage limit reached|1900000000" } }] })).stop).toBe("rate-limited");
    await expect(run({ steps: [{ result: { subtype: "error_during_execution", is_error: true, errors: ["boom"] } }] })).rejects.toThrow(
      /error_during_execution.*boom/,
    );
    await expect(run({ steps: [{ result: { is_error: true, result: "Invalid API key" } }] })).rejects.toThrow(/Invalid API key/);
    await expect(run({ steps: [{ exit: 3 }] })).rejects.toThrow(/exited \(code 3\) without a result/);
    await ws.dispose();
  });

  it("gives up on a Claude Code that goes quiet", async () => {
    const ws = await builderWorkspace();
    const { loop } = await fake({ steps: [{ hang: true }] }, { idleTimeoutMs: 1500 });
    await expect(loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6) })).rejects.toThrow(/wrote nothing/);
    await ws.dispose();
  });

  it("fails clearly when the binary isn't there", async () => {
    const ws = await builderWorkspace();
    const loop = new ClaudeCodeLoop({ model: "m", effort: "high", bin: join(dir, "no-such-claude") });
    await expect(loop.run({ system: "s", prompt: "p", tools: builderTools(ws), budget: new Budget(1e6) })).rejects.toThrow(/Could not start Claude Code/);
    await ws.dispose();
  });
});

describe("ToolServer", () => {
  it("answers only requests that carry the attempt's token", async () => {
    const server = await ToolServer.start([], async () => ({ content: "", isError: false, refused: false }));
    try {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
      expect((await fetch(server.url, { method: "POST", headers, body })).status).toBe(401);
      const wrong = await fetch(server.url, { method: "POST", headers: { ...headers, Authorization: "Bearer nope" }, body });
      expect(wrong.status).toBe(401);
      expect(new URL(server.url).hostname).toBe("127.0.0.1");
    } finally {
      await server.close();
    }
  });
});

describe("startCheckProblems", () => {
  const expected = { tools: ["mcp__specloop__read_file"], model: "claude-opus-5-5", effort: "high" };
  const good = {
    tools: ["mcp__specloop__read_file"],
    mcp_servers: [{ name: "specloop", status: "connected" }],
    permissionMode: "dontAsk",
    apiKeySource: "none",
    apiProvider: "firstParty",
    model: "claude-opus-5-5",
    effort: "high",
    skills: [],
    plugins: [{ name: "cc-plugin-privacy", path: "builtin", source: "cc-plugin-privacy@builtin" }],
  };

  it("passes a session that is exactly what specloop asked for", () => {
    expect(startCheckProblems(good, expected)).toEqual([]);
  });

  describe("on what Claude Code 2.1.332 really reports", () => {
    // Recorded with specloop's flags and a dead HTTPS proxy, so no request reached Anthropic.
    const real = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/claude-code-2.1.332-init.json"), "utf8")) as Record<string, unknown>;
    const asked = { tools: real.tools as string[], model: "claude-haiku-5-5", effort: "low" };

    it("passes it, built-in plugins included", () => {
      expect(startCheckProblems(real, asked)).toEqual([]);
    });

    it("stops the session the first smoke run got, where --safe-mode dropped the tool server", () => {
      expect(startCheckProblems({ ...real, tools: [], mcp_servers: [] }, asked)).toEqual([
        "tool mcp__specloop__finish is missing",
        "tool mcp__specloop__list_files is missing",
        "tool mcp__specloop__read_file is missing",
        "tool mcp__specloop__write_file is missing",
        "specloop's tool server is not loaded",
      ]);
    });
  });

  it("names everything that differs", () => {
    expect(
      startCheckProblems(
        {
          ...good,
          tools: ["Read"],
          mcp_servers: [{ name: "github", status: "connected" }],
          permissionMode: "bypassPermissions",
          apiKeySource: "ANTHROPIC_API_KEY",
          apiProvider: "bedrock",
          model: "claude-sonnet-5-5",
          effort: "low",
          plugins: [...good.plugins, { name: "some-plugin", path: "/home/me/plugins/some-plugin", source: "some-plugin@builtin" }],
        },
        expected,
      ),
    ).toEqual([
      "tool Read is available",
      "tool mcp__specloop__read_file is missing",
      "MCP server github is loaded",
      "specloop's tool server is not loaded",
      "permission mode is bypassPermissions, not dontAsk",
      "credentials come from ANTHROPIC_API_KEY, not a Claude subscription login",
      "API provider is bedrock",
      "model is claude-sonnet-5-5, not claude-opus-5-5",
      "effort is low, not high",
      "plugins are loaded: some-plugin",
    ]);
  });
});

describe("claudeCodeStatus", () => {
  const status = async (scenario: object) => {
    const file = join(dir, "status.json");
    await writeFile(file, JSON.stringify(scenario));
    return claudeCodeStatus({ bin: process.execPath, binArgs: [FAKE], env: { FAKE_CLAUDE_SCENARIO: file } });
  };

  it("accepts a new enough Claude Code signed in with a subscription", async () => {
    expect(await status({})).toEqual({ ok: true, version: "2.1.330" });
  });

  it("explains what to fix", async () => {
    expect(await status({ version: "2.1.200" })).toMatchObject({ ok: false, message: expect.stringMatching(/older than 2\.1\.330/) });
    expect(await status({ auth: { loggedIn: false } })).toMatchObject({ ok: false, message: expect.stringMatching(/claude auth login/) });
    expect(await status({ auth: { loggedIn: true, authMethod: "console" } })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/signed in with console, not a Claude subscription/),
    });
    expect(await claudeCodeStatus({ bin: join(dir, "nope") })).toMatchObject({ ok: false, message: expect.stringMatching(/isn't installed/) });
  });

  it("compares versions by number", () => {
    expect(olderVersion("2.1.99", "2.1.330")).toBe(true);
    expect(olderVersion("2.2.0", "2.1.330")).toBe(false);
    expect(olderVersion("2.1.330", "2.1.330")).toBe(false);
  });
});

describe("runFeature on the claude-code backend", () => {
  const ex = (f: string) => readFileSync(join(__dirname, "../../../examples/002-slugify", f), "utf8");

  it("runs the whole loop through Claude Code, with each agent kept to its own folder", async () => {
    const { test, fixed } = demoFiles;
    const tests = [
      ["US1-AS1", 'expect(slugify("Hello World")).toBe("hello-world");'],
      ["US1-AS2", 'expect(slugify("a  --  b!")).toBe("a-b");'],
      ["US1-AS3", 'expect(slugify("Crème brûlée")).toBe("creme-brulee");'],
    ].map(([id, body]) => ({ call: "write_file", input: { path: `tests/${id}.test.ts`, content: test(id!, body!) } }));
    const { loop, recorded } = await fake({
      byRole: {
        "test-agent": [...tests, { call: "list_files" }, { call: "read_file", input: { path: "src/index.ts" } }, { call: "finish", input: { summary: "Tests written." } }],
        builder: [
          { call: "read_file", input: { path: "tests/US1-AS1.test.ts" } },
          { call: "write_file", input: { path: "src/index.ts", content: fixed } },
          { call: "run_check", input: { check: "typecheck" } },
          { call: "finish", input: { summary: "Built." } },
        ],
      },
    });
    const events: RunEvent[] = [];
    const result = await runFeature({
      loop,
      executor: new LocalExecutor(join(__dirname, "../../sandbox")),
      spec: parseSpec(ex("spec.md")),
      plan: ex("plan.md"),
      tasks: parseTasks(ex("tasks.md")),
      onEvent: (e) => events.push(e),
    });

    expect(result.status).toBe("passed");
    expect(events[0]).toMatchObject({ type: "run-start", backend: "claude-code", model: "claude-opus-5-5" });
    const refused = events.filter((e) => e.type === "tool" && e.refused).map((e) => e.type === "tool" && [e.agent, e.name, e.path]);
    expect(refused).toEqual([
      ["test-agent", "read_file", "src/index.ts"],
      ["builder", "read_file", "tests/US1-AS1.test.ts"],
    ]);
    expect(events.find((e) => e.type === "tool" && e.name === "run_check")).toMatchObject({ check: "typecheck", passed: true });
    expect(events.filter((e) => e.type === "agent-end").map((e) => e.type === "agent-end" && [e.agent, e.stop, e.listPriceUsd])).toEqual([
      ["test-agent", "finished", 0.01],
      ["builder", "finished", 0.01],
    ]);
    expect((await recorded()).map((r) => r.role)).toEqual(["test-agent", "builder"]);
  }, 60_000);
});
