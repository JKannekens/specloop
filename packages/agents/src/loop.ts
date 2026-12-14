import type { Block, LLM, LLMResponse, ToolUse } from "./llm.js";

export interface Tool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  run(input: Record<string, unknown>): Promise<string>;
  /** Calling this tool ends the agent's turn successfully. */
  finishes?: boolean;
}

export class ToolError extends Error {}

/** The call broke the agent's rules (a folder outside its scope, a path that escapes the workspace), so it was not run. */
export class ToolRefused extends ToolError {}

/** Token budget shared by every agent in one run. */
export class Budget {
  input = 0;
  output = 0;
  constructor(readonly maxTokens: number) {}
  add(u: { input_tokens: number; output_tokens: number }) {
    this.input += u.input_tokens;
    this.output += u.output_tokens;
  }
  get used() {
    return this.input + this.output;
  }
  get exceeded() {
    return this.used >= this.maxTokens;
  }
}

/**
 * Why an agent attempt ended. "rate-limited": the Claude subscription's usage limit was reached
 * (claude-code backend only).
 */
export type AgentStop =
  | "finished"
  | "end_turn"
  | "max_turns"
  | "budget"
  | "refusal"
  | "max_tokens"
  | "stopped"
  | "rate-limited";

/** Token usage split the way the Messages API reports it. */
export interface UsageDetail {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export interface AgentResult {
  stop: AgentStop;
  turns: number;
  summary: string;
  toolCalls: { name: string; ok: boolean }[];
  /** When stop is "rate-limited": when the limit resets, in epoch milliseconds, if known. */
  resetsAt?: number;
  /**
   * What the attempt's tokens would cost at API list prices, as Claude Code estimates it
   * (claude-code backend only). Not what a subscription is billed.
   */
  listPriceUsd?: number;
  /** The attempt's usage split by cache, as Claude Code reports it (claude-code backend only). */
  usageDetail?: UsageDetail;
  /** The models that served the attempt, as Claude Code reports them (claude-code backend only). */
  models?: string[];
}

/** Claude Code is retrying a model request (claude-code backend only). */
export interface RetryInfo {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  /** Claude Code's error category, for example "rate_limit" or "overloaded". */
  error: string;
}

/** What Claude Code reports about the subscription's usage limit (claude-code backend only). */
export interface PlanUsageInfo {
  status: "allowed" | "allowed_warning" | "rejected";
  /** When the limit window resets, in epoch milliseconds. */
  resetsAt?: number;
  /** Share of the window used, as Claude Code reports it. */
  utilization?: number;
}

export interface AgentEvents {
  /** After each tool call. `output` is what the model gets back. */
  /** `refused` is true when a failed call broke the agent's rules, rather than just going wrong. */
  onTool?(name: string, input: Record<string, unknown>, ok: boolean, output: string, refused: boolean): void;
  onText?(text: string): void;
  /** After each model call, once its tokens are added to the budget. */
  onModelCall?(): void;
  onRetry?(info: RetryInfo): void;
  onPlanUsage?(info: PlanUsageInfo): void;
}

/** What one agent attempt needs, whichever backend runs it. */
export interface AgentRunArgs {
  system: string;
  prompt: string;
  tools: Tool[];
  budget: Budget;
  maxTurns?: number;
  events?: AgentEvents;
  /** Stops the agent: an in-flight model call is aborted and no further tools run. */
  signal?: AbortSignal;
}

/**
 * Runs one agent attempt: the loop around the model, with the given tools. specloop's own loop
 * over the Messages API (apiLoop) or Claude Code (ClaudeCodeLoop). Both give the model exactly
 * the tools passed in and report tool calls the same way, through callTool.
 */
export interface AgentLoop {
  readonly backend: Backend;
  readonly model: string;
  run(args: AgentRunArgs): Promise<AgentResult>;
}

/** Which agent loop runs the agents: specloop's own over the Messages API, or Claude Code. */
export type Backend = "api" | "claude-code";

export const BACKENDS = ["api", "claude-code"] as const satisfies readonly Backend[];

/** specloop's own tool loop over an LLM: the Messages API, or a scripted model in tests. */
export function apiLoop(llm: LLM): AgentLoop {
  return {
    backend: "api",
    model: llm.model,
    run: (args) => runAgent({ llm, ...args }),
  };
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  /** The call broke the agent's rules (ToolRefused), rather than just going wrong. */
  refused: boolean;
}

/** Runs one tool call. A thrown error becomes an error result the model reads; nothing escapes. */
export async function callTool(tool: Tool, input: Record<string, unknown>): Promise<ToolOutcome> {
  try {
    return { content: await tool.run(input), isError: false, refused: false };
  } catch (e) {
    return { content: e instanceof Error ? e.message : String(e), isError: true, refused: e instanceof ToolRefused };
  }
}

/**
 * The standard tool-use loop: call the model, run every tool it asks for, send results back,
 * repeat until it calls a finishing tool, stops on its own, or runs out of turns or budget.
 */
export async function runAgent(args: AgentRunArgs & { llm: LLM }): Promise<AgentResult> {
  const { llm, system, tools, budget, events } = args;
  const maxTurns = args.maxTurns ?? 40;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const messages: { role: "user" | "assistant"; content: string | Block[] }[] = [
    { role: "user", content: args.prompt },
  ];
  const toolCalls: AgentResult["toolCalls"] = [];
  let summary = "";
  const { signal } = args;
  const stopped = (turns: number): AgentResult => ({ stop: "stopped", turns, summary, toolCalls });

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (signal?.aborted) return stopped(turn - 1);
    if (budget.exceeded) return { stop: "budget", turns: turn - 1, summary, toolCalls };

    let res: LLMResponse;
    try {
      res = await llm.complete(
        {
          system,
          messages,
          tools: tools.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
        },
        signal ? { signal } : undefined,
      );
    } catch (e) {
      if (signal?.aborted) return stopped(turn - 1);
      throw e;
    }
    budget.add(res.usage);
    events?.onModelCall?.();
    // A reply that arrived after the stop is not acted on.
    if (signal?.aborted) return stopped(turn);
    messages.push({ role: "assistant", content: res.content });

    for (const b of res.content) {
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        summary = b.text.trim();
        events?.onText?.(summary);
      }
    }

    if (res.stop_reason === "refusal") return { stop: "refusal", turns: turn, summary, toolCalls };

    const uses = res.content.filter((b): b is ToolUse => b.type === "tool_use");
    if (uses.length === 0) {
      if (res.stop_reason === "max_tokens") {
        messages.push({ role: "user", content: "Your reply was cut off. Continue, using smaller steps." });
        continue;
      }
      return { stop: "end_turn", turns: turn, summary, toolCalls };
    }

    // At max_tokens, the block being written when the limit hit is the last one. If that is a
    // tool call, its input is incomplete (the SDK parses partial JSON without complaint), so
    // running it could write half a file. Report it back instead; earlier calls are complete.
    const last = res.content.at(-1);
    const cutOff = res.stop_reason === "max_tokens" && last?.type === "tool_use" ? last : undefined;

    const results: Block[] = [];
    let finished = false;
    for (const use of uses) {
      const tool = byName.get(use.name);
      const input = (use.input ?? {}) as Record<string, unknown>;
      let content: string;
      let isError = false;
      let refused = false;
      if (use === cutOff) {
        content =
          "Your reply hit the output limit while writing this call, so it was not run. " +
          "Send it again with a shorter input, for example by splitting a large file into smaller ones.";
        isError = true;
      } else if (!tool) {
        content = `Unknown tool: ${use.name}`;
        isError = true;
      } else {
        ({ content, isError, refused } = await callTool(tool, input));
        if (!isError && tool.finishes) {
          finished = true;
          if (typeof input.summary === "string") summary = input.summary;
        }
      }
      toolCalls.push({ name: use.name, ok: !isError });
      events?.onTool?.(use.name, input, !isError, content, refused);
      results.push({ type: "tool_result", tool_use_id: use.id, content, ...(isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
    if (finished) return { stop: "finished", turns: turn, summary, toolCalls };
  }
  return { stop: "max_turns", turns: maxTurns, summary, toolCalls };
}
