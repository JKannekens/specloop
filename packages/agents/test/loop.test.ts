import { describe, expect, it } from "vitest";
import {
  Budget,
  checkPassed,
  runAgent,
  ScriptedLLM,
  text,
  toolUse,
  type CallOptions,
  type LLM,
  type LLMRequest,
  type LLMResponse,
  type Tool,
} from "../src/index.js";

const echo: Tool = {
  name: "echo",
  description: "echo",
  input_schema: { type: "object" },
  async run(input) {
    if (input.fail) throw new Error("boom");
    return `echo ${JSON.stringify(input)}`;
  },
};
const finish: Tool = { ...echo, name: "finish", finishes: true, async run() { return "Done."; } };

describe("runAgent", () => {
  it("runs tools, returns results and stops on finish", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", { a: 1 }), toolUse("echo", { fail: true })], [toolUse("finish", { summary: "all good" })]);
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo, finish], budget: new Budget(1e6) });
    expect(r).toMatchObject({ stop: "finished", turns: 2, summary: "all good" });
    expect(r.toolCalls).toEqual([{ name: "echo", ok: true }, { name: "echo", ok: false }, { name: "finish", ok: true }]);
    const results = llm.calls[1]!.messages.at(-1)!.content as unknown as { content: string; is_error?: boolean }[];
    expect(results[0]!.content).toBe('echo {"a":1}');
    expect(results[1]).toMatchObject({ content: "boom", is_error: true });
  });

  it("reports unknown tools back to the model as errors", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("nope", {})], [text("ok, stopping")]);
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6) });
    expect(r.stop).toBe("end_turn");
    expect(r.summary).toBe("ok, stopping");
  });

  it("passes each tool's output to onTool and reports every model call", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", { a: 1 })], [toolUse("finish", {})]);
    const tools: [string, boolean, string][] = [];
    let calls = 0;
    await runAgent({
      llm,
      system: "x",
      prompt: "go",
      tools: [echo, finish],
      budget: new Budget(1e6),
      events: { onTool: (name, _input, ok, output) => tools.push([name, ok, output]), onModelCall: () => calls++ },
    });
    expect(tools).toEqual([
      ["echo", true, 'echo {"a":1}'],
      ["finish", true, "Done."],
    ]);
    expect(calls).toBe(2);
  });

  it("does not call the model once its signal is aborted", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", {})]);
    const stop = new AbortController();
    stop.abort();
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6), signal: stop.signal });
    expect(r).toMatchObject({ stop: "stopped", turns: 0 });
    expect(llm.calls).toHaveLength(0);
  });

  it("aborts an in-flight model call and returns stopped", async () => {
    let seen: AbortSignal | undefined;
    const hanging: LLM = {
      model: "hanging",
      complete: (_req: LLMRequest, opts?: CallOptions) =>
        new Promise<LLMResponse>((_resolve, reject) => {
          seen = opts?.signal;
          opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    };
    const stop = new AbortController();
    const run = runAgent({ llm: hanging, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6), signal: stop.signal });
    await new Promise((r) => setTimeout(r, 10));
    stop.abort();
    expect(await run).toMatchObject({ stop: "stopped", turns: 0 });
    expect(seen).toBe(stop.signal);
  });

  it("stops when the shared budget is spent", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", {})], [toolUse("echo", {})], [toolUse("echo", {})]);
    const budget = new Budget(2000); // each scripted call costs 1200 tokens
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget });
    expect(r.stop).toBe("budget");
    expect(llm.calls).toHaveLength(2);
  });

  it("does not run a tool call that was cut off at max_tokens", async () => {
    const ran: unknown[] = [];
    const spy: Tool = { ...echo, async run(input) { ran.push(input); return "ok"; } };
    const complete = toolUse("echo", { a: 1 });
    const truncated = toolUse("echo", { a: 2, content: "half a fi" });
    const usage = { input_tokens: 100, output_tokens: 100 };
    const replies: LLMResponse[] = [
      { content: [complete, truncated], stop_reason: "max_tokens", usage },
      { content: [toolUse("finish", { summary: "done" })], stop_reason: "tool_use", usage },
    ];
    const calls: LLMRequest[] = [];
    const llm: LLM = {
      model: "fake",
      async complete(req) {
        calls.push(structuredClone(req));
        return replies.shift()!;
      },
    };
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [spy, finish], budget: new Budget(1e6) });
    expect(ran).toEqual([{ a: 1 }]);
    expect(r).toMatchObject({ stop: "finished", turns: 2 });
    expect(r.toolCalls).toEqual([{ name: "echo", ok: true }, { name: "echo", ok: false }, { name: "finish", ok: true }]);
    const results = calls[1]!.messages.at(-1)!.content as unknown as { tool_use_id: string; content: string; is_error?: boolean }[];
    expect(results[0]).toMatchObject({ tool_use_id: complete.id, content: "ok" });
    expect(results[1]).toMatchObject({ tool_use_id: truncated.id, is_error: true });
    expect(results[1]!.content).toMatch(/output limit/);
  });

  it("stops at max turns", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", {})], [toolUse("echo", {})]);
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6), maxTurns: 2 });
    expect(r.stop).toBe("max_turns");
  });
});

describe("checkPassed", () => {
  it("reads run_check's result line", () => {
    expect(checkPassed("typecheck", "typecheck: PASSED\n")).toBe(true);
    expect(checkPassed("typecheck", "typecheck: FAILED (exit 2)\nsrc/index.ts(1,1): error")).toBe(false);
    expect(checkPassed("typecheck", "typecheck: TIMED OUT\n")).toBe(false);
    expect(checkPassed("own_tests", "typecheck: PASSED\n")).toBe(false);
  });
});
