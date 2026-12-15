import { EventEmitter } from "node:events";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Backend, FileSnapshot, FileStage, RunEvent, RunStatus } from "@specloop/agents";
import { DEFAULT_PROJECT_ID, inside } from "./projects.js";

export type RunMode = "demo" | "claude";
export type RunState = "queued" | "running" | "interrupted" | "crashed" | RunStatus;

export const FINAL_STATES: ReadonlySet<RunState> = new Set([
  "interrupted", "crashed", "passed", "failed", "blocked", "tests-incomplete", "budget-exceeded", "agent-stopped", "stopped",
  "rate-limited",
]);

export const FILE_STAGES: readonly FileStage[] = ["tests", "src"];

/** One saved copy of a run's tests/ or src/, as listed by `GET /runs/:id/files`. */
export interface SnapshotInfo {
  stage: FileStage;
  iteration: number;
  files: string[];
}

export interface RunMeta {
  id: string;
  project: string;
  feature: string;
  mode: RunMode;
  model?: string;
  /**
   * The language and test runner, by name: the project's setting, or the one that fit its files at
   * `baseCommit` when the setting is "auto". Missing on runs from before it was recorded (typescript-vitest).
   */
  toolchain?: string;
  /** Claude found the toolchain, so it can be found again when it stops fitting the project. */
  toolchainFound?: true;
  /** Which agent loop ran the agents. Missing on demo runs and on runs from before the choice existed (API). */
  backend?: Backend;
  state: RunState;
  createdAt: number;
  /** The run's build limit and token budget, from its project's settings. Missing on older runs. */
  limits?: { iterations: number; tokens: number };
  /**
   * The constitution both agents got, relative to the project's folder, or null when the project
   * has none. Missing on runs from before agents got the constitution.
   */
  constitution?: string | null;
  startedAt?: number;
  endedAt?: number;
  /**
   * "project" when the run built on the project's existing code (projects phase 3): it started
   * from `baseCommit`, and its code is a patch (`GET /runs/:id/patch`). Missing on other runs.
   */
  code?: "project";
  /** code "project": the commit the run started from. */
  baseCommit?: string;
  /** code "project": the project had uncommitted changes when the run was created. They aren't in the run. */
  dirty?: boolean;
  /** code "project": the passed run was applied to this new branch of the project's repository. */
  applied?: { branch: string; commit: string; at: number };
  /** Filled in when the run ends. */
  result?: {
    iterations: number;
    passed: number;
    total: number;
    vacuous: string[];
    tokens: { input: number; output: number };
    /** code "project": the project's tests that passed at the base commit and failed at the last verify. */
    regressions?: number;
    /** code "project": files the patch adds, changes or deletes, not counting the acceptance tests. */
    changed?: number;
  };
  error?: string;
  /** When the run ended rate-limited: when the Claude plan's limit resets, in epoch ms, if known. */
  resetsAt?: number;
  /**
   * A queued claude-code run held back because an earlier run hit the plan's limit: it starts at
   * this time (epoch ms) at the earliest, unless the queue is resumed sooner.
   */
  waitingUntil?: number;
  eventCount: number;
}

/** A run event plus its 1-based position in the run, used as the SSE event id. */
export type StoredEvent = RunEvent & { seq: number };

/**
 * Runs on disk, one folder each: meta.json and an append-only events.jsonl.
 * Append-only events make every run replayable, step by step, after the fact.
 */
export class RunStore {
  private readonly meta = new Map<string, RunMeta>();
  private readonly bus = new EventEmitter();
  private writes = new Map<string, Promise<void>>();

  private constructor(readonly dir: string) {
    this.bus.setMaxListeners(0);
  }

  static async open(dir: string): Promise<RunStore> {
    const store = new RunStore(dir);
    await mkdir(dir, { recursive: true });
    for (const id of await readdir(dir)) {
      const raw = await readFile(join(dir, id, "meta.json"), "utf8").catch(() => undefined);
      if (!raw) continue;
      const m = JSON.parse(raw) as RunMeta;
      let changed = false;
      // A run that was queued or running when the server stopped will never finish.
      if (!FINAL_STATES.has(m.state)) {
        m.state = "interrupted";
        m.endedAt ??= Date.now();
        changed = true;
      }
      // Runs saved before projects existed all came from the one implicit project.
      if (!m.project) {
        m.project = DEFAULT_PROJECT_ID;
        changed = true;
      }
      if (changed) await writeFile(join(dir, id, "meta.json"), JSON.stringify(m, null, 2));
      store.meta.set(id, m);
    }
    return store;
  }

  async create(meta: Omit<RunMeta, "eventCount">): Promise<RunMeta> {
    const m: RunMeta = { ...meta, eventCount: 0 };
    await mkdir(join(this.dir, m.id), { recursive: true });
    await writeFile(join(this.dir, m.id, "events.jsonl"), "");
    this.meta.set(m.id, m);
    await this.saveMeta(m);
    return m;
  }

  get(id: string): RunMeta | undefined {
    return this.meta.get(id);
  }

  /** Runs newest first: all of them, or one project's. */
  list(project?: string): RunMeta[] {
    return [...this.meta.values()]
      .filter((m) => project === undefined || m.project === project)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async update(id: string, patch: Partial<RunMeta>): Promise<RunMeta> {
    const m = this.meta.get(id);
    if (!m) throw new Error(`Unknown run ${id}`);
    Object.assign(m, patch);
    await this.saveMeta(m);
    this.bus.emit(`meta:${id}`, m);
    return m;
  }

  /** Append an event. Writes are serialized per run so the file order matches seq. */
  append(id: string, event: RunEvent): Promise<void> {
    const m = this.meta.get(id);
    if (!m) throw new Error(`Unknown run ${id}`);
    const stored: StoredEvent = { ...event, seq: ++m.eventCount };
    const prev = this.writes.get(id) ?? Promise.resolve();
    const next = prev.then(() => appendFile(join(this.dir, id, "events.jsonl"), JSON.stringify(stored) + "\n"));
    this.writes.set(id, next);
    this.bus.emit(`event:${id}`, stored);
    return next;
  }

  /** Wait until all pending writes for a run are on disk. */
  async flush(id: string): Promise<void> {
    await this.writes.get(id);
    const m = this.meta.get(id);
    if (m) await this.saveMeta(m);
  }

  async events(id: string, afterSeq = 0): Promise<StoredEvent[]> {
    await this.writes.get(id);
    const raw = await readFile(join(this.dir, id, "events.jsonl"), "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StoredEvent)
      .filter((e) => e.seq > afterSeq);
  }

  /** Save a copy of the tests after a test-agent attempt, or of the source after a build. */
  async saveFiles(id: string, s: FileSnapshot): Promise<void> {
    if (!this.meta.has(id)) throw new Error(`Unknown run ${id}`);
    const base = this.snapshotDir(id, s.stage, s.iteration);
    await mkdir(base, { recursive: true });
    for (const [path, content] of Object.entries(s.files)) {
      const abs = resolve(base, path);
      if (abs === base || !inside(base, abs)) throw new Error(`Snapshot path leaves its folder: ${path}`);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content);
    }
  }

  /**
   * Save a run's patch against its base commit (code "project"): `withTests` also adds the
   * feature's acceptance tests to the project.
   */
  async savePatch(id: string, patch: string, withTests: boolean): Promise<void> {
    if (!this.meta.has(id)) throw new Error(`Unknown run ${id}`);
    await writeFile(join(this.dir, id, withTests ? "patch-with-tests.diff" : "patch.diff"), patch);
  }

  /** The run's patch, or undefined when it has none. */
  async patch(id: string, withTests: boolean): Promise<string | undefined> {
    if (!this.meta.has(id)) return undefined;
    return readFile(join(this.dir, id, withTests ? "patch-with-tests.diff" : "patch.diff"), "utf8").catch(() => undefined);
  }

  /** A run's snapshots: the tests first, then each build, in order. */
  async snapshots(id: string): Promise<SnapshotInfo[]> {
    const root = join(this.dir, id, "files");
    const out: SnapshotInfo[] = [];
    for (const name of await readdir(root).catch(() => [] as string[])) {
      const m = /^(tests|src)-([1-9]\d*)$/.exec(name);
      if (!m) continue;
      out.push({ stage: m[1] as FileStage, iteration: Number(m[2]), files: await listFiles(join(root, name)) });
    }
    return out.sort((a, b) => FILE_STAGES.indexOf(a.stage) - FILE_STAGES.indexOf(b.stage) || a.iteration - b.iteration);
  }

  /** One file from a snapshot, or undefined when there is no such file. */
  async snapshotFile(id: string, stage: FileStage, iteration: number, path: string): Promise<string | undefined> {
    const base = this.snapshotDir(id, stage, iteration);
    const abs = resolve(base, path);
    if (abs === base || !inside(base, abs)) return undefined;
    return readFile(abs, "utf8").catch(() => undefined);
  }

  private snapshotDir(id: string, stage: FileStage, iteration: number): string {
    return join(this.dir, id, "files", `${stage}-${iteration}`);
  }

  /** Live events and state changes for one run. Returns an unsubscribe function. */
  subscribe(id: string, onEvent: (e: StoredEvent) => void, onMeta?: (m: RunMeta) => void): () => void {
    this.bus.on(`event:${id}`, onEvent);
    if (onMeta) this.bus.on(`meta:${id}`, onMeta);
    return () => {
      this.bus.off(`event:${id}`, onEvent);
      if (onMeta) this.bus.off(`meta:${id}`, onMeta);
    };
  }

  private saveMeta(m: RunMeta): Promise<void> {
    return writeFile(join(this.dir, m.id, "meta.json"), JSON.stringify(m, null, 2));
  }
}

/** Every file under `root`, as sorted paths relative to it with forward slashes. */
async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) out.push(relative(root, abs).split(sep).join("/"));
    }
  };
  await walk(root);
  return out.sort();
}
