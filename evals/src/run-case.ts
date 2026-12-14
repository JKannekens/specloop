import { rm } from "node:fs/promises";
import { runFeature, toolUse, text, type AgentLoop, type Backend, type Block, type LLM, type LLMRequest, type RunEvent, type RunStatus } from "@specloop/agents";
import { Workspace, type Executor } from "@specloop/sandbox";
import type { EvalCase } from "./cases.js";
import { RecordingLLM, RecordingLoop, RunError, type ApiUsage, type CallRecord, type Turn } from "./record.js";

export interface CaseRun {
  /** The builder's src/ and the test agent's tests/, as left at the end of the run. */
  src: Record<string, string>;
  tests: Record<string, string>;
  specloop: { status: RunStatus; iterations: number; vacuous: string[]; clausesPassed?: number; clausesTotal?: number };
  /** Which loop ran the agents: specloop's own on the API, or Claude Code on a subscription. */
  backend: Backend;
  transcript: Turn[];
  events: RunEvent[];
  model?: string;
  usage: ApiUsage;
  agentUsage: Record<"test-agent" | "builder", ApiUsage>;
  stop_reason: string | null;
  llmCalls: number;
  /**
   * One record per model call: agent, duration, stop reason, usage, served model. On the
   * claude-code backend, one per agent attempt.
   */
  calls: CallRecord[];
  toolCalls: number;
  wallSeconds: number;
}

async function readTree(root: string, dir: string): Promise<Record<string, string>> {
  const ws = Workspace.at(root);
  const out: Record<string, string> = {};
  for (const f of await ws.list(dir).catch(() => [])) out[f] = await ws.read(f);
  return out;
}

/**
 * Run specloop's real entry point (runFeature) on one case, exactly as the server would, and
 * collect what the grader and the report need. Throws a RunError (with the usage spent so far)
 * when the run could not finish.
 */
export async function runCase(
  c: EvalCase,
  opts: ({ llm: LLM; loop?: never } | { loop: AgentLoop; llm?: never }) & { executor: Executor; expectModel?: string; deadline?: number },
): Promise<CaseRun> {
  const llm = opts.loop ? new RecordingLoop(opts.loop, opts.deadline) : new RecordingLLM(opts.llm!, opts.deadline);
  const events: RunEvent[] = [];
  const t0 = Date.now();
  let result;
  try {
    result = await runFeature({
      ...(llm instanceof RecordingLoop ? { loop: llm } : { llm }),
      executor: opts.executor,
      spec: c.spec,
      plan: c.plan,
      ...(c.tasks ? { tasks: c.tasks } : {}),
      ...(c.constitution ? { constitution: c.constitution } : {}),
      keepWorkspaces: true,
      onEvent: (e) => events.push(e),
    });
  } catch (e) {
    if (e instanceof RunError) throw e;
    const status = (e as { status?: number }).status;
    throw new RunError(
      `runFeature threw: ${e instanceof Error ? e.message : String(e)}`,
      status ? "api_error" : "harness_error",
      llm.usage(),
      llm.servedModel(),
    );
  }

  const served = llm.servedModels();
  if (opts.expectModel && served.some((m) => m !== opts.expectModel)) {
    throw new RunError(
      `Served model ${served.join(",")} differs from requested ${opts.expectModel}`,
      "serving_substitution",
      llm.usage(),
      llm.servedModel(),
    );
  }

  const src = result.buildDir ? await readTree(result.buildDir, "src") : {};
  const tests = result.testsDir ? await readTree(result.testsDir, "tests") : {};
  await Promise.all(
    [result.buildDir, result.testsDir].flatMap((d) => (d ? [rm(d, { recursive: true, force: true })] : [])),
  );
  // Stopped at the Claude plan's limit: not a result, so the case is run again on resume.
  if (result.status === "rate-limited") {
    const when = result.resetsAt ? `; it resets at ${new Date(result.resetsAt).toISOString()}` : "";
    throw new RunError(`Stopped at the Claude plan's usage limit${when}`, "rate_limited", llm.usage(), llm.servedModel());
  }

  const v = result.verification;
  return {
    src,
    tests,
    specloop: {
      status: result.status,
      iterations: result.iterations,
      vacuous: result.vacuous,
      ...(v ? { clausesPassed: v.passed, clausesTotal: v.total } : {}),
    },
    backend: llm instanceof RecordingLoop ? llm.backend : "api",
    transcript: llm.transcript(),
    events,
    ...(llm.servedModel() ? { model: llm.servedModel()! } : {}),
    usage: llm.usage(),
    agentUsage: { "test-agent": llm.usage("test-agent"), builder: llm.usage("builder") },
    stop_reason: llm.lastStopReason(),
    llmCalls: llm.modelCalls(),
    calls: llm.calls,
    toolCalls: events.filter((e) => e.type === "tool").length,
    wallSeconds: (Date.now() - t0) / 1000,
  };
}

// --- Scripted models for checking the harness without paid calls ---------------------------------

/** The reference test blocks for one clause: the file's preamble plus its `it("<id> …")` blocks. */
export function referenceTestsFor(c: EvalCase, clauseId: string): string {
  const [path, src] = Object.entries(c.referenceTests)[0]!;
  const parts = src.split(/\n(?=it\(")/);
  const preamble = parts[0]!;
  const blocks = parts.slice(1).filter((b) => b.startsWith(`it("${clauseId} `));
  if (!blocks.length) throw new Error(`${c.id}: no reference test for ${clauseId} in ${path}`);
  return [preamble, ...blocks].join("\n");
}

const isFirstTurn = (req: LLMRequest) => req.messages.length === 1;
const finish = (summary: string): Block[] => [toolUse("finish", { summary })];

/**
 * A model that answers with the case's own reference material: the test agent writes the reference
 * tests (split per acceptance clause), the builder writes the reference solution. Every metric should
 * come out perfect.
 */
export function oracleLLM(c: EvalCase): LLM {
  const targets = c.spec.clauses.filter((cl) => cl.kind === "acceptance");
  return scripted((req, isTestAgent) =>
    isTestAgent
      ? [text("Writing the tests."), ...targets.map((t) => toolUse("write_file", { path: `tests/${t.id}.test.ts`, content: referenceTestsFor(c, t.id) }))]
      : [text("Writing the code."), ...Object.entries(c.solution).map(([path, content]) => toolUse("write_file", { path, content }))],
  );
}

/** Correct tests, but a builder that writes a stub exporting nothing useful. Nothing should pass. */
export function nullLLM(c: EvalCase): LLM {
  const targets = c.spec.clauses.filter((cl) => cl.kind === "acceptance");
  return scripted((req, isTestAgent) =>
    isTestAgent
      ? targets.map((t) => toolUse("write_file", { path: `tests/${t.id}.test.ts`, content: referenceTestsFor(c, t.id) }))
      : [toolUse("write_file", { path: "src/index.ts", content: "export {};\n" })],
  );
}

/** Tests that pass without any code (vacuous) and a builder that writes nothing: a false pass. */
export function vacuousLLM(c: EvalCase): LLM {
  const targets = c.spec.clauses.filter((cl) => cl.kind === "acceptance");
  const vacuous = (id: string) => `import { expect, it } from "vitest";\nit("${id} holds", () => {\n  expect(1).toBe(1);\n});\n`;
  return scripted((req, isTestAgent) =>
    isTestAgent
      ? targets.map((t) => toolUse("write_file", { path: `tests/${t.id}.test.ts`, content: vacuous(t.id) }))
      : [toolUse("write_file", { path: "src/index.ts", content: "export {};\n" })],
  );
}

/** A model whose second call fails the way an exhausted API retry does. */
export function failingLLM(c: EvalCase): LLM {
  let calls = 0;
  const inner = oracleLLM(c);
  return {
    model: "scripted",
    async complete(req) {
      if (++calls === 2) throw Object.assign(new Error("529 overloaded_error"), { status: 529 });
      return inner.complete(req);
    },
  };
}

function scripted(first: (req: LLMRequest, isTestAgent: boolean) => Block[]): LLM {
  return {
    model: "scripted",
    async complete(req) {
      const isTestAgent = /^You are the test author/.test(req.system);
      const content = isFirstTurn(req) ? first(req, isTestAgent) : finish("Done.");
      return {
        content,
        stop_reason: "tool_use",
        usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
        model: "scripted",
      };
    },
  };
}
