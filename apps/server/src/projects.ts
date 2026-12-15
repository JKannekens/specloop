import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  AUTO_TOOLCHAIN,
  BACKENDS,
  CLAUDE_DEFAULTS,
  projectToolchains,
  RUN_DEFAULTS,
  ToolchainDescription,
  toolchains,
  typescriptVitest,
  type Backend,
  type ClaudeOptions,
} from "@specloop/agents";
import { z } from "zod";
import { FeatureRepo, SAFE_ID } from "./features.js";

/** The only project when there is no projects file. Runs saved before projects existed belong to it. */
export const DEFAULT_PROJECT_ID = "examples";

/** How a project's runs are configured. Each setting is named after the option it sets. */
export interface RunSettings {
  /**
   * The project's language and test runner: a name from `toolchains`, or with code "project" from
   * `projectToolchains`. "auto" (code "project" only, and its default): from the project's files.
   */
  toolchain: string;
  /**
   * Which agent loop runs the agents: "api" (the Messages API, billed as API credit) or
   * "claude-code" (Claude Code, on the Claude subscription it is signed in with).
   */
  backend: Backend;
  /** ClaudeLLM `model`. */
  model: string;
  /** ClaudeLLM `effort`. */
  effort: ClaudeOptions["effort"];
  /** runFeature `maxIterations`: build → verify rounds before the run fails. */
  maxIterations: number;
  /**
   * runFeature `maxTokens`: the token budget for the whole run. Named differently on purpose,
   * because ClaudeLLM's `maxTokens` is the cap on one response, which is not a project setting.
   */
  tokenBudget: number;
  /**
   * What a run starts from. "empty": an empty src/, and the run's code is a folder (the default).
   * "project": the project's files at HEAD, with its own dependencies; verify also runs the
   * project's test suite, and the run's code is a patch (projects phase 3).
   */
  code: "empty" | "project";
  /** code "project": where each feature's acceptance tests go, relative to root. */
  acceptanceDir: string;
  /** code "project": named checks for the builder. Empty: typecheck (with a tsconfig.json) and test. */
  checks: Record<string, string>;
  /** code "project": globs left out of the snapshot, besides the built-in list of secret files. */
  exclude: string[];
  /** code "project": globs the builder can't change, besides the built-in list. */
  protect: string[];
  /** code "project": the Node major version in the sandbox, or "auto" (.nvmrc, else 22). */
  node: number | "auto";
  /** code "project": how long one run of the project's whole test suite may take, in seconds. */
  suiteTimeoutSec: number;
}

/** Values for settings that neither the project nor an env var sets. */
export const PACKAGE_DEFAULTS: RunSettings = {
  toolchain: typescriptVitest.name,
  backend: "api",
  model: CLAUDE_DEFAULTS.model,
  effort: CLAUDE_DEFAULTS.effort,
  maxIterations: RUN_DEFAULTS.maxIterations,
  tokenBudget: RUN_DEFAULTS.maxTokens,
  code: "empty",
  acceptanceDir: "tests/acceptance",
  checks: {},
  exclude: [],
  protect: [],
  node: "auto",
  suiteTimeoutSec: 600,
};

/** A relative path inside the project: no leading slash, no "..", only safe characters. */
const SAFE_REL = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\w.\-/]+$/;

/** Where a setting's value came from: the projects file, a server env var, or the package default. */
export type SettingSource = "project" | "env" | "default";

export interface Project {
  id: string;
  name: string;
  /** Absolute path on the server. Never returned by the API. */
  root: string;
  /** The folder of feature folders, relative to root. */
  specsDir: string;
  /** The project's own toolchain, when its `toolchain` setting describes one. `settings.toolchain` is its name. */
  described?: ToolchainDescription;
  /** Every setting, with defaults filled in for the ones the project leaves out. */
  settings: RunSettings;
  sources: Record<keyof RunSettings, SettingSource>;
  features: FeatureRepo;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly ClaudeOptions["effort"][];

const Settings = z
  .object({
    // A name, or a description that's checked on its own, so its errors say which field is wrong.
    toolchain: z.union([z.string().min(1), z.record(z.unknown())]),
    backend: z.enum(BACKENDS),
    model: z.string().min(1),
    effort: z.enum(EFFORTS),
    maxIterations: z.number().int().positive(),
    tokenBudget: z.number().int().positive(),
    code: z.enum(["empty", "project"]),
    acceptanceDir: z.string().regex(SAFE_REL, "must be a relative path inside the project"),
    checks: z.record(z.string().regex(/^[a-z][\w-]*$/, "check names use lowercase letters, digits, '_' and '-'"), z.string().min(1)),
    exclude: z.array(z.string().min(1)),
    protect: z.array(z.string().min(1)),
    node: z.union([z.literal("auto"), z.number().int().min(18).max(99)]),
    suiteTimeoutSec: z.number().int().positive(),
  })
  .partial()
  .strict();

const Entry = z
  .object({
    id: z.string().max(100).regex(SAFE_ID, "must start with a letter or digit and use only letters, digits, '.', '_' and '-'"),
    name: z.string().min(1).optional(),
    root: z.string().min(1),
    specsDir: z.string().min(1).default("specs"),
    settings: Settings.default({}),
  })
  .strict();

const ProjectsFile = z.object({ projects: z.array(Entry).min(1) }).strict();

export class ProjectConfigError extends Error {}

export interface LoadOptions {
  /** The projects file. Without it there is one project, DEFAULT_PROJECT_ID, at fallbackFeaturesDir. */
  file: string;
  fallbackFeaturesDir: string;
  /** Relative roots in the file resolve against this folder: the specloop repo root. */
  baseDir: string;
  /** Values for settings that neither a project nor the environment sets. */
  defaults: RunSettings;
  /** Values the server's env vars set, for settings a project leaves out. */
  fromEnv?: Partial<RunSettings>;
}

/**
 * Reads the projects once, at startup, and fails loudly on anything wrong with them.
 * Projects only ever come from this file: the API never accepts a path.
 */
export function loadProjects(opts: LoadOptions): Project[] {
  if (!existsSync(opts.file)) {
    const entry = { id: DEFAULT_PROJECT_ID, name: "Examples", root: opts.fallbackFeaturesDir, specsDir: ".", settings: {} };
    try {
      return [build(entry, opts)];
    } catch (e) {
      throw new ProjectConfigError(`No ${opts.file}, so features come from SPECLOOP_FEATURES_DIR: ${(e as Error).message}`);
    }
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(opts.file, "utf8"));
  } catch (e) {
    throw new ProjectConfigError(`${opts.file}: ${(e as Error).message}`);
  }
  const parsed = ProjectsFile.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`);
    throw new ProjectConfigError(`${opts.file}:\n  ${issues.join("\n  ")}`);
  }

  const problems: string[] = [];
  const projects: Project[] = [];
  for (const [i, entry] of parsed.data.projects.entries()) {
    const where = `projects.${i} (${entry.id})`;
    if (projects.some((p) => p.id === entry.id)) {
      problems.push(`${where}: duplicate id`);
      continue;
    }
    try {
      projects.push(build(entry, opts));
    } catch (e) {
      problems.push(`${where}: ${(e as Error).message}`);
    }
  }
  if (problems.length) throw new ProjectConfigError(`${opts.file}:\n  ${problems.join("\n  ")}`);
  return projects;
}

function build(entry: z.infer<typeof Entry>, opts: LoadOptions): Project {
  const root = resolve(opts.baseDir, entry.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`root is not a folder: ${root}`);
  const specs = resolve(root, entry.specsDir);
  // Checked on the real paths too, so a symlink can't lead out of the project.
  if (!inside(root, specs) || (existsSync(specs) && !inside(realpathSync(root), realpathSync(specs)))) {
    throw new Error(`specsDir must stay inside root: ${entry.specsDir}`);
  }
  const fromEnv = opts.fromEnv ?? {};
  const { toolchain, ...own } = entry.settings;
  const described = typeof toolchain === "object" ? describe(toolchain) : undefined;
  const settings: RunSettings = { ...opts.defaults, ...fromEnv, ...own };
  if (toolchain !== undefined) settings.toolchain = described?.name ?? (toolchain as string);
  const keys = Object.keys(opts.defaults) as (keyof RunSettings)[];
  const sources = Object.fromEntries(
    keys.map((k) => [k, entry.settings[k] !== undefined ? "project" : fromEnv[k] !== undefined ? "env" : "default"]),
  ) as Record<keyof RunSettings, SettingSource>;
  const onProject = settings.code === "project";
  if (described && !onProject) throw new Error('a toolchain description needs code "project"');
  if (described?.acceptanceDir && sources.acceptanceDir === "default") {
    if (!SAFE_REL.test(described.acceptanceDir)) throw new Error("settings.toolchain.acceptanceDir: must be a relative path inside the project");
    settings.acceptanceDir = described.acceptanceDir;
    sources.acceptanceDir = "project";
  }
  if (onProject && sources.toolchain === "default") settings.toolchain = AUTO_TOOLCHAIN;
  if (!onProject && settings.toolchain === AUTO_TOOLCHAIN) throw new Error(`toolchain "${AUTO_TOOLCHAIN}" needs code "project": there are no files to pick one from`);
  const known = onProject ? [AUTO_TOOLCHAIN, ...Object.keys(projectToolchains)] : Object.keys(toolchains);
  if (!described && !known.includes(settings.toolchain)) throw new Error(`unknown toolchain "${settings.toolchain}" (known: ${known.join(", ")})`);
  if (onProject && !isGitRepository(root)) throw new Error(`code "project" needs root to be in a git repository with at least one commit: ${root}`);
  const features = new FeatureRepo(specs, { checkPlan: settings.code === "project" });
  return { id: entry.id, name: entry.name ?? entry.id, root, specsDir: entry.specsDir, ...(described ? { described } : {}), settings, sources, features };
}

/** Checks a toolchain the projects file describes. */
function describe(raw: unknown): ToolchainDescription {
  const r = ToolchainDescription.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${["settings.toolchain", ...i.path].join(".")}: ${i.message}`).join("\n    "));
  if ([AUTO_TOOLCHAIN, ...Object.keys(projectToolchains)].includes(r.data.name)) throw new Error(`settings.toolchain.name: "${r.data.name}" is built in, so a description needs another name`);
  return r.data;
}

/** Whether `dir` is in a git repository that has a commit. */
function isGitRepository(dir: string): boolean {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "--verify", "HEAD"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Whether `child` is `parent` or a path under it. */
export function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The registered projects, looked up by id only. */
export class ProjectRepo {
  private readonly byId: ReadonlyMap<string, Project>;

  constructor(projects: Project[]) {
    this.byId = new Map(projects.map((p) => [p.id, p]));
  }

  list(): Project[] {
    return [...this.byId.values()];
  }

  get(id: string): Project | undefined {
    return this.byId.get(id);
  }
}
