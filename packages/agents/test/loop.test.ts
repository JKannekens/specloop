import { describe, expect, it } from "vitest";
import { Budget, runAgent, ScriptedLLM, text, toolUse, type Tool } from "../src/index.js";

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
    const results = llm.calls[1]!.messages.at(-1)!.content as { content: string; is_error?: boolean }[];
    expect(results[0]!.content).toBe('echo {"a":1}');
    expect(results[1]).toMatchObject({ content: "boom", is_error: true });
  });

  it("reports unknown tools back to the model as errors", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("nope", {})], [text("ok, stopping")]);
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6) });
    expect(r.stop).toBe("end_turn");
    expect(r.summary).toBe("ok, stopping");
  });

  it("stops when the shared budget is spent", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", {})], [toolUse("echo", {})], [toolUse("echo", {})]);
    const budget = new Budget(2000); // each scripted call costs 1200 tokens
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget });
    expect(r.stop).toBe("budget");
    expect(llm.calls).toHaveLength(2);
  });

  it("stops at max turns", async () => {
    const llm = new ScriptedLLM().on(/x/, [toolUse("echo", {})], [toolUse("echo", {})]);
    const r = await runAgent({ llm, system: "x", prompt: "go", tools: [echo], budget: new Budget(1e6), maxTurns: 2 });
    expect(r.stop).toBe("max_turns");
  });
});
