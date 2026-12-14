import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../src/api.js";
import { timeOfDay } from "../src/format.js";
import { deriveRun, isStep, latestVerify } from "../src/run-model.js";
import { demoEvents } from "./demo-run.js";

const upTo = (pred: (e: StoredEvent) => boolean) => demoEvents.slice(0, demoEvents.findIndex(pred) + 1);

describe("deriveRun on a recorded demo run", () => {
  const v = deriveRun(demoEvents);

  it("reads the start, the hidden tests and the red check", () => {
    expect(v).toMatchObject({ started: true, targets: ["US1-AS1", "US1-AS2", "US1-AS3"], model: "scripted", sandbox: "local" });
    expect(v.limits).toEqual({ iterations: 4, tokens: 3_000_000 });
    expect(v.tests).toHaveLength(1);
    expect(v.tests[0]).toMatchObject({ state: "done", files: ["tests/US1-AS1.test.ts", "tests/US1-AS2.test.ts", "tests/US1-AS3.test.ts"] });
    expect(v.red).toEqual({ state: "done", vacuous: ["US1-AS3"] });
  });

  it("follows each build through verify", () => {
    expect(v.builds.map((b) => [b.iteration, b.state, b.verify?.passed, b.verify?.total])).toEqual([
      [1, "done", 2, 3],
      [2, "done", 3, 3],
    ]);
    expect(v.builds[0]!.checks).toEqual([{ check: "typecheck", passed: true }]);
    expect(v.builds[1]!.summary).toBe("Collapse runs of separators and trim dashes.");
    expect(latestVerify(v)?.allPassed).toBe(true);
    expect(v.end).toEqual({ status: "passed", iterations: 2, tokens: { input: 7000, output: 1400 } });
    expect(v.tokens).toEqual({ input: 7000, output: 1400 });
    expect(v.active).toBeUndefined();
  });

  it("gives each clause its result per build", () => {
    const row = (id: string) => v.clauses.find((c) => c.id === id)!;
    expect([...row("US1-AS2").byBuild].map(([i, r]) => [i, r.status])).toEqual([
      [1, "failed"],
      [2, "passed"],
    ]);
    expect(row("US1-AS2").latest?.status).toBe("passed");
    expect(row("US1-AS3").vacuous).toBe(true);
    expect(row("US1-AS1").vacuous).toBe(false);
  });

  it("lists refused tool calls: the test agent writing src/, the builder reading tests/", () => {
    expect(v.refused.map((r) => `${r.agent} ${r.name} ${r.path}`)).toEqual([
      "test-agent write_file src/index.ts",
      "builder read_file tests/US1-AS1.test.ts",
    ]);
  });

  it("tells refused calls from ones that just failed, and marks old runs that didn't say", () => {
    const tool = (seq: number, refused: boolean | undefined) =>
      ({ seq, at: demoEvents[0]!.at, type: "tool", agent: "builder", name: "read_file", path: `src/${seq}.ts`, ok: false, ...(refused === undefined ? {} : { refused }) }) as StoredEvent;
    const w = deriveRun([demoEvents[0]!, tool(2, true), tool(3, false), tool(4, undefined)]);
    expect(w.refused.map((r) => [r.seq, r.unsure ?? false])).toEqual([
      [2, false],
      [4, true],
    ]);
    expect(w.timeline.slice(1).map((e) => [e.text, e.tone, e.kind])).toEqual([
      ["⊘ read_file src/2.ts · refused", "bad", "refused"],
      ["✗ read_file src/3.ts · failed", "warn", "other"],
      ["⊘ read_file src/4.ts · refused or failed", "bad", "refused"],
    ]);
  });

  it("builds a timeline without token and file bookkeeping", () => {
    const steps = demoEvents.filter(isStep);
    expect(v.timeline.map((e) => e.seq)).toEqual(steps.map((e) => e.seq));
    expect(v.timeline[0]).toMatchObject({ actor: "system", text: "run started · 3 target clauses", t: 0 });
    expect(v.timeline.filter((e) => e.kind === "verify").map((e) => e.text)).toEqual([
      "verify #1 · 2/3 passed · US1-AS2 failed",
      "verify #2 · 3/3 passed",
    ]);
    expect(v.timeline.filter((e) => e.kind === "refused")).toHaveLength(2);
    expect(v.timeline.find((e) => e.text.startsWith("! red check"))?.text).toBe("! red check: US1-AS3 passes without code");
    expect(v.timeline.at(-1)).toMatchObject({ text: "run passed · 2 builds · 8,400 tokens", tone: "ok" });
  });

  it("drops the feedback block once the run passes", () => {
    expect(v.feedback).toBeUndefined();
  });
});

describe("deriveRun part way through", () => {
  it("shows the feedback the builder gets after a failing verify", () => {
    const v = deriveRun(upTo((e) => e.type === "verify"));
    expect(v.feedback?.iteration).toBe(1);
    expect(v.feedback?.results.map((r) => [r.id, r.failures[0]])).toEqual([["US1-AS2", "AssertionError: expected 'a------b!' to be 'a-b' // Object.is equality"]]);
    expect(v.end).toBeUndefined();
  });

  it("knows which agent is working", () => {
    const testing = deriveRun(upTo((e) => e.type === "tool"));
    expect(testing.active).toEqual({ agent: "test-agent", iteration: 1 });
    expect(testing.tests[0]?.lastTool).toEqual({ name: "write_file", path: "tests/US1-AS1.test.ts" });
    expect(testing.red.state).toBe("pending");

    const red = deriveRun(upTo((e) => e.type === "files"));
    expect(red.active).toBeUndefined();
    expect(red.red.state).toBe("running");

    const second = deriveRun(upTo((e) => e.type === "agent-start" && e.agent === "builder" && e.iteration === 2));
    expect(second.active).toEqual({ agent: "builder", iteration: 2 });
    expect(second.builds.map((b) => b.state)).toEqual(["done", "working"]);
    expect(second.timeline.at(-1)?.text).toBe("attempt 2 started with feedback");
  });

  it("uses the latest usage event for tokens", () => {
    const v = deriveRun(upTo((e) => e.type === "usage"));
    expect(v.tokens).toEqual((demoEvents.find((e) => e.type === "usage") as Extract<StoredEvent, { type: "usage" }>).tokens);
  });
});

describe("deriveRun on runs that end early", () => {
  const at = 1_000;
  it("reports a blocked spec", () => {
    const issue = { level: "error" as const, code: "needs-clarification" as const, message: "expiry period not specified", ref: "FR-003" };
    const v = deriveRun([
      { seq: 1, at, type: "blocked", issues: [issue] },
      { seq: 2, at, type: "run-end", status: "blocked", iterations: 0, tokens: { input: 0, output: 0 } },
    ]);
    expect(v.blocked).toEqual([issue]);
    expect(v.started).toBe(false);
    expect(v.clauses).toEqual([]);
    expect(v.timeline.map((e) => e.text)).toEqual(["⊘ blocked · 1 open issue", "run blocked · 0 builds · 0 tokens"]);
  });

  it("reports tests that never load, and a stop", () => {
    const start = demoEvents[0]!;
    const broken = deriveRun([start, { seq: 2, at, type: "tests-broken", clauses: ["US1-AS2"] }]);
    expect(broken.red).toEqual({ state: "broken", clauses: ["US1-AS2"] });
    expect(broken.clauses.find((c) => c.id === "US1-AS2")?.broken).toBe(true);

    const stopped = deriveRun([
      ...upTo((e) => e.type === "agent-start" && e.agent === "builder"),
      { seq: 99, at, type: "run-end", status: "stopped", iterations: 1, tokens: { input: 1, output: 2 } },
    ]);
    expect(stopped.active).toBeUndefined();
    expect(stopped.timeline.at(-1)).toMatchObject({ text: "run stopped · 1 build · 3 tokens", tone: "" });
  });

  it("reports a claude-code run that hits the subscription's usage limit", () => {
    const resetsAt = Date.UTC(2026, 11, 14, 15, 0);
    const tokens = { input: 10, output: 5 };
    const v = deriveRun([
      { seq: 1, at, type: "run-start", targets: ["US1-AS1"], model: "claude-opus-5-5", backend: "claude-code", sandbox: "docker", limits: { iterations: 4, tokens: 1e6 } },
      { seq: 2, at, type: "agent-start", agent: "test-agent", iteration: 1 },
      { seq: 3, at, type: "plan-usage", agent: "test-agent", status: "allowed", utilization: 0.4 },
      { seq: 4, at, type: "retry", agent: "test-agent", attempt: 1, maxRetries: 10, delayMs: 2000, error: "rate_limit" },
      { seq: 5, at, type: "plan-usage", agent: "test-agent", status: "allowed_warning", utilization: 0.85, resetsAt },
      { seq: 6, at, type: "plan-usage", agent: "test-agent", status: "rejected", resetsAt },
      { seq: 7, at, type: "agent-end", agent: "test-agent", iteration: 1, stop: "rate-limited", turns: 2, summary: "" },
      { seq: 8, at, type: "run-end", status: "rate-limited", iterations: 0, tokens },
    ]);
    expect(v.backend).toBe("claude-code");
    expect(v.planUsage).toEqual({ status: "rejected", resetsAt });
    expect(v.timeline.slice(2).map((e) => [e.text, e.tone])).toEqual([
      ["retrying a model call · rate limit · attempt 1 of 10", "warn"],
      [`plan usage 85% · resets ${timeOfDay(resetsAt)}`, "warn"],
      [`plan limit reached · resets ${timeOfDay(resetsAt)}`, "bad"],
      ["done · 2 turns · hit the Claude plan's usage limit", "warn"],
      ["run rate limited · 0 builds · 15 tokens", "bad"],
    ]);
  });
});
