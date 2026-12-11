import Anthropic from "@anthropic-ai/sdk";

export type Block = { type: string; [key: string]: unknown };
export type ToolUse = { type: "tool_use"; id: string; name: string; input: unknown };

export interface LLMRequest {
  system: string;
  messages: { role: "user" | "assistant"; content: string | Block[] }[];
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
}

export interface LLMResponse {
  content: Block[];
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
}

/** The one thing agents need from a model. Swap in a fake for tests. */
export interface LLM {
  readonly model: string;
  complete(req: LLMRequest): Promise<LLMResponse>;
}

export interface ClaudeOptions {
  model: string;
  maxTokens: number;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  apiKey?: string;
}

export const CLAUDE_DEFAULTS: ClaudeOptions = {
  model: "claude-opus-5-5",
  maxTokens: 32_000,
  effort: "high",
};

/** Claude via the Anthropic SDK, with adaptive thinking. Retries on 429/5xx are handled by the SDK. */
export class ClaudeLLM implements LLM {
  readonly model: string;
  private readonly client: Anthropic;
  private readonly opts: ClaudeOptions;

  constructor(opts: Partial<ClaudeOptions> = {}) {
    this.opts = { ...CLAUDE_DEFAULTS, ...opts };
    this.model = this.opts.model;
    this.client = new Anthropic({ apiKey: this.opts.apiKey ?? process.env.ANTHROPIC_API_KEY, maxRetries: 4 });
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    // Streaming avoids HTTP timeouts on long generations; we only need the final message.
    const stream = this.client.messages.stream({
      model: this.opts.model,
      max_tokens: this.opts.maxTokens,
      thinking: { type: "adaptive" },
      output_config: { effort: this.opts.effort },
      // Cache the long, unchanging system prompt across turns of the same agent.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: req.messages as Anthropic.Messages.MessageParam[],
      tools: req.tools as Anthropic.Messages.Tool[],
    });
    const msg = await stream.finalMessage();
    return {
      content: msg.content as unknown as Block[],
      stop_reason: msg.stop_reason,
      usage: {
        input_tokens:
          msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0),
        output_tokens: msg.usage.output_tokens,
      },
    };
  }
}
