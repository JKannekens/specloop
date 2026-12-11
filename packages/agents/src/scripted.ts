import type { Block, LLM, LLMRequest, LLMResponse } from "./llm.js";

let n = 0;
export const toolUse = (name: string, input: Record<string, unknown>): Block => ({
  type: "tool_use",
  id: `toolu_${++n}`,
  name,
  input,
});
export const text = (t: string): Block => ({ type: "text", text: t });

type Step = Block[] | ((req: LLMRequest) => Block[]);

/**
 * A fake model that replays scripted turns, picked by which agent is calling
 * (matched on the system prompt). For tests and offline demos: no API key, no cost.
 */
export class ScriptedLLM implements LLM {
  readonly model = "scripted";
  readonly calls: LLMRequest[] = [];
  private readonly queues: { match: RegExp; steps: Step[] }[] = [];

  /** @param delayMs wait this long per call, so demo runs stream like a real model */
  constructor(private readonly delayMs = 0) {}

  on(match: RegExp, ...steps: Step[]): this {
    this.queues.push({ match, steps });
    return this;
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    this.calls.push(structuredClone(req));
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    const q = this.queues.find((q) => q.match.test(req.system) && q.steps.length > 0);
    if (!q) throw new Error(`ScriptedLLM: no step left for system prompt starting "${req.system.slice(0, 40)}"`);
    const step = q.steps.shift()!;
    const content = typeof step === "function" ? step(req) : step;
    return {
      content,
      stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { input_tokens: 1000, output_tokens: 200 },
    };
  }
}
