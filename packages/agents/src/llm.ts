import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { loadConfigWithSource } from "@anthropic-ai/sdk/core/credentials";

export type Block = { type: string; [key: string]: unknown };
export type ToolUse = { type: "tool_use"; id: string; name: string; input: unknown };

export interface LLMRequest {
  system: string;
  messages: { role: "user" | "assistant"; content: string | Block[] }[];
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
}

export interface LLMUsage {
  /** All input tokens, including the cached ones counted separately below. */
  input_tokens: number;
  output_tokens: number;
  /** Part of input_tokens read from the prompt cache, when the model reports it. */
  cache_read_input_tokens?: number;
  /** Part of input_tokens written to the prompt cache, when the model reports it. */
  cache_creation_input_tokens?: number;
}

export interface LLMResponse {
  content: Block[];
  stop_reason: string | null;
  usage: LLMUsage;
  /** The model that actually served the request, when known. */
  model?: string;
}

/** The one thing agents need from a model. Swap in a fake for tests. */
export interface CallOptions {
  /** Aborts the request: `complete` then rejects. */
  signal?: AbortSignal;
}

export interface LLM {
  readonly model: string;
  complete(req: LLMRequest, opts?: CallOptions): Promise<LLMResponse>;
}

export interface ClaudeOptions {
  model: string;
  maxTokens: number;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /** Only to override. By default the SDK finds credentials itself (see claudeCredentialSource). */
  apiKey?: string;
  /** An `ant` CLI profile name. Default: ANTHROPIC_PROFILE, then the CLI's active profile. */
  profile?: string;
}

export type CredentialSource = "api-key" | "auth-token" | "ant-profile";

/**
 * Which credential the Anthropic SDK will use, in its own order of precedence:
 * ANTHROPIC_API_KEY, then ANTHROPIC_AUTH_TOKEN, then the profile saved by `ant auth login`.
 * Returns null when there is none, so callers can fail early with a clear message.
 */
export async function claudeCredentialSource(profile?: string): Promise<CredentialSource | null> {
  if (process.env.ANTHROPIC_API_KEY) return "api-key";
  if (process.env.ANTHROPIC_AUTH_TOKEN) return "auth-token";
  try {
    return (await loadConfigWithSource(profile)) ? "ant-profile" : null;
  } catch {
    return null;
  }
}

export const NO_CREDENTIALS_MESSAGE =
  "No Claude credentials found. Run `ant auth login`, or set ANTHROPIC_API_KEY.";

export const CLAUDE_DEFAULTS: ClaudeOptions = {
  model: "claude-opus-5-5",
  maxTokens: 32_000,
  effort: "high",
};

/**
 * One Anthropic client per credential setup, shared by every ClaudeLLM in this process. The SDK
 * coalesces concurrent token refreshes only within one client. Separate clients holding an expired
 * `ant auth login` token would each send the same refresh token, and since the token endpoint
 * rotates it on use, all but the first refresh fail with invalid_grant.
 */
const clients = new Map<string, Anthropic>();

function sharedClient(apiKey?: string, profile?: string): Anthropic {
  // Everything the SDK reads to pick credentials and endpoints: explicit options plus the environment.
  const env = Object.entries(process.env)
    .filter(([k]) => k.startsWith("ANTHROPIC_") || k === "HOME" || k === "XDG_CONFIG_HOME")
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const key = createHash("sha256").update(JSON.stringify({ apiKey, profile, env })).digest("hex");
  let client = clients.get(key);
  if (!client) {
    // Pass nothing by default: the SDK then tries ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN and
    // finally the `ant auth login` profile, refreshing that login's token as needed.
    client = new Anthropic({ maxRetries: 4, ...(apiKey ? { apiKey } : {}), ...(profile ? { profile } : {}) });
    clients.set(key, client);
  }
  return client;
}

/** Claude via the Anthropic SDK, with adaptive thinking. Retries on 429/5xx are handled by the SDK. */
export class ClaudeLLM implements LLM {
  readonly model: string;
  private readonly client: Anthropic;
  private readonly opts: ClaudeOptions;

  constructor(opts: Partial<ClaudeOptions> = {}) {
    this.opts = { ...CLAUDE_DEFAULTS, ...opts };
    this.model = this.opts.model;
    this.client = sharedClient(this.opts.apiKey, this.opts.profile);
  }

  async complete(req: LLMRequest, opts: CallOptions = {}): Promise<LLMResponse> {
    // Streaming avoids HTTP timeouts on long generations; we only need the final message.
    const stream = this.client.messages.stream(
      {
      model: this.opts.model,
      max_tokens: this.opts.maxTokens,
      thinking: { type: "adaptive" },
      output_config: { effort: this.opts.effort },
      // Cache the long, unchanging system prompt across turns of the same agent.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: req.messages as Anthropic.Messages.MessageParam[],
      tools: req.tools as Anthropic.Messages.Tool[],
      },
      opts.signal ? { signal: opts.signal } : undefined,
    );
    const msg = await stream.finalMessage();
    const cacheRead = msg.usage.cache_read_input_tokens ?? 0;
    const cacheWrite = msg.usage.cache_creation_input_tokens ?? 0;
    return {
      content: msg.content as unknown as Block[],
      stop_reason: msg.stop_reason,
      usage: {
        input_tokens: msg.usage.input_tokens + cacheRead + cacheWrite,
        output_tokens: msg.usage.output_tokens,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
      },
      model: msg.model,
    };
  }
}
