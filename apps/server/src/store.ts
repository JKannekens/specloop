import { EventEmitter } from "node:events";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunEvent, RunStatus } from "@specloop/agents";
import { DEFAULT_PROJECT_ID } from "./projects.js";

export type RunMode = "demo" | "claude";
export type RunState = "queued" | "running" | "interrupted" | "crashed" | RunStatus;

export const FINAL_STATES: ReadonlySet<RunState> = new Set([
  "interrupted", "crashed", "passed", "failed", "blocked", "tests-incomplete", "budget-exceeded", "agent-stopped",
]);

export interface RunMeta {
  id: string;
  project: string;
  feature: string;
  mode: RunMode;
  model?: string;
  state: RunState;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  /** Filled in when the run ends. */
  result?: {
    iterations: number;
    passed: number;
    total: number;
    vacuous: string[];
    tokens: { input: number; output: number };
  };
  error?: string;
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
