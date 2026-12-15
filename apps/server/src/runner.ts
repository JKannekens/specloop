import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiLoop,
  AUTO_TOOLCHAIN,
  ClaudeCodeLoop,
  claudeCodeStatus,
  ClaudeLLM,
  claudeCredentialSource,
  describedToolchain,
  detectToolchain,
  NO_CREDENTIALS_MESSAGE,
  projectToolchains,
  runFeature,
  slugifyDemo,
  toolchains,
  tryToolchain,
  typescriptVitest,
  type AgentLoop,
  type LLM,
  type ProjectRun,
  type ProjectToolchain,
  type RunEvent,
  type TryCheck,
  type TryResult,
} from "@specloop/agents";
import { findConstitution, type Constitution } from "@specloop/core";
import {
  ApplyRefused,
  commitFile,
  commitFiles,
  commitToBranch,
  DockerExecutor,
  dockerInstaller,
  hasUncommittedChanges,
  headCommit,
  localInstaller,
  LocalExecutor,
  makePatch,
  prepareDeps,
  snapshotCommit,
  type Deps,
  type Executor,
  type Installer,
} from "@specloop/sandbox";
import type { Feature } from "./features.js";
import { DEFAULT_PROJECT_ID, type Project, type ProjectRepo } from "./projects.js";
import type { RunMeta, RunMode, RunStore } from "./store.js";

export class RunRequestError extends Error {}

/** A run that can't be applied to a branch, and why (`POST /runs/:id/apply` answers 409). */
export class ApplyError extends Error {}

export interface RunnerConfig {
  /** Folder whose node_modules has vitest + typescript, for the local executor. */
  localDepsDir: string;
  /** Sandbox for Claude runs. Demo runs always use local: their code is fixed and known. */
  sandbox: "docker" | "local";
  /** Milliseconds per scripted model call in demo mode, so the stream looks like a real run. */
  demoDelayMs: number;
  /** Override model creation (tests). */
  makeLLM?: (mode: RunMode, project: Project, feature: Feature) => LLM;
  /**
   * Where runs on existing code keep each project's installed dependencies, one entry per
   * lockfile. Default: specloop-deps in the system's temp folder.
   */
  depsCacheDir?: string;
  /** Override how a project's dependencies are installed (tests). */
  makeInstaller?: (image: string) => Installer;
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

/** A toolchain by name. `onProject` is the toolchain itself when the run builds on the project's code. */
interface PickedToolchain {
  name: string;
  onProject?: ProjectToolchain;
}

/** The checks of a project's described toolchain at one commit: queued, running or done. */
export interface ToolchainTry {
  state: "queued" | "running" | "passed" | "failed";
  toolchain: string;
  commit: string;
  sandbox: "docker" | "local";
  createdAt: number;
  endedAt?: number;
  /** The checks done so far. */
  checks: TryCheck[];
  suite?: TryResult["suite"];
  /** Whether the description has samples. Without them, only the install and the project's tests are checked. */
  samples: boolean;
  /** Why the checks stopped, when that isn't a failed check. */
  error?: string;
}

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
  /** Toolchain checks that wait for their turn. They go before queued runs: they're short, and runs depend on them. */
  private readonly tryQueue: (() => Promise<void>)[] = [];
  /** The last try of each project's toolchain, since the server started. */
  private readonly tries = new Map<string, ToolchainTry>();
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
  ) {}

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
    if (claudeCode) {
      if (!this.config.loopbackOnly) throw new RunRequestError(NOT_LOOPBACK_MESSAGE);
      if (!this.config.makeClaudeCodeLoop) {
        // Free: `claude --version` and `claude auth status`, no model call.
        const status = await claudeCodeStatus(this.config.claude ?? {});
        if (!status.ok) throw new RunRequestError(`Claude mode: ${status.message}`);
      }
    } else if (mode === "claude" && !this.config.makeLLM && !(await claudeCredentialSource())) {
      throw new RunRequestError(`Claude mode: ${NO_CREDENTIALS_MESSAGE}`);
    }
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
    const toolchain = await this.toolchainFor(project, base.baseCommit);
    const loop = claudeCode ? this.claudeCodeLoop(project) : apiLoop(this.llmFor(mode, project, feature));
    const constitution = findConstitution(project.root);
    const meta = await this.store.create({
      id: randomUUID(),
      project: projectId,
      feature: featureId,
      mode,
      model: loop.model,
      toolchain: toolchain.name,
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

  /**
   * The name of the toolchain a run uses. With "auto" it's the one that fits the project's files at
   * the base commit. When none does, the request is refused, before a run exists.
   */
  private async toolchainFor(project: Project, baseCommit: string | undefined): Promise<PickedToolchain> {
    const { toolchain, exclude, acceptanceDir } = project.settings;
    // From an empty src/. That includes the built-in demo in a project whose toolchain is for its own code.
    if (!baseCommit) return { name: Object.hasOwn(toolchains, toolchain) ? toolchain : typescriptVitest.name };
    if (project.described) return { name: toolchain, onProject: describedToolchain(project.described) };
    if (toolchain !== AUTO_TOOLCHAIN) return { name: toolchain, onProject: projectToolchains[toolchain]! }; // checked when the projects were loaded
    const files = new Set(await commitFiles(project.root, baseCommit, exclude));
    const found = await detectToolchain({ files, acceptanceDir, read: (path) => commitFile(project.root, baseCommit, path) });
    if (found.problem !== undefined) throw new RunRequestError(found.problem);
    return { name: found.toolchain.name, onProject: found.toolchain };
  }

  /** The last try of a project's toolchain since the server started, if any. */
  toolchainTry(projectId: string): ToolchainTry | undefined {
    return this.tries.get(projectId);
  }

  /**
   * Checks a project's described toolchain at the commit checked out now, without a model
   * (tryToolchain). Returns at once; toolchainTry has the checks as they finish.
   */
  async tryToolchain(projectId: string): Promise<ToolchainTry> {
    const project = this.projects.get(projectId);
    if (!project) throw new RunRequestError(`Unknown project ${projectId}`);
    const { described } = project;
    if (!described) throw new RunRequestError("This project doesn't describe its own toolchain, so there's nothing to try. The built-in ones are tested with specloop.");
    const last = this.tries.get(projectId);
    if (last && (last.state === "queued" || last.state === "running")) return last;
    const status: ToolchainTry = {
      state: "queued",
      toolchain: described.name,
      commit: await headCommit(project.root),
      sandbox: this.config.sandbox === "docker" ? "docker" : "local",
      createdAt: Date.now(),
      checks: [],
      samples: described.samples !== undefined,
    };
    this.tries.set(projectId, status);
    this.tryQueue.push(async () => {
      status.state = "running";
      const toolchain = describedToolchain(described);
      const baseDir = await mkdtemp(join(tmpdir(), "specloop-base-"));
      try {
        const baseFiles = await snapshotCommit(project.root, status.commit, baseDir, project.settings.exclude);
        const image = await toolchain.image({ dir: baseDir, files: baseFiles }, { node: project.settings.node });
        const result = await tryToolchain({
          description: described,
          baseDir,
          baseFiles,
          acceptanceDir: project.settings.acceptanceDir,
          suiteTimeoutMs: project.settings.suiteTimeoutSec * 1000,
          install: () => this.installDeps(toolchain, image, baseDir, baseFiles),
          executor: (deps) => this.projectExecutor(toolchain, image, deps),
          onCheck: (c) => status.checks.push(c),
        });
        if (result.suite) status.suite = result.suite;
        status.state = result.ok ? "passed" : "failed";
      } catch (e) {
        status.error = e instanceof Error ? e.message : String(e);
        status.state = "failed";
      } finally {
        status.endedAt = Date.now();
        await rm(baseDir, { recursive: true, force: true });
      }
    });
    void this.pump();
    return status;
  }

  /** A project's dependencies at a commit, from the cache or installed now, with network access. */
  private installDeps(toolchain: ProjectToolchain, image: string, baseDir: string, baseFiles: readonly string[]): Promise<Deps & { cached: boolean }> {
    const docker = this.config.sandbox === "docker";
    return prepareDeps({
      recipe: toolchain.deps,
      snapshotDir: baseDir,
      files: baseFiles,
      cacheDir: this.config.depsCacheDir ?? join(tmpdir(), "specloop-deps"),
      image: docker ? image : "local",
      install: this.config.makeInstaller?.(image) ?? (docker ? dockerInstaller(image) : localInstaller()),
    });
  }

  /** The sandbox a project's commands run in, without network access. */
  private projectExecutor(toolchain: ProjectToolchain, image: string, deps: Deps): Executor {
    const { env } = toolchain;
    return this.config.sandbox === "docker"
      ? new DockerExecutor({ image, linkDeps: false, readOnly: deps.paths, writable: deps.scratch, env })
      : new LocalExecutor(this.config.localDepsDir, env);
  }

  private llmFor(mode: RunMode, project: Project, feature: Feature): LLM {
    if (this.config.makeLLM) return this.config.makeLLM(mode, project, feature);
    if (mode === "demo") return slugifyDemo(this.config.demoDelayMs);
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
        const check = this.tryQueue.shift();
        const run = check ? undefined : this.next();
        if (check) await check();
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
      if (meta.code === "project") prepared = await this.prepareProject(meta, project, feature, toolchain.onProject!);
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
        await this.pause(result.resetsAt + (this.config.resumeMarginMs ?? 60_000));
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
  private async prepareProject(meta: RunMeta, project: Project, feature: Feature, toolchain: ProjectToolchain): Promise<Prepared> {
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
      const deps = await this.installDeps(toolchain, image, baseDir, baseFiles);
      await emit({ type: "prepare", step: "dependencies", cached: deps.cached, seconds: seconds(t) });

      const executor = this.projectExecutor(toolchain, image, deps);
      const run: ProjectRun = {
        toolchain,
        baseDir,
        baseFiles,
        deps,
        featureId: feature.id,
        acceptanceDir: s.acceptanceDir,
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
