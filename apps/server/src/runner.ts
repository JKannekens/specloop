import { randomUUID } from "node:crypto";
import { ClaudeLLM, claudeCredentialSource, NO_CREDENTIALS_MESSAGE, runFeature, slugifyDemo, type LLM, type RunEvent } from "@specloop/agents";
import { DockerExecutor, LocalExecutor, type Executor } from "@specloop/sandbox";
import type { Feature, FeatureRepo } from "./features.js";
import type { RunMeta, RunMode, RunStore } from "./store.js";

export class RunRequestError extends Error {}

export interface RunnerConfig {
  /** Folder whose node_modules has vitest + typescript, for the local executor. */
  localDepsDir: string;
  /** Sandbox for Claude runs. Demo runs always use local: their code is fixed and known. */
  sandbox: "docker" | "local";
  /** Milliseconds per scripted model call in demo mode, so the stream looks like a real run. */
  demoDelayMs: number;
  maxIterations: number;
  maxTokens: number;
  /** Override model creation (tests). */
  makeLLM?: (mode: RunMode, feature: Feature) => LLM;
}

const DEMO_FEATURE = "002-slugify";

/**
 * Starts runs and executes them one at a time (agents are expensive and Docker-heavy).
 * Every event goes to the store first, so live viewers and replays see the same stream.
 */
export class RunManager {
  private queue: { meta: RunMeta; feature: Feature; llm: LLM }[] = [];
  private active: Promise<void> | undefined;

  constructor(
    private readonly store: RunStore,
    private readonly features: FeatureRepo,
    private readonly config: RunnerConfig,
  ) {}

  async start(featureId: string, mode: RunMode): Promise<RunMeta> {
    const feature = this.features.get(featureId);
    if (!feature) throw new RunRequestError(`Unknown feature: ${featureId}`);
    if (mode === "demo" && featureId !== DEMO_FEATURE && !this.config.makeLLM) {
      throw new RunRequestError(`Demo mode replays a scripted run of ${DEMO_FEATURE} only`);
    }
    if (mode === "claude" && !this.config.makeLLM && !(await claudeCredentialSource())) {
      throw new RunRequestError(`Claude mode: ${NO_CREDENTIALS_MESSAGE}`);
    }
    const llm = this.llmFor(mode, feature);
    const meta = await this.store.create({
      id: randomUUID(),
      feature: featureId,
      mode,
      model: llm.model,
      state: "queued",
      createdAt: Date.now(),
    });
    const snapshot = structuredClone(meta); // the queued state, before the run mutates it
    this.queue.push({ meta, feature, llm });
    void this.pump();
    return snapshot;
  }

  /** Resolves when the queue is empty. */
  async idle(): Promise<void> {
    while (this.active) await this.active;
  }

  private llmFor(mode: RunMode, feature: Feature): LLM {
    if (this.config.makeLLM) return this.config.makeLLM(mode, feature);
    return mode === "demo" ? slugifyDemo(this.config.demoDelayMs) : new ClaudeLLM();
  }

  private executorFor(mode: RunMode): Executor {
    if (mode === "demo" || this.config.sandbox === "local") return new LocalExecutor(this.config.localDepsDir);
    return new DockerExecutor();
  }

  private pump(): Promise<void> {
    if (this.active) return this.active;
    this.active = (async () => {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) await this.execute(next);
    })().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }

  private async execute({ meta, feature, llm }: { meta: RunMeta; feature: Feature; llm: LLM }): Promise<void> {
    const { id } = meta;
    await this.store.update(id, { state: "running", startedAt: Date.now() });
    try {
      const result = await runFeature({
        llm,
        executor: this.executorFor(meta.mode),
        spec: feature.spec,
        plan: feature.plan,
        ...(feature.tasks ? { tasks: feature.tasks } : {}),
        maxIterations: this.config.maxIterations,
        maxTokens: this.config.maxTokens,
        onEvent: (e: RunEvent) => void this.store.append(id, e),
      });
      await this.store.flush(id);
      await this.store.update(id, {
        state: result.status,
        endedAt: Date.now(),
        result: {
          iterations: result.iterations,
          passed: result.verification?.passed ?? 0,
          total: result.verification?.total ?? 0,
          vacuous: result.vacuous,
          tokens: result.tokens,
        },
      });
    } catch (e) {
      await this.store.flush(id);
      await this.store.update(id, {
        state: "crashed",
        endedAt: Date.now(),
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}
