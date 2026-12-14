import type { AgentEvents, AgentLoop, AgentResult, AgentRunArgs, Backend, Block, LLM, LLMRequest, LLMResponse } from "@specloop/agents";

export type AgentKind = "test-agent" | "builder";

/** Usage in the Messages API's own terms: input_tokens excludes the cached parts. */
export interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export interface CallRecord {
  agent: AgentKind;
  ms: number;
  stop_reason: string | null;
  usage: ApiUsage;
  model?: string;
}

/** One turn of a trace, in the shape the eval report reads. */
export interface Turn {
  role: "system" | "user" | "assistant" | "tool_call" | "tool_result";
  content: string;
  name?: string;
  thinking?: string;
}

interface Conversation {
  agent: AgentKind;
  system: string;
  messages: LLMRequest["messages"];
  last?: Block[];
}

export const zeroUsage = (): ApiUsage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
});

export function addUsage(a: ApiUsage, b: ApiUsage): ApiUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    cache_creation_input_tokens: a.cache_creation_input_tokens + b.cache_creation_input_tokens,
  };
}

function toApiUsage(u: LLMResponse["usage"]): ApiUsage {
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  return {
    input_tokens: u.input_tokens - read - write,
    output_tokens: u.output_tokens,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
  };
}

/** An error that carries what a failed run already spent, so the errors sidecar can count it. */
export class RunError extends Error {
  constructor(
    message: string,
    readonly failure_class: string,
    readonly usage: ApiUsage,
    readonly model?: string,
  ) {
    super(message);
  }
}

/**
 * Wraps the model specloop uses and records every call: usage, the served model, and each agent
 * conversation for the trace. Refuses new calls once the case's deadline has passed, so a case the
 * runner has already given up on stops spending.
 */
export class RecordingLLM implements LLM {
  readonly model: string;
  readonly calls: CallRecord[] = [];
  private readonly conversations: Conversation[] = [];

  constructor(
    private readonly inner: LLM,
    private readonly deadline = Infinity,
  ) {
    this.model = inner.model;
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    if (Date.now() >= this.deadline) {
      throw new RunError("Case deadline passed; no further model calls", "timeout", this.usage(), this.servedModel());
    }
    const agent = agentOf(req.system);
    const t0 = Date.now();
    const res = await this.inner.complete(req);
    this.calls.push({
      agent,
      ms: Date.now() - t0,
      stop_reason: res.stop_reason,
      usage: toApiUsage(res.usage),
      ...(res.model ? { model: res.model } : {}),
    });

    // Each agent run is one growing conversation; a new run starts with a different first message.
    const conv = this.conversations.at(-1);
    const same =
      conv &&
      conv.system === req.system &&
      req.messages.length > conv.messages.length &&
      JSON.stringify(req.messages[0]) === JSON.stringify(conv.messages[0]);
    const messages = structuredClone(req.messages);
    if (same) {
      conv.messages = messages;
      conv.last = res.content;
    } else {
      this.conversations.push({ agent, system: req.system, messages, last: res.content });
    }
    return res;
  }

  usage(agent?: AgentKind): ApiUsage {
    return this.calls.filter((c) => !agent || c.agent === agent).reduce((t, c) => addUsage(t, c.usage), zeroUsage());
  }

  /** Every model id the API reported serving. */
  servedModels(): string[] {
    return [...new Set(this.calls.flatMap((c) => (c.model ? [c.model] : [])))];
  }

  servedModel(): string | undefined {
    const models = this.servedModels();
    return models.length === 1 ? models[0] : models.length ? models.join(",") : undefined;
  }

  lastStopReason(): string | null {
    return this.calls.at(-1)?.stop_reason ?? null;
  }

  /** How many model responses the run took. */
  modelCalls(): number {
    return this.calls.length;
  }

  /** All agent conversations, in order, as report turns. */
  transcript(): Turn[] {
    const turns: Turn[] = [];
    for (const conv of this.conversations) {
      turns.push({ role: "system", content: conv.system });
      for (const m of conv.messages) pushMessage(turns, m.role, m.content);
      if (conv.last) pushMessage(turns, "assistant", conv.last);
    }
    return turns;
  }
}

const agentOf = (system: string): AgentKind => (/^You are the test author/.test(system) ? "test-agent" : "builder");

/**
 * The same record for the claude-code backend, where Claude Code runs each agent's loop and
 * specloop sees attempts rather than model calls: one call record per agent attempt, with its usage
 * split by cache and the models that served it, as Claude Code's result reports them, and a trace
 * built from the attempt's prompt, its text and its tool calls.
 */
export class RecordingLoop implements AgentLoop {
  readonly backend: Backend;
  readonly model: string;
  readonly calls: CallRecord[] = [];
  private readonly turns: Turn[] = [];
  private responses = 0;

  constructor(
    private readonly inner: AgentLoop,
    private readonly deadline = Infinity,
  ) {
    this.backend = inner.backend;
    this.model = inner.model;
  }

  async run(args: AgentRunArgs): Promise<AgentResult> {
    if (Date.now() >= this.deadline) {
      throw new RunError("Case deadline passed; no further agent attempts", "timeout", this.usage(), this.servedModel());
    }
    const agent = agentOf(args.system);
    this.turns.push({ role: "system", content: args.system }, { role: "user", content: args.prompt });
    const events: AgentEvents = {
      ...args.events,
      onText: (text) => {
        this.turns.push({ role: "assistant", content: text });
        args.events?.onText?.(text);
      },
      onTool: (name, input, ok, output, refused) => {
        this.turns.push(
          { role: "tool_call", name, content: JSON.stringify(input, null, 2) },
          { role: "tool_result", content: (ok ? "" : "[error] ") + output },
        );
        args.events?.onTool?.(name, input, ok, output, refused);
      },
    };
    const t0 = Date.now();
    const r = await this.inner.run({ ...args, events });
    this.responses += r.turns;
    this.calls.push({
      agent,
      ms: Date.now() - t0,
      stop_reason: r.stop,
      usage: r.usageDetail ?? zeroUsage(),
      ...(r.models?.length ? { model: r.models.join(",") } : {}),
    });
    return r;
  }

  usage(agent?: AgentKind): ApiUsage {
    return this.calls.filter((c) => !agent || c.agent === agent).reduce((t, c) => addUsage(t, c.usage), zeroUsage());
  }

  servedModels(): string[] {
    return [...new Set(this.calls.flatMap((c) => (c.model ? c.model.split(",") : [])))];
  }

  servedModel(): string | undefined {
    const models = this.servedModels();
    return models.length === 1 ? models[0] : models.length ? models.join(",") : undefined;
  }

  lastStopReason(): string | null {
    return this.calls.at(-1)?.stop_reason ?? null;
  }

  /** How many model responses the run took, as Claude Code counted them. */
  modelCalls(): number {
    return this.responses;
  }

  transcript(): Turn[] {
    return [...this.turns];
  }
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : JSON.stringify(b)))
      .join("\n");
  }
  return JSON.stringify(content);
}

function pushMessage(turns: Turn[], role: "user" | "assistant", content: string | Block[]) {
  if (typeof content === "string") {
    turns.push({ role, content });
    return;
  }
  let thinking = "";
  const withThinking = (t: Turn): Turn => {
    if (thinking) t.thinking = thinking;
    thinking = "";
    return t;
  };
  for (const b of content) {
    if (b.type === "thinking") thinking += String(b.thinking ?? "");
    else if (b.type === "redacted_thinking") continue;
    else if (b.type === "text") turns.push(withThinking({ role, content: String(b.text ?? "") }));
    else if (b.type === "tool_use") {
      turns.push(withThinking({ role: "tool_call", name: String(b.name), content: JSON.stringify(b.input, null, 2) }));
    } else if (b.type === "tool_result") {
      turns.push({ role: "tool_result", content: (b.is_error ? "[error] " : "") + blockText(b.content) });
    } else turns.push({ role, content: JSON.stringify(b) });
  }
}
