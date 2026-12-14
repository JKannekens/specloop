import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ClaudeOptions } from "./llm.js";
import {
  callTool,
  type AgentLoop,
  type AgentResult,
  type AgentRunArgs,
  type AgentStop,
  type PlanUsageInfo,
  type UsageDetail,
} from "./loop.js";
import { TOOL_SERVER_NAME, ToolServer } from "./tool-server.js";

/**
 * The oldest Claude Code this backend runs with: the version its flags were checked against.
 * See docs/design/claude-code-backend.md.
 */
export const MIN_CLAUDE_CODE_VERSION = "2.1.330";

export interface ClaudeCodeOptions {
  model: string;
  effort: ClaudeOptions["effort"];
  /** The Claude Code binary. Default "claude", found on PATH. */
  bin?: string;
  /** Arguments that go before Claude Code's own, e.g. a script when `bin` is node (tests). */
  binArgs?: string[];
  /** Extra environment variables for Claude Code. Credential and provider variables are dropped. */
  env?: Record<string, string>;
  /** No output from Claude Code for this long fails the attempt. Default 10 minutes. */
  idleTimeoutMs?: number;
  /** How long Claude Code may keep going after the agent calls finish. Default 60 seconds. */
  afterFinishMs?: number;
}

/**
 * Environment variables passed on to Claude Code. Everything else is left out, above all
 * ANTHROPIC_API_KEY: in `claude -p` a key in the environment is always used, which would bill API
 * credit instead of the subscription.
 */
const PASSED_ENV = [
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR",
  // Where Claude Code keeps its config and sign-in, when not ~/.claude.
  "CLAUDE_CONFIG_DIR",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS",
  // Lets a Windows claude.exe run from WSL.
  "WSL_DISTRO_NAME", "WSL_INTEROP",
];

/** Never passed to Claude Code, even through `env`: they choose credentials, provider or effort. */
const DROPPED_ENV = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CODE_EFFORT_LEVEL$|CLAUDE_CODE_SIMPLE$)/;

export function claudeCodeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASSED_ENV) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) if (!DROPPED_ENV.test(k)) env[k] = v;
  // A run must not update the binary it was checked against.
  env.DISABLE_AUTOUPDATER = "1";
  // Keep CLAUDE.md files, auto memory and Claude Code's bundled skills out of the agent's context.
  // The working folder is empty anyway, but a CLAUDE.md in ~/.claude would otherwise load.
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS = "1";
  return env;
}

/** The arguments for one agent attempt. The prompt goes in on stdin. */
export function claudeCodeArgs(o: { model: string; effort: string; systemFile: string; mcpFile: string; maxTurns: number }): string[] {
  return [
    "-p",
    "--output-format", "stream-json", "--verbose",
    "--model", o.model,
    "--effort", o.effort,
    "--system-prompt-file", o.systemFile,
    // No built-in tools at all: no Read, Edit, Bash. The agent's only tools are specloop's.
    "--tools", "",
    "--mcp-config", o.mcpFile,
    "--strict-mcp-config",
    "--allowedTools", `mcp__${TOOL_SERVER_NAME}__*`,
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    // Leave out the user's own settings files, and with them their hooks, plugins and MCP servers.
    // Not --safe-mode: it also drops the --mcp-config server, so the agent would have no tools.
    // CLAUDE.md, memory and bundled skills are switched off in the environment (claudeCodeEnv).
    "--restricted",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--max-turns", String(o.maxTurns),
  ];
}

type Json = Record<string, unknown>;
const isBuiltinPlugin = (p: unknown): boolean => {
  const { path, source } = obj(p);
  return path === "builtin" && typeof source === "string" && source.endsWith("@builtin");
};
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : String(obj(x).name ?? x))) : []);

/**
 * What is wrong with a session, judged from Claude Code's `system`/`init` message. Empty when it
 * is exactly what specloop asked for: only its own tools, only its tool server, no prompts, the
 * subscription login, the requested model.
 */
export function startCheckProblems(init: Json, expected: { tools: string[]; model: string; effort: string }): string[] {
  const problems: string[] = [];
  const tools = strs(init.tools);
  for (const t of tools) if (!expected.tools.includes(t)) problems.push(`tool ${t} is available`);
  for (const t of expected.tools) if (!tools.includes(t)) problems.push(`tool ${t} is missing`);

  const servers = Array.isArray(init.mcp_servers) ? init.mcp_servers.map(obj) : [];
  for (const s of servers) {
    if (s.name !== TOOL_SERVER_NAME) problems.push(`MCP server ${String(s.name)} is loaded`);
    else if (s.status !== "connected") problems.push(`specloop's tool server is ${String(s.status)}`);
  }
  if (!servers.some((s) => s.name === TOOL_SERVER_NAME)) problems.push("specloop's tool server is not loaded");

  if (init.permissionMode !== "dontAsk") problems.push(`permission mode is ${String(init.permissionMode)}, not dontAsk`);
  // "none" is a claude.ai login: no API key in use. Anything else would bill API credit.
  if (init.apiKeySource !== "none") problems.push(`credentials come from ${String(init.apiKeySource)}, not a Claude subscription login`);
  if (init.apiProvider !== undefined && init.apiProvider !== "firstParty") problems.push(`API provider is ${String(init.apiProvider)}`);
  if (init.model !== expected.model) problems.push(`model is ${String(init.model)}, not ${expected.model}`);
  if (typeof init.effort === "string" && init.effort !== expected.effort) problems.push(`effort is ${init.effort}, not ${expected.effort}`);
  // Plugins built into Claude Code itself (`path: "builtin"`, `source: "…@builtin"`) load even in
  // --safe-mode, and which ones depends on the version and the account. They are part of the
  // unmodified binary, and a tool one added would show in `tools` above. Any other plugin is the
  // user's own.
  const plugins = (Array.isArray(init.plugins) ? init.plugins : []).filter((p) => !isBuiltinPlugin(p));
  if (plugins.length) problems.push(`plugins are loaded: ${strs(plugins).join(", ")}`);
  const skills = strs(init.skills);
  if (skills.length) problems.push(`skills are loaded: ${skills.join(", ")}`);
  return problems;
}

/** The start check failed: Claude Code is not set up the way this backend needs. */
export class ClaudeCodeSetupError extends Error {}

/** Epoch milliseconds from a time Claude Code may give in seconds or milliseconds. */
function epochMs(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return undefined;
  return v < 1e12 ? v * 1000 : v;
}

function planUsage(info: Json): PlanUsageInfo | undefined {
  const status = info.status;
  if (status !== "allowed" && status !== "allowed_warning" && status !== "rejected") return undefined;
  const resetsAt = epochMs(info.resetsAt);
  return {
    status,
    ...(resetsAt ? { resetsAt } : {}),
    ...(typeof info.utilization === "number" ? { utilization: info.utilization } : {}),
  };
}

/**
 * Runs each agent attempt in Claude Code (`claude -p`), on the Claude subscription it is signed
 * in with. Claude Code runs the loop, but has none of its own tools: the agent's tools are served
 * to it over MCP from this process, so scope checks, path checks and sandboxed checks are the same
 * code as on the API backend. See docs/design/claude-code-backend.md.
 */
export class ClaudeCodeLoop implements AgentLoop {
  readonly backend = "claude-code" as const;
  readonly model: string;

  constructor(private readonly opts: ClaudeCodeOptions) {
    this.model = opts.model;
  }

  async run(args: AgentRunArgs): Promise<AgentResult> {
    const { budget, events, signal } = args;
    const toolCalls: AgentResult["toolCalls"] = [];
    let summary = "";
    let finished = false;
    if (signal?.aborted) return { stop: "stopped", turns: 0, summary, toolCalls };

    let afterFinish: NodeJS.Timeout | undefined;
    let stopProcess: () => void = () => {};
    const dir = await mkdtemp(join(tmpdir(), "specloop-cc-"));
    let server: ToolServer | undefined;
    try {
      server = await ToolServer.start(args.tools, async (tool, input) => {
        const out = await callTool(tool, input);
        toolCalls.push({ name: tool.name, ok: !out.isError });
        events?.onTool?.(tool.name, input, !out.isError, out.content, out.refused);
        if (!out.isError && tool.finishes && !finished) {
          finished = true;
          if (typeof input.summary === "string") summary = input.summary;
          // Claude Code usually ends with one short reply after this; don't wait long for it.
          afterFinish = setTimeout(() => stopProcess(), this.opts.afterFinishMs ?? 60_000);
        }
        return out;
      });
      const tools = server;
      const systemFile = join(dir, "system.md");
      const mcpFile = join(dir, "mcp.json");
      const cwd = join(dir, "cwd");
      await writeFile(systemFile, args.system, { mode: 0o600 });
      await writeFile(mcpFile, tools.mcpConfig(), { mode: 0o600 });
      await mkdir(cwd);

      const child = spawn(
        this.opts.bin ?? "claude",
        [
          ...(this.opts.binArgs ?? []),
          ...claudeCodeArgs({ model: this.opts.model, effort: this.opts.effort, systemFile, mcpFile, maxTurns: args.maxTurns ?? 40 }),
        ],
        // Its own process group, so stopping it stops anything it started.
        { cwd, env: claudeCodeEnv(this.opts.env), stdio: ["pipe", "pipe", "pipe"], detached: true },
      );

      let stopped: { stop: AgentStop; resetsAt?: number } | undefined;
      let failure: Error | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      stopProcess = () => {
        tools.stopAccepting();
        if (child.exitCode !== null || child.signalCode !== null || killTimer) return;
        const kill = (sig: NodeJS.Signals) => {
          try {
            process.kill(-child.pid!, sig);
          } catch {
            /* already gone */
          }
        };
        kill("SIGTERM");
        killTimer = setTimeout(() => kill("SIGKILL"), 5_000);
      };
      const end = (why: { stop: AgentStop; resetsAt?: number } | Error) => {
        if (stopped || failure) return;
        if (why instanceof Error) failure = why;
        else stopped = why;
        stopProcess();
      };

      const onAbort = () => end({ stop: "stopped" });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();

      const idleMs = this.opts.idleTimeoutMs ?? 10 * 60_000;
      let idle: NodeJS.Timeout | undefined;
      const resetIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(
          () => end(new Error(`Claude Code wrote nothing for ${Math.round(idleMs / 1000)} s, so it was stopped`)),
          idleMs,
        );
      };
      resetIdle();

      let stderr = "";
      child.stderr.on("data", (c: Buffer) => {
        stderr = (stderr + c.toString("utf8")).slice(-4000);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(args.prompt);

      const exited = new Promise<number | null>((resolve) => {
        child.on("error", (e) => {
          end(new Error(`Could not start Claude Code (${this.opts.bin ?? "claude"}): ${e.message}`));
          resolve(null);
        });
        child.on("close", (code) => resolve(code));
      });

      const expectedTools = args.tools.map((t) => `mcp__${TOOL_SERVER_NAME}__${t.name}`);
      let initChecked = false;
      let refusal = false;
      let result: Json | undefined;
      let listPriceUsd: number | undefined;
      // Usage counted per model response. Claude Code can write one response as several lines.
      const counted = new Map<string, { input: number; output: number }>();
      // The same, split by cache, and the models that answered: for callers that price a run.
      const details = new Map<string, UsageDetail>();
      const served = new Set<string>();
      const total = { input: 0, output: 0 };
      const addUsage = (input: number, output: number) => {
        if (input <= 0 && output <= 0) return;
        budget.add({ input_tokens: Math.max(0, input), output_tokens: Math.max(0, output) });
        total.input += Math.max(0, input);
        total.output += Math.max(0, output);
        events?.onModelCall?.();
        if (budget.exceeded) end({ stop: "budget" });
      };

      const handle = (m: Json) => {
        if (stopped || failure) return;
        const type = m.type;
        if (type === "system" && m.subtype === "init") {
          const problems = startCheckProblems(m, { tools: expectedTools, model: this.opts.model, effort: this.opts.effort });
          if (problems.length) end(new ClaudeCodeSetupError(`claude-code start check failed: ${problems.join("; ")}`));
          initChecked = true;
          return;
        }
        if (type === "system" && m.subtype === "api_retry") {
          events?.onRetry?.({
            attempt: num(m.attempt),
            maxRetries: num(m.max_retries),
            delayMs: num(m.retry_delay_ms),
            error: typeof m.error === "string" ? m.error : "unknown",
          });
          return;
        }
        if (type === "rate_limit_event") {
          const raw = obj(m.rate_limit_info);
          const info = planUsage(raw);
          if (!info) return;
          events?.onPlanUsage?.(info);
          // Past the limit Claude Code would wait for hours, or go on with usage credits if they are
          // on (`isUsingOverage`), which would be billed. Stop instead.
          if (info.status === "rejected" || raw.isUsingOverage === true) {
            end({ stop: "rate-limited", ...(info.resetsAt ? { resetsAt: info.resetsAt } : {}) });
          }
          return;
        }
        if (type === "assistant") {
          if (!initChecked) {
            end(new ClaudeCodeSetupError("claude-code start check failed: Claude Code answered before reporting its setup"));
            return;
          }
          const msg = obj(m.message);
          const id = typeof msg.id === "string" ? msg.id : `line-${counted.size}`;
          const u = obj(msg.usage);
          const input = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
          const output = num(u.output_tokens);
          const prev = counted.get(id) ?? { input: 0, output: 0 };
          counted.set(id, { input: Math.max(prev.input, input), output: Math.max(prev.output, output) });
          const d = details.get(id);
          details.set(id, {
            input_tokens: Math.max(d?.input_tokens ?? 0, num(u.input_tokens)),
            output_tokens: Math.max(d?.output_tokens ?? 0, output),
            cache_read_input_tokens: Math.max(d?.cache_read_input_tokens ?? 0, num(u.cache_read_input_tokens)),
            cache_creation_input_tokens: Math.max(d?.cache_creation_input_tokens ?? 0, num(u.cache_creation_input_tokens)),
          });
          if (typeof msg.model === "string" && msg.model) served.add(msg.model);
          if (msg.stop_reason === "refusal") refusal = true;
          for (const b of Array.isArray(msg.content) ? msg.content.map(obj) : []) {
            if (b.type === "text" && typeof b.text === "string" && b.text.trim() && !finished) {
              summary = b.text.trim();
              events?.onText?.(summary);
            }
          }
          addUsage(input - prev.input, output - prev.output);
          return;
        }
        if (type === "result") result = m;
      };

      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      for await (const line of lines) {
        resetIdle();
        if (!line.trim()) continue;
        let m: Json;
        try {
          m = obj(JSON.parse(line));
        } catch {
          continue; // not a stream-json line
        }
        handle(m);
      }
      const code = await exited;
      clearTimeout(idle);
      clearTimeout(killTimer);
      clearTimeout(afterFinish);
      signal?.removeEventListener("abort", onAbort);

      // Per response, until the result's totals replace it. Its output counts are only each
      // response's opening figure (see the design doc's smoke run 2).
      let usageDetail = sumDetails([...details.values()]);
      if (result) {
        // modelUsage covers every call, internal ones such as compaction included.
        const modelUsage = Object.entries(obj(result.modelUsage)).map(([model, v]) => [model, obj(v)] as const);
        const fromResult = sumDetails(
          modelUsage.map(([, mu]) => ({
            input_tokens: num(mu.inputTokens),
            output_tokens: num(mu.outputTokens),
            cache_read_input_tokens: num(mu.cacheReadInputTokens),
            cache_creation_input_tokens: num(mu.cacheCreationInputTokens),
          })),
        );
        for (const [model] of modelUsage) served.add(model);
        const input = fromResult.input_tokens + fromResult.cache_read_input_tokens + fromResult.cache_creation_input_tokens;
        if (!stopped && !failure) addUsage(input - total.input, fromResult.output_tokens - total.output);
        if (modelUsage.length) usageDetail = fromResult;
        if (typeof result.total_cost_usd === "number") listPriceUsd = result.total_cost_usd;
      }
      const base = {
        turns: counted.size,
        summary,
        toolCalls,
        ...(listPriceUsd !== undefined ? { listPriceUsd } : {}),
        usageDetail,
        ...(served.size ? { models: [...served] } : {}),
      };

      if (failure) throw failure;
      if (stopped) return { ...base, ...stopped };
      if (finished) return { ...base, stop: "finished" };
      if (result) {
        const subtype = result.subtype;
        const text = typeof result.result === "string" ? result.result : "";
        if (subtype === "error_max_turns") return { ...base, stop: "max_turns" };
        if (subtype === "error_max_budget_usd") return { ...base, stop: "budget" };
        if (subtype === "success" && result.is_error === true) {
          if (/usage limit|rate limit/i.test(text)) return { ...base, stop: "rate-limited" };
          throw new Error(`Claude Code failed: ${text || "no message"}`);
        }
        if (subtype === "success") return { ...base, stop: refusal ? "refusal" : "end_turn" };
        const errors = strs(result.errors).join("; ");
        throw new Error(`Claude Code failed (${String(subtype)}): ${errors || text || "no message"}`);
      }
      if (refusal) return { ...base, stop: "refusal" };
      throw new Error(`Claude Code exited (code ${code ?? "none"}) without a result${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
    } finally {
      clearTimeout(afterFinish);
      await server?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function sumDetails(list: UsageDetail[]): UsageDetail {
  const t: UsageDetail = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  for (const d of list) {
    t.input_tokens += d.input_tokens;
    t.output_tokens += d.output_tokens;
    t.cache_read_input_tokens += d.cache_read_input_tokens;
    t.cache_creation_input_tokens += d.cache_creation_input_tokens;
  }
  return t;
}

export type ClaudeCodeStatus = { ok: true; version: string } | { ok: false; message: string };

/** Whether `a` is an older version than `b` (dotted numbers). */
export function olderVersion(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

function capture(bin: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; err?: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (out += c.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, out, err: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/**
 * Checks, without any model call, that Claude Code is installed, new enough and signed in with a
 * Claude subscription (`claude --version`, `claude auth status`).
 */
export async function claudeCodeStatus(opts: Pick<ClaudeCodeOptions, "bin" | "binArgs" | "env"> = {}): Promise<ClaudeCodeStatus> {
  const bin = opts.bin ?? "claude";
  const pre = opts.binArgs ?? [];
  const env = claudeCodeEnv(opts.env);
  const v = await capture(bin, [...pre, "--version"], env);
  if (v.err) return { ok: false, message: `Claude Code (${bin}) isn't installed or can't start: ${v.err}. Install it and run \`claude auth login\`, or set SPECLOOP_CLAUDE_BIN.` };
  const version = /(\d+\.\d+\.\d+)/.exec(v.out)?.[1];
  if (v.code !== 0 || !version) return { ok: false, message: `\`${bin} --version\` failed: ${v.out.trim().slice(0, 300)}` };
  if (olderVersion(version, MIN_CLAUDE_CODE_VERSION)) {
    return { ok: false, message: `Claude Code ${version} is older than ${MIN_CLAUDE_CODE_VERSION}, the oldest this backend runs with. Run \`claude update\`.` };
  }
  const s = await capture(bin, [...pre, "auth", "status"], env);
  let status: Json;
  try {
    status = obj(JSON.parse(s.out));
  } catch {
    return { ok: false, message: `\`${bin} auth status\` didn't answer with JSON: ${s.out.trim().slice(0, 300)}` };
  }
  if (status.loggedIn !== true) return { ok: false, message: "Claude Code isn't signed in. Run `claude auth login` with your Claude subscription." };
  if (status.authMethod !== "claude.ai") {
    return {
      ok: false,
      message: `Claude Code is signed in with ${String(status.authMethod)}, not a Claude subscription. The claude-code backend runs on a subscription; for API credit, use the api backend.`,
    };
  }
  return { ok: true, version };
}
