import type { FileStage, RunEvent, RunStatus } from "@specloop/agents";
import type { Issue, ParsedSpec, ParsedTasks } from "@specloop/core";

/**
 * Response shapes of the specloop server (apps/server). Types from @specloop/agents and
 * @specloop/core are imported as types only, so none of their code ends up in the bundle.
 * Keep RunMeta and RunState in step with apps/server/src/store.ts.
 */

export const API = (import.meta.env.VITE_SPECLOOP_API ?? "http://127.0.0.1:4317").replace(/\/+$/, "");

export type RunMode = "demo" | "claude";
export type RunState = "queued" | "running" | "interrupted" | "crashed" | RunStatus;

export const FINAL_STATES: ReadonlySet<RunState> = new Set<RunState>([
  "interrupted", "crashed", "passed", "failed", "blocked", "tests-incomplete", "budget-exceeded", "agent-stopped", "stopped",
  "rate-limited",
]);

export const isFinal = (state: RunState) => FINAL_STATES.has(state);

export interface RunMeta {
  id: string;
  project: string;
  feature: string;
  mode: RunMode;
  model?: string;
  /** The language and test runner the run used. Missing on older runs, which all used typescript-vitest. */
  toolchain?: string;
  /** Claude found that toolchain, so it can be found again when it stops fitting. */
  toolchainFound?: true;
  /** Which agent loop ran the agents. Missing on demo runs and older runs, which ran on the API. */
  backend?: "api" | "claude-code";
  /** A rate-limited run: when the Claude plan's limit resets (epoch ms), if known. */
  resetsAt?: number;
  /** A queued claude-code run waiting for the plan's limit to reset: it starts at this time (epoch ms). */
  waitingUntil?: number;
  state: RunState;
  createdAt: number;
  limits?: { iterations: number; tokens: number };
  /** The constitution both agents got, relative to the project's folder. Missing on older runs. */
  constitution?: string | null;
  /** "project": the run built on the project's existing code, from `baseCommit`, and its code is a patch. */
  code?: "project";
  baseCommit?: string;
  /** The project had uncommitted changes when the run was created; they aren't in the run. */
  dirty?: boolean;
  /** A passed run on existing code that was applied: the new branch and its commit. */
  applied?: { branch: string; commit: string; at: number };
  startedAt?: number;
  endedAt?: number;
  result?: {
    iterations: number;
    passed: number;
    total: number;
    vacuous: string[];
    tokens: { input: number; output: number };
    /** code "project": the project's tests that passed at the base commit and failed at the last verify. */
    regressions?: number;
    /** code "project": files the patch adds, changes or deletes. */
    changed?: number;
  };
  error?: string;
  eventCount: number;
}

export type StoredEvent = RunEvent & { seq: number };

/** A run's patch against its base commit (code "project"), with or without the acceptance tests. */
export const patchUrl = (id: string, withTests: boolean) => `${API}/runs/${encodeURIComponent(id)}/patch${withTests ? "?tests=1" : ""}`;

export interface RunSettings {
  /** "auto" on projects that build on their own code: each run picks it from the project's files. */
  toolchain: string;
  /** "api" or "claude-code". Missing from servers older than the claude-code backend. */
  backend?: string;
  model: string;
  effort: string;
  maxIterations: number;
  tokenBudget: number;
  /** "empty" or "project" (runs build on the project's code). Missing from older servers. */
  code?: "empty" | "project";
  /** code "project": where each feature's acceptance tests go. */
  acceptanceDir?: string;
}

/** Where a setting's value came from: `.specloop/projects.json`, a server env var, the toolchain Claude found, or the package default. */
export type SettingSource = "project" | "env" | "toolchain" | "default";

export interface ProjectSummary {
  id: string;
  name: string;
  toolchain: string;
  features: number;
  lastRun: RunMeta | null;
}

export interface ProjectDetail {
  id: string;
  name: string;
  specsDir: string;
  settings: RunSettings;
  /** Missing from servers older than the dashboard. */
  sources?: Partial<Record<keyof RunSettings, SettingSource>>;
  constitution: string | null;
  features: number;
}

/** The parts of a described toolchain the dashboard shows. */
export interface ToolchainDescription {
  name: string;
  image: string;
  install?: { command: string; inputs: string[]; folders: string[] };
  suite: { run: string; report: string };
  acceptance: { run: string; report: string };
  testFiles: string[];
  protect?: string[];
}

export interface ToolchainCheck {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
}

export interface ToolchainTry {
  state: "queued" | "running" | "passed" | "failed";
  toolchain: string;
  commit: string;
  sandbox: "docker" | "local";
  createdAt: number;
  endedAt?: number;
  checks: ToolchainCheck[];
  suite?: { passed: number; failed: number; failing: string[] };
  samples: boolean;
  error?: string;
}

/** What was read or run for a proposal, and what for the person who approves it. */
export interface ToolchainSource {
  /** The file that pins the versions. Missing when there's nothing to install. */
  pinnedBy?: string;
  basedOn: { file: string; shows: string }[];
}

export type ToolchainSearchEvent = { at: number } & (
  | { type: "reading"; round: number }
  | { type: "tool"; name: string; target: string; ok: boolean }
  | { type: "proposed"; round: number; image: string; install: string | null }
  | { type: "approved"; image: string; install: string | null }
  | { type: "tried"; round: number; passed: number; failed: string[]; why?: string }
);

/** Claude working out a project's toolchain. "approval": it waits for you. */
export interface ToolchainSearch {
  id: string;
  state: "queued" | "reading" | "approval" | "trying" | "found" | "failed" | "stopped" | "interrupted";
  commit: string;
  model: string;
  backend: "api" | "claude-code";
  createdAt: number;
  endedAt?: number;
  round: number;
  proposal?: ToolchainSource & { id: string; description: ToolchainDescription; officialImage: boolean };
  checks: ToolchainCheck[];
  tokens: { input: number; output: number };
  log: ToolchainSearchEvent[];
  error?: string;
  notice?: string;
}

/** Keep in step with ToolchainStatus in apps/server/src/toolchains.ts. */
export interface ProjectToolchain {
  toolchain: string;
  /** Where the next run's toolchain comes from. "none": a run would be refused. */
  source: "settings" | "found" | "built-in" | "none";
  name: string | null;
  /** Null when the project uses a built-in toolchain. */
  description: ToolchainDescription | null;
  /** Set when Claude found it. `image` has its digest. */
  found: (ToolchainSource & { image: string; commit: string; savedAt: number; model: string }) | null;
  /** The last try. */
  try: ToolchainTry | null;
  search: ToolchainSearch | null;
  /** Why Claude can't look for one, or null when it can. */
  cannotFind: string | null;
  tokenLimit: number;
}

export interface FeatureSummary {
  id: string;
  title: string;
  stories: number;
  clauses: number;
  tasks: number;
  blocked: boolean;
}

export interface Feature {
  id: string;
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  issues: Issue[];
}

export interface SnapshotInfo {
  stage: FileStage;
  iteration: number;
  files: string[];
}

/** The server answered with an error status. `message` is the server's own explanation. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The server couldn't be reached at all. */
export class OfflineError extends Error {
  constructor() {
    super(`Can't reach the specloop server at ${API.replace(/^https?:\/\//, "")}`);
  }
}

const enc = encodeURIComponent;

async function call(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(API + path, init);
  } catch {
    throw new OfflineError();
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(body.error ?? `The server answered ${res.status}`, res.status);
  }
  return res;
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await call(path, init)).json() as Promise<T>;

export const api = {
  projects: () => json<ProjectSummary[]>("/projects"),
  project: (id: string) => json<ProjectDetail>(`/projects/${enc(id)}`),
  toolchain: (id: string) => json<ProjectToolchain>(`/projects/${enc(id)}/toolchain`),
  /** Check the project's own toolchain. No model calls. */
  tryToolchain: (id: string) => json<ToolchainTry>(`/projects/${enc(id)}/toolchain/try`, { method: "POST" }),
  /** Let Claude work out the toolchain. It reads the project, then waits for approveToolchain. */
  findToolchain: (id: string) => json<ToolchainSearch>(`/projects/${enc(id)}/toolchain/find`, { method: "POST" }),
  /** Approve one proposal's image and install command, which then run. */
  approveToolchain: (id: string, proposal: string) =>
    json<ToolchainSearch>(`/projects/${enc(id)}/toolchain/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proposal }),
    }),
  stopToolchain: (id: string) => json<ToolchainSearch>(`/projects/${enc(id)}/toolchain/stop`, { method: "POST" }),
  features: (project: string) => json<FeatureSummary[]>(`/projects/${enc(project)}/features`),
  feature: (project: string, id: string) => json<Feature>(`/projects/${enc(project)}/features/${enc(id)}`),
  runs: (project?: string) => json<RunMeta[]>(project ? `/runs?project=${enc(project)}` : "/runs"),
  run: (id: string) => json<RunMeta>(`/runs/${enc(id)}`),
  events: (id: string) => json<StoredEvent[]>(`/runs/${enc(id)}/events`),
  files: (id: string) => json<SnapshotInfo[]>(`/runs/${enc(id)}/files`),
  file: async (id: string, stage: FileStage, iteration: number, path: string) =>
    (await call(`/runs/${enc(id)}/files/${stage}/${iteration}/${path.split("/").map(enc).join("/")}`)).text(),
  startRun: (project: string, feature: string, mode: RunMode) =>
    json<RunMeta>("/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project, feature, mode }),
    }),
  stopRun: (id: string) => json<RunMeta>(`/runs/${enc(id)}/stop`, { method: "POST" }),
  /** Commit a passed run on existing code to a new branch of the project's repository. */
  applyRun: (id: string) => json<RunMeta>(`/runs/${enc(id)}/apply`, { method: "POST" }),
  /** Start the claude-code runs that wait for the plan's limit now, without waiting for the reset. */
  resumeQueue: () => json<{ pausedUntil?: number }>("/queue/resume", { method: "POST" }),
  eventsUrl: (id: string) => `${API}/runs/${enc(id)}/events`,
};
