import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiLoop,
  ClaudeCodeLoop,
  claudeCodeStatus,
  ClaudeLLM,
  claudeCredentialSource,
  NO_CREDENTIALS_MESSAGE,
  runFeature,
  slugifyDemo,
  toolchains,
  type AgentLoop,
  type LLM,
  type ProjectRun,
  type RunEvent,
} from "@specloop/agents";
import { findConstitution, type Constitution } from "@specloop/core";
import {
  ApplyRefused,
  commitToBranch,
  DockerExecutor,
  hasUncommittedChanges,
  headCommit,
  LocalExecutor,
  makePatch,
  snapshotCommit,
  type Executor,
} from "@specloop/sandbox";
import { RunRequestError } from "./errors.js";
import type { Feature } from "./features.js";
import { DEFAULT_PROJECT_ID, type Project, type ProjectRepo } from "./projects.js";
import type { RunMeta, RunMode, RunStore } from "./store.js";
import { Toolchains, type PickedToolchain, type ToolchainsConfig } from "./toolchains.js";

/** A run that can't be applied to a branch, and why (`POST /runs/:id/apply` answers 409). */
export class ApplyError extends Error {}

export interface RunnerConfig extends ToolchainsConfig {
  /** Milliseconds per scripted model call in demo mode, so the stream looks like a real run. */
  demoDelayMs: number;
  /** Override model creation (tests). */
  makeLLM?: (mode: RunMode, project: Project, feature: Feature) => LLM;
  /** Override the model that finds a project's toolchain (tests). */
  makeFinderLLM?: (project: Project) => LLM;
  /** Override the agent loop of claude-code runs (tests). */
  makeClaudeCodeLoop?: (project: Project) => AgentLoop;
  /** How to start Claude Code for the claude-code backend. Default: `claude` on PATH. */
  claude?: { bin: string; binArgs?: string[]; env?: Record<string, string> };
  /**
   * Whether the server listens on loopback only. The claude-code backend runs on the user's own
   * Claude subscription, which Anthropic's terms allow for personal use only, so it is refused
   * on a server other people can reach. Default false.
   */
  loopbackOnly?: boolean;
  /**
   * How long after the plan's limit resets the held claude-code runs start, so the first one
   * doesn't arrive a moment early. Default one minute.
   */
  resumeMarginMs?: number;
}

/** What the queue is waiting for, if anything. */
export interface QueueStatus {
  /** Queued claude-code runs wait until this time (epoch ms): the plan's limit resets then. */
  pausedUntil?: number;
}

/** Why the claude-code backend is refused on a server that listens beyond loopback. */
export const NOT_LOOPBACK_MESSAGE =
  "The claude-code backend runs on your own Claude subscription, which is for personal, local use. " +
  "Start the server on 127.0.0.1 or ::1 only (HOST), or use the api backend.";

/** The one feature demo mode has a scripted run for. */
const DEMO = { project: DEFAULT_PROJECT_ID, feature: "002-slugify" };

interface QueuedRun {
  meta: RunMeta;
  project: Project;
  feature: Feature;
  toolchain: PickedToolchain;
  /** Read when the run is created, so a later edit doesn't change a queued run. */
  constitution: Constitution | null;
  loop: AgentLoop;
  /** Aborted by stop(), whether the run is still queued or already running. */
  stop: AbortController;
}

/**
 * Starts runs and executes them one at a time (agents are expensive and Docker-heavy).
 * Every event goes to the store first, so live viewers and replays see the same stream.
 */
export class RunManager {
  private queue: QueuedRun[] = [];
  private active: Promise<void> | undefined;
  /** Runs that can still be stopped: queued or running. */
  private readonly stoppable = new Map<string, AbortController>();
  /** Toolchain work that waits for its turn. It goes before queued runs: it's short, and runs depend on it. */
  private readonly jobs: (() => Promise<void>)[] = [];
  readonly toolchains: Toolchains;
  /** Runs being applied to a branch right now. */
  private readonly applying = new Set<string>();
  /**
   * After a claude-code run hits the plan's limit, the other claude-code runs wait until it resets:
   * the limit is per account, so they would stop at once too. API and demo runs go on.
   */
  private pausedUntil: number | undefined;
  private resumeTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: RunStore,
    private readonly projects: ProjectRepo,
    private readonly config: RunnerConfig,
  ) {
    this.toolchains = new Toolchains(projects.list(), config, {
      enqueue: (job) => {
        this.jobs.push(job);
        void this.pump();
      },
      agentLoop: async (project) => {
        if (project.settings.backend === "claude-code" && this.paused()) {
          throw new RunRequestError(`Your Claude plan's usage limit was reached. It resets around ${new Date(this.pausedUntil!).toISOString()}.`);
        }
        await this.checkBackend(project, this.config.makeFinderLLM !== undefined);
        return project.settings.backend === "claude-code" ? this.claudeCodeLoop(project) : apiLoop(this.config.makeFinderLLM?.(project) ?? this.claudeLLM(project));
      },
      planLimit: (resetsAt) => this.pause(resetsAt + this.resumeMarginMs),
    });
  }

  async start(projectId: string, featureId: string, mode: RunMode): Promise<RunMeta> {
    const project = this.projects.get(projectId);
    if (!project) throw new RunRequestError(`Unknown project: ${projectId}`);
    const feature = project.features.get(featureId);
    if (!feature) throw new RunRequestError(`Unknown feature in ${projectId}: ${featureId}`);
    const isDemo = projectId === DEMO.project && featureId === DEMO.feature;
    if (mode === "demo" && !isDemo && !this.config.makeLLM) {
      throw new RunRequestError(`Demo mode replays a scripted run of ${DEMO.feature} in project ${DEMO.project} only`);
    }
    const claudeCode = mode === "claude" && project.settings.backend === "claude-code";
    if (mode === "claude") await this.checkBackend(project, this.config.makeLLM !== undefined);
    // A run on existing code starts from the commit checked out now. The built-in demo is a
    // script for an empty src/, so it stays one.
    const scriptedDemo = mode === "demo" && !this.config.makeLLM;
    let base: Pick<RunMeta, "code" | "baseCommit" | "dirty"> = {};
    if (project.settings.code === "project" && !scriptedDemo) {
      try {
        base = { code: "project", baseCommit: await headCommit(project.root), dirty: await hasUncommittedChanges(project.root) };
      } catch (e) {
        throw new RunRequestError(`Couldn't read the project's commit: ${(e as Error).message}`);
      }
    }
    const toolchain = await this.toolchains.forRun(project, base.baseCommit);
    const loop = claudeCode ? this.claudeCodeLoop(project) : apiLoop(this.llmFor(mode, project, feature));
    const constitution = findConstitution(project.root);
    const meta = await this.store.create({
      id: randomUUID(),
      project: projectId,
      feature: featureId,
      mode,
      model: loop.model,
      toolchain: toolchain.name,
      ...(toolchain.found ? { toolchainFound: true as const } : {}),
      ...(mode === "claude" ? { backend: loop.backend } : {}),
      ...(claudeCode && this.paused() ? { waitingUntil: this.pausedUntil! } : {}),
      limits: { iterations: project.settings.maxIterations, tokens: project.settings.tokenBudget },
      constitution: constitution?.path ?? null,
      ...base,
      state: "queued",
      createdAt: Date.now(),
    });
    const snapshot = structuredClone(meta); // the queued state, before the run mutates it
    const stop = new AbortController();
    this.stoppable.set(meta.id, stop);
    this.queue.push({ meta, project, feature, toolchain, constitution, loop, stop });
    void this.pump();
    return snapshot;
  }

  /**
   * Commits a passed run on existing code to a new branch of its project's repository, at the
   * run's base commit: the change and the feature's acceptance tests, so later runs check them.
   * Nothing is checked out, so the project's working tree and current branch aren't touched.
   */
  async apply(id: string): Promise<RunMeta> {
    const m = this.store.get(id);
    if (!m) throw new ApplyError(`Unknown run ${id}`);
    if (m.code !== "project" || !m.baseCommit) throw new ApplyError("This run didn't build on the project's code, so there's no change to apply");
    if (m.applied) throw new ApplyError(`This run is already applied to ${m.applied.branch}`);
    if (m.state !== "passed") throw new ApplyError(`Only a passed run can be applied. This one ended as ${m.state}.`);
    const project = this.projects.get(m.project);
    if (!project) throw new ApplyError(`The project ${m.project} isn't registered any more`);
    if (this.applying.has(id)) throw new ApplyError("This run is being applied");
    this.applying.add(id);
    try {
      const patch = await this.store.patch(id, true);
      if (patch === undefined) throw new ApplyError("This run has no patch");
      const title = project.features.get(m.feature)?.spec.title;
      const r = m.result;
      const message = [
        `specloop: ${m.feature} (run ${m.id.slice(0, 8)})`,
        "",
        ...(title ? [`${title}.`] : []),
        ...(r ? [`${r.passed} of ${r.total} clauses pass after ${r.iterations} ${r.iterations === 1 ? "build" : "builds"}, with no regressions.`] : []),
        "The feature's acceptance tests are included, so later runs check them too.",
        "",
        `Generated-by: specloop run ${m.id}`,
        "",
      ].join("\n");
      const done = await commitToBranch({ root: project.root, baseCommit: m.baseCommit, branch: `specloop/${m.feature}-${m.id.slice(0, 8)}`, patch, message });
      await this.store.update(id, { applied: { ...done, at: Date.now() } });
      return this.store.get(id)!;
    } catch (e) {
      if (e instanceof ApplyRefused) throw new ApplyError(e.message);
      throw e;
    } finally {
      this.applying.delete(id);
    }
  }

  /**
   * Stops a queued or running run. A queued run ends at once. A running one ends with state
   * "stopped" at its next step: an in-flight model call is aborted, but a running check or
   * verify finishes first. Does nothing for a run that has already ended.
   */
  async stop(id: string): Promise<void> {
    this.stoppable.get(id)?.abort();
    const i = this.queue.findIndex((q) => q.meta.id === id);
    if (i < 0) return;
    this.queue.splice(i, 1);
    this.stoppable.delete(id);
    await this.store.update(id, { state: "stopped", endedAt: Date.now() });
  }

  /** Resolves when no run is running and none can start now (held runs may still be queued). */
  async idle(): Promise<void> {
    while (this.active) await this.active;
  }

  queueStatus(): QueueStatus {
    return this.paused() ? { pausedUntil: this.pausedUntil! } : {};
  }

  /** Ends the pause now: the held claude-code runs start in turn, whether or not the limit has reset. */
  async resume(): Promise<QueueStatus> {
    this.pausedUntil = undefined;
    clearTimeout(this.resumeTimer);
    this.resumeTimer = undefined;
    for (const q of this.queue) {
      if (q.meta.waitingUntil !== undefined) await this.store.update(q.meta.id, { waitingUntil: undefined });
    }
    void this.pump();
    return this.queueStatus();
  }

  private get resumeMarginMs(): number {
    return this.config.resumeMarginMs ?? 60_000;
  }

  private paused(): boolean {
    return this.pausedUntil !== undefined && Date.now() < this.pausedUntil;
  }

  /** Holds the queued claude-code runs until `until`, and starts them then. */
  private async pause(until: number): Promise<void> {
    if (until <= Date.now()) return;
    this.pausedUntil = Math.max(this.pausedUntil ?? 0, until);
    this.armResumeTimer();
    for (const q of this.queue) {
      if (q.loop.backend === "claude-code") await this.store.update(q.meta.id, { waitingUntil: this.pausedUntil });
    }
  }

  private armResumeTimer(): void {
    clearTimeout(this.resumeTimer);
    if (this.pausedUntil === undefined) return;
    // setTimeout can't wait longer than about 24.8 days; a weekly limit stays well inside that,
    // and an early wake-up just waits again.
    const wait = Math.min(Math.max(0, this.pausedUntil - Date.now()), 2 ** 31 - 1);
    this.resumeTimer = setTimeout(() => void (this.paused() ? this.armResumeTimer() : this.resume()), wait);
    this.resumeTimer.unref?.();
  }

  /** The first queued run that may start now. While paused, claude-code runs wait. */
  private next(): QueuedRun | undefined {
    const i = this.queue.findIndex((q) => !(q.loop.backend === "claude-code" && this.paused()));
    return i < 0 ? undefined : this.queue.splice(i, 1)[0];
  }

  /** Refuses a request when the project's backend can't be used. No model calls. `fake`: tests bring their own model. */
  private async checkBackend(project: Project, fake: boolean): Promise<void> {
    if (project.settings.backend === "claude-code") {
      if (!this.config.loopbackOnly) throw new RunRequestError(NOT_LOOPBACK_MESSAGE);
      if (this.config.makeClaudeCodeLoop) return;
      // Free: `claude --version` and `claude auth status`.
      const status = await claudeCodeStatus(this.config.claude ?? {});
      if (!status.ok) throw new RunRequestError(`Claude mode: ${status.message}`);
    } else if (!fake && !(await claudeCredentialSource())) {
      throw new RunRequestError(`Claude mode: ${NO_CREDENTIALS_MESSAGE}`);
    }
  }

  private llmFor(mode: RunMode, project: Project, feature: Feature): LLM {
    if (this.config.makeLLM) return this.config.makeLLM(mode, project, feature);
    if (mode === "demo") return slugifyDemo(this.config.demoDelayMs);
    return this.claudeLLM(project);
  }

  private claudeLLM(project: Project): LLM {
    return new ClaudeLLM({ model: project.settings.model, effort: project.settings.effort });
  }

  private claudeCodeLoop(project: Project): AgentLoop {
    if (this.config.makeClaudeCodeLoop) return this.config.makeClaudeCodeLoop(project);
    return new ClaudeCodeLoop({ ...this.config.claude, model: project.settings.model, effort: project.settings.effort });
  }

  private executorFor(mode: RunMode): Executor {
    if (mode === "demo" || this.config.sandbox === "local") return new LocalExecutor(this.config.localDepsDir);
    return new DockerExecutor();
  }

  private pump(): Promise<void> {
    if (this.active) return this.active;
    this.active = (async () => {
      for (;;) {
        const job = this.jobs.shift();
        const run = job ? undefined : this.next();
        if (job) await job();
        else if (run) await this.execute(run);
        else break;
      }
    })().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }

  private async execute({ meta, project, feature, toolchain, constitution, loop, stop }: QueuedRun): Promise<void> {
    const { id } = meta;
    const { settings } = project;
    if (stop.signal.aborted) {
      // Stopped after it left the queue but before it started.
      this.stoppable.delete(id);
      await this.store.update(id, { state: "stopped", endedAt: Date.now() });
      return;
    }
    await this.store.update(id, { state: "running", startedAt: Date.now(), waitingUntil: undefined });
    let prepared: Prepared | undefined;
    try {
      if (meta.code === "project") prepared = await this.prepareProject(meta, project, feature, toolchain);
      const result = await runFeature({
        loop,
        executor: prepared?.executor ?? this.executorFor(meta.mode),
        spec: feature.spec,
        plan: feature.plan,
        ...(feature.tasks ? { tasks: feature.tasks } : {}),
        ...(constitution ? { constitution: constitution.text } : {}),
        maxIterations: settings.maxIterations,
        maxTokens: settings.tokenBudget,
        ...(prepared ? { project: prepared.run } : { toolchain: toolchains[toolchain.name]! }),
        ...(feature.docs.length ? { docs: feature.docs } : {}),
        onEvent: (e: RunEvent) => void this.store.append(id, e),
        onFiles: (s) => this.store.saveFiles(id, s),
        signal: stop.signal,
      });
      // A run on existing code: its change as a patch, with and without the acceptance tests.
      let changed = 0;
      if (prepared && (result.changes || result.acceptanceTests)) {
        const files = result.changes?.files ?? {};
        const deleted = result.changes?.deleted ?? [];
        await this.store.savePatch(id, await makePatch(prepared.run.baseDir, files, deleted), false);
        await this.store.savePatch(id, await makePatch(prepared.run.baseDir, { ...files, ...result.acceptanceTests }, deleted), true);
        changed = Object.keys(files).length + deleted.length;
      }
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
          ...(prepared ? { regressions: result.regressions?.length ?? 0, changed } : {}),
        },
        ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}),
      });
      if (result.status === "rate-limited" && meta.backend === "claude-code" && result.resetsAt) {
        await this.pause(result.resetsAt + this.resumeMarginMs);
      }
    } catch (e) {
      await this.store.flush(id);
      await this.store.update(id, {
        state: "crashed",
        endedAt: Date.now(),
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      this.stoppable.delete(id);
      if (prepared) await rm(prepared.run.baseDir, { recursive: true, force: true });
    }
  }

  /**
   * A run on existing code: the project's files at the run's commit, its dependencies (installed
   * once per lockfile, with network access, before any agent starts), and the sandbox to run in.
   */
  private async prepareProject(meta: RunMeta, project: Project, feature: Feature, picked: PickedToolchain): Promise<Prepared> {
    const toolchain = picked.onProject!;
    const s = project.settings;
    const emit = (e: Record<string, unknown>) => this.store.append(meta.id, { at: Date.now(), ...e } as RunEvent);
    const seconds = (since: number) => Math.round((Date.now() - since) / 1000);
    const baseDir = await mkdtemp(join(tmpdir(), "specloop-base-"));
    try {
      let t = Date.now();
      const baseFiles = await snapshotCommit(project.root, meta.baseCommit!, baseDir, s.exclude);
      await emit({ type: "prepare", step: "snapshot", commit: meta.baseCommit, files: baseFiles.length, seconds: seconds(t) });

      t = Date.now();
      const image = await toolchain.image({ dir: baseDir, files: baseFiles }, { node: s.node });
      const deps = await this.toolchains.installDeps(toolchain, image, baseDir, baseFiles);
      await emit({ type: "prepare", step: "dependencies", cached: deps.cached, seconds: seconds(t) });

      const executor = this.toolchains.executor(toolchain, image, deps);
      const run: ProjectRun = {
        toolchain,
        baseDir,
        baseFiles,
        deps,
        featureId: feature.id,
        acceptanceDir: picked.acceptanceDir,
        checks: s.checks,
        protect: s.protect,
        specsDir: project.specsDir,
        suiteTimeoutMs: s.suiteTimeoutSec * 1000,
      };
      return { run, executor };
    } catch (e) {
      await rm(baseDir, { recursive: true, force: true });
      throw e;
    }
  }
}

interface Prepared {
  run: ProjectRun;
  executor: Executor;
}
