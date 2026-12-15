import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AUTO_TOOLCHAIN,
  Budget,
  describedToolchain,
  detectToolchain,
  projectToolchains,
  proposeToolchain,
  ToolchainDescription,
  toolchains,
  TRY_CHECKS,
  tryToolchain,
  typescriptVitest,
  type AgentLoop,
  type AgentResult,
  type Backend,
  type ProjectToolchain,
  type ToolchainProposal,
  type TryCheck,
  type TryResult,
} from "@specloop/agents";
import {
  commitFile,
  commitFiles,
  DockerExecutor,
  dockerInstaller,
  dockerProblem,
  headCommit,
  isOfficialImage,
  localInstaller,
  LocalExecutor,
  pinImage,
  prepareDeps,
  snapshotCommit,
  UnknownImageError,
  type Deps,
  type Executor,
  type Installer,
} from "@specloop/sandbox";
import { ConflictError, RunRequestError } from "./errors.js";
import type { Project } from "./projects.js";

/** How often Claude may repair a proposal that failed, after its first one. */
export const MAX_FIXES = 3;
/** The most tokens one search uses, all its rounds together. A project's smaller tokenBudget goes first. */
export const SEARCH_TOKENS = 500_000;
const MAX_LOG = 500;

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

/** What a person approves: the two things that run with network access. */
export interface Approval {
  image: string;
  /** The install command, or null when there's nothing to install. */
  install: string | null;
  at: number;
}

/** A toolchain Claude found, that passed every check. Runs use it from then on. */
export interface FoundToolchain extends ToolchainProposal {
  /** The description's image with its digest, as it was when it was tried. Every run uses this one. */
  image: string;
  /** The commit it was found at. */
  commit: string;
  savedAt: number;
  model: string;
  /** The last time its checks ran. */
  try: ToolchainTry;
}

/**
 * "approval": a proposal waits for the person to approve its image and install command. Nothing
 * holds the queue meanwhile, and it survives a restart.
 */
export type SearchState = "queued" | "reading" | "approval" | "trying" | "found" | "failed" | "stopped" | "interrupted";
const ACTIVE: ReadonlySet<SearchState> = new Set(["queued", "reading", "approval", "trying"]);

export type SearchEvent = { at: number } & (
  | { type: "reading"; round: number }
  | { type: "tool"; name: string; target: string; ok: boolean }
  | { type: "proposed"; round: number; image: string; install: string | null }
  | { type: "approved"; image: string; install: string | null }
  | { type: "tried"; round: number; passed: number; failed: string[]; /** The end of the first failed check's output. */ why?: string }
);

/** Claude working out a project's toolchain: reading, waiting for approval, trying, repairing. */
export interface ToolchainSearch {
  id: string;
  state: SearchState;
  commit: string;
  model: string;
  backend: Backend;
  createdAt: number;
  endedAt?: number;
  /** Proposals so far. */
  round: number;
  /** The last proposal. Approving names its ID, so a newer one is never approved by accident. */
  proposal?: ToolchainProposal & { id: string; officialImage: boolean };
  /** The checks of that proposal done so far. */
  checks: TryCheck[];
  tokens: { input: number; output: number };
  log: SearchEvent[];
  /** Why it failed. */
  error?: string;
  /** "approval": why a proposal that was approved before waits again. */
  notice?: string;
}

/** What's kept for a project, in <toolchainsDir>/<project>.json. */
interface Saved {
  toolchain?: FoundToolchain;
  approved: Approval[];
  search?: ToolchainSearch;
}

/** A toolchain by name. `onProject` is the toolchain itself when the run builds on the project's code. */
export interface PickedToolchain {
  name: string;
  onProject?: ProjectToolchain;
  /** Where the feature's acceptance tests go. */
  acceptanceDir: string;
  /** Claude found it, so it can be found again when it stops fitting. */
  found?: true;
}

export interface ToolchainStatus {
  /** The project's setting: "auto", or a name. */
  toolchain: string;
  /** Where the toolchain of the next run comes from. "none": a run would be refused. */
  source: "settings" | "found" | "built-in" | "none";
  /** Its name, when there is one. */
  name: string | null;
  description: ToolchainDescription | null;
  found: Pick<FoundToolchain, "image" | "pinnedBy" | "basedOn" | "commit" | "savedAt" | "model"> | null;
  try: ToolchainTry | null;
  search: ToolchainSearch | null;
  /** Why Claude can't look for one, or null when it can. */
  cannotFind: string | null;
  /** The most tokens one search uses. */
  tokenLimit: number;
}

export interface ToolchainsConfig {
  /** Folder whose node_modules has vitest + typescript, for the local executor. */
  localDepsDir: string;
  /** Sandbox for Claude runs. Demo runs always use local: their code is fixed and known. */
  sandbox: "docker" | "local";
  /**
   * Where runs on existing code keep each project's installed dependencies, one entry per
   * lockfile. Default: specloop-deps in the system's temp folder.
   */
  depsCacheDir?: string;
  /** Override how a project's dependencies are installed (tests). */
  makeInstaller?: (image: string) => Installer;
  /** Where found toolchains are kept, one file per project. Default: in memory only. */
  toolchainsDir?: string;
  /** The Docker CLI. Default: `docker` on PATH. */
  dockerBin?: string;
}

/** What the run manager does for this class. */
export interface ToolchainsHost {
  /** Runs a job when nothing else is running, before queued runs. */
  enqueue(job: () => Promise<void>): void;
  /** The loop for a project's agents. Throws a RunRequestError when it can't be used now. */
  agentLoop(project: Project): Promise<AgentLoop>;
  /** The Claude plan's limit was reached: hold its runs until it resets. */
  planLimit(resetsAt: number): Promise<void>;
}

/** Each project's toolchain for runs on its own code: which one, whether it works, and finding one. */
export class Toolchains {
  private readonly saved = new Map<string, Saved>();
  /** The last try of toolchains the settings describe, since the server started. */
  private readonly tries = new Map<string, ToolchainTry>();
  private readonly searching = new Map<string, AbortController>();
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    projects: readonly Project[],
    private readonly config: ToolchainsConfig,
    private readonly host: ToolchainsHost,
  ) {
    for (const p of projects) this.saved.set(p.id, this.load(p.id));
  }

  /** The toolchain a run uses. When none fits, the request is refused, before a run exists. */
  async forRun(project: Project, baseCommit: string | undefined): Promise<PickedToolchain> {
    const { toolchain, acceptanceDir } = project.settings;
    // From an empty src/. That includes the built-in demo in a project whose toolchain is for its own code.
    if (!baseCommit) return { name: Object.hasOwn(toolchains, toolchain) ? toolchain : typescriptVitest.name, acceptanceDir };
    if (project.described) return { name: toolchain, onProject: describedToolchain(project.described), acceptanceDir };
    if (toolchain !== AUTO_TOOLCHAIN) return { name: toolchain, onProject: projectToolchains[toolchain]!, acceptanceDir }; // checked when the projects were loaded
    const found = this.saved.get(project.id)?.toolchain;
    if (found) {
      if (this.config.sandbox !== "docker") throw new RunRequestError(`The toolchain Claude found (${found.description.name}) only runs in Docker. ${LOCAL_SANDBOX}`);
      return { name: found.description.name, onProject: describedToolchain(pinned(found)), acceptanceDir: acceptanceDirOf(project, found.description), found: true };
    }
    const r = await this.detect(project, baseCommit);
    if (r.problem !== undefined) throw new RunRequestError(this.config.sandbox === "docker" ? `${r.problem} Or let Claude find it, on the project page.` : r.problem);
    return { name: r.toolchain.name, onProject: r.toolchain, acceptanceDir };
  }

  /** The folder a found toolchain puts acceptance tests in, when the project's settings don't name one. */
  foundAcceptanceDir(project: Project): string | undefined {
    const found = project.described || project.settings.toolchain !== AUTO_TOOLCHAIN ? undefined : this.saved.get(project.id)!.toolchain;
    return project.sources.acceptanceDir === "default" ? found?.description.acceptanceDir : undefined;
  }

  async status(project: Project): Promise<ToolchainStatus> {
    const { toolchain, code } = project.settings;
    const saved = this.saved.get(project.id)!;
    const base = { toolchain, search: saved.search ?? null, found: null, description: null, try: null, tokenLimit: tokenLimitOf(project) };
    if (project.described) {
      return { ...base, source: "settings", name: toolchain, description: project.described, try: this.tries.get(project.id) ?? null, cannotFind: OWN_TOOLCHAIN };
    }
    if (code !== "project") return { ...base, source: "built-in", name: toolchain, cannotFind: EMPTY_CODE };
    if (toolchain !== AUTO_TOOLCHAIN) return { ...base, source: "built-in", name: toolchain, cannotFind: OWN_TOOLCHAIN };
    const local = this.config.sandbox === "docker" ? null : `Finding a toolchain needs Docker. ${LOCAL_SANDBOX}`;
    if (saved.toolchain) {
      const { description, image, pinnedBy, basedOn, commit, savedAt, model } = saved.toolchain;
      const found = { image, ...(pinnedBy ? { pinnedBy } : {}), basedOn, commit, savedAt, model };
      return { ...base, source: "found", name: description.name, description, found, try: saved.toolchain.try, cannotFind: local };
    }
    const r = await this.detect(project, await headCommit(project.root));
    if (r.toolchain) return { ...base, source: "built-in", name: r.toolchain.name, cannotFind: `${r.toolchain.name} is built in and fits this project, so there's nothing to find.` };
    return { ...base, source: "none", name: null, cannotFind: local };
  }

  private async detect(project: Project, commit: string) {
    const { exclude, acceptanceDir } = project.settings;
    const files = new Set(await commitFiles(project.root, commit, exclude));
    return detectToolchain({ files, acceptanceDir, read: (path) => commitFile(project.root, commit, path) });
  }

  /**
   * Checks a described or found toolchain at the commit checked out now, without a model
   * (tryToolchain). Returns at once; status() has the checks as they finish.
   */
  async try(project: Project): Promise<ToolchainTry> {
    const found = project.described || project.settings.toolchain !== AUTO_TOOLCHAIN ? undefined : this.saved.get(project.id)!.toolchain;
    const description = project.described ?? (found && pinned(found));
    if (!description) throw new RunRequestError("This project has no toolchain of its own, so there's nothing to try. The built-in ones are tested with specloop.");
    if (found && this.config.sandbox !== "docker") throw new RunRequestError(`The toolchain Claude found only runs in Docker. ${LOCAL_SANDBOX}`);
    const commit = await headCommit(project.root);
    const last = found ? found.try : this.tries.get(project.id);
    if (last && (last.state === "queued" || last.state === "running")) return last;
    const status: ToolchainTry = {
      state: "queued",
      toolchain: description.name,
      commit,
      sandbox: this.config.sandbox,
      createdAt: Date.now(),
      checks: [],
      samples: description.samples !== undefined,
    };
    if (found) found.try = status;
    else this.tries.set(project.id, status);
    this.host.enqueue(async () => {
      status.state = "running";
      try {
        await this.atCommit(project, commit, async (baseDir, baseFiles) => {
          const result = await this.check(project, description, { baseDir, baseFiles, onCheck: (c) => status.checks.push(c) });
          if (result.suite) status.suite = result.suite;
          status.state = result.ok ? "passed" : "failed";
        });
      } catch (e) {
        status.error = messageOf(e);
        status.state = "failed";
      }
      status.endedAt = Date.now();
      if (found) await this.save(project.id).catch(() => undefined);
    });
    return status;
  }

  /**
   * Lets Claude work out the project's toolchain at the commit checked out now. It reads the files,
   * then waits for the person to approve the install. Returns at once; a search that's going on is
   * returned as it is.
   */
  async find(project: Project): Promise<ToolchainSearch> {
    const { cannotFind, search } = await this.status(project);
    if (cannotFind) throw new RunRequestError(cannotFind);
    if (search && ACTIVE.has(search.state)) return search;
    const problem = await dockerProblem(this.config.dockerBin);
    if (problem) throw new RunRequestError(`Finding a toolchain needs Docker. ${problem}`);
    const loop = await this.host.agentLoop(project);
    const commit = await headCommit(project.root);
    const saved = this.saved.get(project.id)!;
    if (saved.search && ACTIVE.has(saved.search.state)) return saved.search; // started meanwhile
    const next: ToolchainSearch = {
      id: randomUUID(),
      state: "queued",
      commit,
      model: loop.model,
      backend: loop.backend,
      createdAt: Date.now(),
      round: 0,
      checks: [],
      tokens: { input: 0, output: 0 },
      log: [],
    };
    saved.search = next;
    await this.start(project, next, "read");
    return next;
  }

  /** Approves the image and the install command of a search's proposal, and tries it. */
  async approve(project: Project, proposalId: string): Promise<ToolchainSearch> {
    const waiting = () => {
      const s = this.saved.get(project.id)!.search;
      if (s?.state !== "approval" || !s.proposal) throw new ConflictError("No toolchain is waiting for your approval.");
      if (s.proposal.id !== proposalId) throw new ConflictError("This isn't the last proposal any more. Look at the new one first.");
      return s;
    };
    waiting();
    const problem = await dockerProblem(this.config.dockerBin);
    if (problem) throw new RunRequestError(problem);
    const search = waiting();
    const what = installOf(search.proposal!.description);
    const saved = this.saved.get(project.id)!;
    if (!this.approved(project, search.proposal!.description)) saved.approved.push({ ...what, at: Date.now() });
    log(search, { type: "approved", ...what });
    delete search.notice;
    search.state = "queued";
    await this.start(project, search, "try");
    return search;
  }

  /** Ends a search, whatever it's doing. What it was running stops at its next step. */
  async stop(project: Project): Promise<ToolchainSearch> {
    const { search } = this.saved.get(project.id)!;
    if (!search || !ACTIVE.has(search.state)) throw new ConflictError("No search for a toolchain is going on.");
    this.searching.get(project.id)?.abort();
    await this.end(project, search, "stopped");
    return search;
  }

  /** A project's dependencies at a commit, from the cache or installed now, with network access. */
  installDeps(toolchain: ProjectToolchain, image: string, baseDir: string, baseFiles: readonly string[]): Promise<Deps & { cached: boolean }> {
    const docker = this.config.sandbox === "docker";
    return prepareDeps({
      recipe: toolchain.deps,
      snapshotDir: baseDir,
      files: baseFiles,
      cacheDir: this.config.depsCacheDir ?? join(tmpdir(), "specloop-deps"),
      image: docker ? image : "local",
      install: this.config.makeInstaller?.(image) ?? (docker ? dockerInstaller(image, this.config.dockerBin) : localInstaller()),
    });
  }

  /** The sandbox a project's commands run in, without network access. */
  executor(toolchain: ProjectToolchain, image: string, deps: Deps): Executor {
    const { env } = toolchain;
    const { dockerBin } = this.config;
    return this.config.sandbox === "docker"
      ? new DockerExecutor({ image, linkDeps: false, readOnly: deps.paths, writable: deps.scratch, env, ...(dockerBin ? { dockerBin } : {}) })
      : new LocalExecutor(this.config.localDepsDir, env);
  }

  private check(
    project: Project,
    description: ToolchainDescription,
    opts: { baseDir: string; baseFiles: readonly string[]; onCheck: (c: TryCheck) => void; signal?: AbortSignal },
  ): Promise<TryResult> {
    const toolchain = describedToolchain(description);
    return tryToolchain({
      ...opts,
      description,
      acceptanceDir: acceptanceDirOf(project, description),
      suiteTimeoutMs: project.settings.suiteTimeoutSec * 1000,
      install: () => this.installDeps(toolchain, description.image, opts.baseDir, opts.baseFiles),
      executor: (deps) => this.executor(toolchain, description.image, deps),
    });
  }

  /** Runs `work` with the project's files at a commit in a temporary folder. */
  private async atCommit<T>(project: Project, commit: string, work: (baseDir: string, baseFiles: string[]) => Promise<T>): Promise<T> {
    const baseDir = await mkdtemp(join(tmpdir(), "specloop-base-"));
    try {
      return await work(baseDir, await snapshotCommit(project.root, commit, baseDir, project.settings.exclude));
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  }

  /** Queues the rest of a search, from reading or from trying its last proposal. */
  private async start(project: Project, search: ToolchainSearch, from: "read" | "try"): Promise<void> {
    const stop = new AbortController();
    this.searching.set(project.id, stop);
    try {
      await this.save(project.id);
    } catch (e) {
      await this.end(project, search, "failed", messageOf(e)).catch(() => undefined);
      throw e;
    }
    this.host.enqueue(async () => {
      if (stop.signal.aborted) return;
      try {
        await this.atCommit(project, search.commit, (baseDir, baseFiles) => this.search(project, search, from, { baseDir, baseFiles, signal: stop.signal }));
      } catch (e) {
        if (!stop.signal.aborted) await this.end(project, search, "failed", messageOf(e)).catch(() => undefined);
      }
    });
  }

  /** Reads, tries and repairs, until the toolchain is found, the search fails, or a person has to approve. */
  private async search(project: Project, search: ToolchainSearch, from: "read" | "try", at: { baseDir: string; baseFiles: string[]; signal: AbortSignal }): Promise<void> {
    for (let step = from; ; step = "read") {
      at.signal.throwIfAborted();
      if (step === "read") {
        if (!(await this.read(project, search, at))) return;
        if (!this.approved(project, search.proposal!.description)) return this.askApproval(project, search);
      }
      const proposal = search.proposal!;
      search.state = "trying";
      search.checks = [];
      await this.save(project.id);
      const result = await this.tryProposal(project, search, at);
      at.signal.throwIfAborted();
      if (typeof result === "string") return this.askApproval(project, search, result);
      const { image, checked, startedAt } = result;
      const failed = search.checks.filter((c) => !c.ok);
      log(search, {
        type: "tried",
        round: search.round,
        passed: search.checks.length - failed.length,
        failed: failed.map((c) => c.title),
        ...(failed[0] ? { why: failed[0].detail.trim().split("\n").slice(-4).join("\n").slice(-500) } : {}),
      });
      if (checked?.ok) {
        const { description, pinnedBy, basedOn } = proposal;
        this.saved.get(project.id)!.toolchain = {
          description,
          image,
          ...(pinnedBy ? { pinnedBy } : {}),
          basedOn,
          commit: search.commit,
          savedAt: Date.now(),
          model: search.model,
          try: {
            state: "passed",
            toolchain: description.name,
            commit: search.commit,
            sandbox: "docker",
            createdAt: startedAt,
            endedAt: Date.now(),
            checks: search.checks,
            ...(checked.suite ? { suite: checked.suite } : {}),
            samples: true,
          },
        };
        return this.end(project, search, "found");
      }
      if (search.round > MAX_FIXES) {
        return this.end(project, search, "failed", `None of Claude's ${search.round} proposals passed every check. You can finish the last one by hand: put it in "toolchain" in the project's settings.`);
      }
    }
  }

  /** One attempt of the agent. False when the search ended with it. */
  private async read(project: Project, search: ToolchainSearch, at: { baseDir: string; baseFiles: string[]; signal: AbortSignal }): Promise<boolean> {
    search.state = "reading";
    log(search, { type: "reading", round: search.round + 1 });
    await this.save(project.id);
    const loop = await this.host.agentLoop(project);
    const limit = tokenLimitOf(project);
    const budget = new Budget(limit);
    budget.add({ input_tokens: search.tokens.input, output_tokens: search.tokens.output });
    const { proposal, cannot, agent } = await proposeToolchain({
      loop,
      budget,
      baseDir: at.baseDir,
      baseFiles: at.baseFiles,
      ...(project.sources.acceptanceDir === "default" ? {} : { acceptanceDir: project.settings.acceptanceDir }),
      ...(search.proposal ? { fix: { previous: search.proposal, checks: search.checks } } : {}),
      signal: at.signal,
      events: {
        onTool: (name, input, ok) => log(search, { type: "tool", name, target: targetOf(input), ok }),
        onModelCall: () => (search.tokens = { input: budget.input, output: budget.output }),
      },
    });
    at.signal.throwIfAborted();
    if (!proposal) {
      if (agent.stop === "rate-limited" && agent.resetsAt) await this.host.planLimit(agent.resetsAt);
      await this.end(project, search, "failed", cannot ?? whyStopped(agent, limit));
      return false;
    }
    search.round++;
    search.proposal = { ...proposal, id: randomUUID(), officialImage: isOfficialImage(proposal.description.image) };
    search.checks = [];
    log(search, { type: "proposed", round: search.round, ...installOf(proposal.description) });
    return true;
  }

  /** The checks of the last proposal, or why they couldn't run for a reason outside the proposal. */
  private async tryProposal(project: Project, search: ToolchainSearch, at: { baseDir: string; baseFiles: string[]; signal: AbortSignal }): Promise<string | { image: string; checked?: TryResult; startedAt: number }> {
    const startedAt = Date.now();
    const { description } = search.proposal!;
    let image: string;
    try {
      image = await pinImage(description.image, this.config.dockerBin ? { dockerBin: this.config.dockerBin } : {});
    } catch (e) {
      if (!(e instanceof UnknownImageError)) return messageOf(e);
      search.checks.push({ id: "install", title: TRY_CHECKS.install, ok: false, detail: e.message });
      return { image: description.image, startedAt };
    }
    at.signal.throwIfAborted();
    const checked = await this.check(project, { ...description, image }, { ...at, onCheck: (c) => search.checks.push(c) });
    // Docker that went away looks like a failed check, and Claude can't repair that.
    const problem = checked.ok ? undefined : await dockerProblem(this.config.dockerBin);
    return problem ?? { image, checked, startedAt };
  }

  private async askApproval(project: Project, search: ToolchainSearch, notice?: string): Promise<void> {
    this.searching.delete(project.id);
    search.state = "approval";
    if (notice) search.notice = notice;
    await this.save(project.id);
  }

  private async end(project: Project, search: ToolchainSearch, state: "found" | "failed" | "stopped", error?: string): Promise<void> {
    if (!ACTIVE.has(search.state)) return; // stopped meanwhile
    this.searching.delete(project.id);
    search.state = state;
    search.endedAt = Date.now();
    delete search.notice;
    if (error) search.error = error;
    await this.save(project.id);
  }

  /** Whether the person has approved this exact image and install command for the project before. */
  private approved(project: Project, d: ToolchainDescription): boolean {
    const { image, install } = installOf(d);
    return this.saved.get(project.id)!.approved.some((a) => a.image === image && a.install === install);
  }

  private file(projectId: string): string | undefined {
    return this.config.toolchainsDir && join(this.config.toolchainsDir, `${projectId}.json`);
  }

  private load(projectId: string): Saved {
    const file = this.file(projectId);
    let raw: string;
    try {
      if (!file) return { approved: [] };
      raw = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { approved: [] };
      throw e;
    }
    const broken = (why: string) => new Error(`${file}: ${why}\n  Correct it, or delete the file to find the toolchain again.`);
    let saved: Saved;
    try {
      saved = JSON.parse(raw) as Saved;
    } catch (e) {
      throw broken(messageOf(e));
    }
    saved.approved ??= [];
    if (saved.toolchain) {
      const d = ToolchainDescription.safeParse({ ...saved.toolchain.description, image: saved.toolchain.image });
      if (!d.success) throw broken(d.error.issues.map((i) => `${["toolchain.description", ...i.path].join(".")}: ${i.message}`).join("; "));
    }
    const t = saved.toolchain?.try;
    if (t && (t.state === "queued" || t.state === "running")) Object.assign(t, { state: "failed", endedAt: Date.now(), error: "The server stopped during these checks." });
    const s = saved.search;
    if (s && ACTIVE.has(s.state) && s.state !== "approval") {
      // What it was doing is gone. A proposal isn't: it can be tried without reading everything again.
      if (s.proposal && s.state !== "reading") {
        s.state = "approval";
        s.notice = "The server stopped before this proposal was checked.";
      } else {
        s.state = "interrupted";
        s.endedAt = Date.now();
      }
    }
    return saved;
  }

  /** Writes a project's file. One write at a time, and never half a file. */
  private save(projectId: string): Promise<void> {
    const file = this.file(projectId);
    if (!file) return Promise.resolve();
    const next = (this.writes.get(projectId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(`${file}.tmp`, JSON.stringify(this.saved.get(projectId), null, 2));
        await rename(`${file}.tmp`, file);
      });
    this.writes.set(projectId, next);
    return next;
  }
}

const LOCAL_SANDBOX = "This server runs with SPECLOOP_SANDBOX=local, and specloop doesn't run an install that a model wrote directly on your machine.";
const OWN_TOOLCHAIN = `The project's settings name its toolchain. Remove "toolchain" from them to let Claude find one.`;
const EMPTY_CODE = 'Runs of this project start from an empty src/, which is TypeScript only. Set "code" to "project" to build on its own code.';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A found toolchain, with the image it was tried with. */
const pinned = (f: FoundToolchain): ToolchainDescription => ({ ...f.description, image: f.image });

const tokenLimitOf = (project: Project) => Math.min(SEARCH_TOKENS, project.settings.tokenBudget);

const installOf = (d: ToolchainDescription) => ({ image: d.image, install: d.install?.command ?? null });

/** The project's setting goes first, then what the toolchain needs. */
const acceptanceDirOf = (project: Project, d: ToolchainDescription) =>
  project.sources.acceptanceDir === "default" && d.acceptanceDir ? d.acceptanceDir : project.settings.acceptanceDir;

type Logged = SearchEvent extends infer E ? (E extends unknown ? Omit<E, "at"> : never) : never;
function log(search: ToolchainSearch, e: Logged): void {
  if (search.log.length < MAX_LOG) search.log.push({ at: Date.now(), ...e } as SearchEvent);
}

/** The file, folder or text a tool call is about. */
function targetOf(input: Record<string, unknown>): string {
  const v = input.path ?? input.pattern ?? input.dir;
  return typeof v === "string" ? v.slice(0, 200) : "";
}

function whyStopped(agent: AgentResult, limit: number): string {
  switch (agent.stop) {
    case "rate-limited":
      return "Stopped at your Claude plan's usage limit. Start again after it resets.";
    case "budget":
      return `Stopped at the limit of ${limit.toLocaleString("en-US")} tokens for one search.`;
    case "refusal":
      return "Claude declined to continue.";
    default:
      return `Claude stopped without a proposal (${agent.stop}).${agent.summary ? ` Its last message: ${agent.summary.slice(0, 500)}` : ""}`;
  }
}
