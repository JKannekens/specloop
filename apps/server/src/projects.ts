import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CLAUDE_DEFAULTS, RUN_DEFAULTS, toolchains, typescriptVitest, type ClaudeOptions } from "@specloop/agents";
import { z } from "zod";
import { FeatureRepo, SAFE_ID } from "./features.js";

/** The only project when there is no projects file. Runs saved before projects existed belong to it. */
export const DEFAULT_PROJECT_ID = "examples";

/** How a project's runs are configured. Each setting is named after the option it sets. */
export interface RunSettings {
  /** A name from the `toolchains` registry. */
  toolchain: string;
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
}

/** Values for settings that neither the project nor an env var sets. */
export const PACKAGE_DEFAULTS: RunSettings = {
  toolchain: typescriptVitest.name,
  model: CLAUDE_DEFAULTS.model,
  effort: CLAUDE_DEFAULTS.effort,
  maxIterations: RUN_DEFAULTS.maxIterations,
  tokenBudget: RUN_DEFAULTS.maxTokens,
};

/** Where a setting's value came from: the projects file, a server env var, or the package default. */
export type SettingSource = "project" | "env" | "default";

export interface Project {
  id: string;
  name: string;
  /** Absolute path on the server. Never returned by the API. */
  root: string;
  /** The folder of feature folders, relative to root. */
  specsDir: string;
  /** Every setting, with defaults filled in for the ones the project leaves out. */
  settings: RunSettings;
  sources: Record<keyof RunSettings, SettingSource>;
  features: FeatureRepo;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly ClaudeOptions["effort"][];

const Settings = z
  .object({
    toolchain: z.string().min(1),
    model: z.string().min(1),
    effort: z.enum(EFFORTS),
    maxIterations: z.number().int().positive(),
    tokenBudget: z.number().int().positive(),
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
  const settings: RunSettings = { ...opts.defaults, ...fromEnv, ...entry.settings };
  const keys = Object.keys(opts.defaults) as (keyof RunSettings)[];
  const sources = Object.fromEntries(
    keys.map((k) => [k, entry.settings[k] !== undefined ? "project" : fromEnv[k] !== undefined ? "env" : "default"]),
  ) as Record<keyof RunSettings, SettingSource>;
  // Own keys only: "constructor" or "__proto__" must not pass as a toolchain.
  if (!Object.hasOwn(toolchains, settings.toolchain)) {
    throw new Error(`unknown toolchain "${settings.toolchain}" (known: ${Object.keys(toolchains).join(", ")})`);
  }
  return { id: entry.id, name: entry.name ?? entry.id, root, specsDir: entry.specsDir, settings, sources, features: new FeatureRepo(specs) };
}

/** Whether `child` is `parent` or a path under it. */
export function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Where Spec Kit keeps a project's constitution: the current location first, then the older one. */
const CONSTITUTION_PATHS = [".specify/memory/constitution.md", "memory/constitution.md"];

/** The project's constitution, relative to its root, or null when it has none. */
export function constitutionPath(project: Project): string | null {
  return CONSTITUTION_PATHS.find((f) => existsSync(join(project.root, f))) ?? null;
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
