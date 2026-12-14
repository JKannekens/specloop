import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { findConstitution, parseSpec, parseTasks, type ParsedSpec, type ParsedTasks } from "@specloop/core";

export const EVALS_DIR = join(import.meta.dirname, "..");
export const CASES_DIR = join(EVALS_DIR, "cases");

export type Tier = "easy" | "medium" | "hard";

/** A deliberately wrong version of the reference solution, made by one text replacement. */
export interface Mutant {
  name: string;
  /** The acceptance clause whose reference tests this mutant must fail. */
  breaks: string;
  description: string;
  find: string;
  replace: string;
}

export interface EvalCase {
  id: string;
  tier: Tier;
  dir: string;
  /** What specloop sees. */
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  /**
   * The eval project's constitution (evals/.specify/memory/constitution.md), found the way the
   * server finds a project's. The same for every case.
   */
  constitution?: string;
  /** Hidden from specloop: workspace-relative path → content. */
  referenceTests: Record<string, string>;
  solution: Record<string, string>;
  mutants: Mutant[];
}

interface ManifestEntry {
  id: string;
  tier: Tier;
}

function readTree(root: string, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out[join(prefix, relative(root, abs))] = readFileSync(abs, "utf8");
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

export function loadCase(entry: ManifestEntry): EvalCase {
  const dir = join(CASES_DIR, entry.id);
  const constitution = findConstitution(EVALS_DIR);
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  const ref = join(dir, "reference");
  return {
    id: entry.id,
    tier: entry.tier,
    dir,
    spec: parseSpec(read("spec.md"), "spec.md"),
    plan: existsSync(join(dir, "plan.md")) ? read("plan.md") : "",
    ...(existsSync(join(dir, "tasks.md")) ? { tasks: parseTasks(read("tasks.md"), "tasks.md") } : {}),
    ...(constitution ? { constitution: constitution.text } : {}),
    referenceTests: readTree(join(ref, "tests"), "tests"),
    solution: readTree(join(ref, "solution"), "src"),
    mutants: existsSync(join(ref, "mutants.json")) ? (JSON.parse(readFileSync(join(ref, "mutants.json"), "utf8")) as Mutant[]) : [],
  };
}

/** Every case in cases.json, or only those whose id contains one of `filters`. */
export function loadCases(filters: string[] = []): EvalCase[] {
  const manifest = JSON.parse(readFileSync(join(EVALS_DIR, "cases.json"), "utf8")) as ManifestEntry[];
  return manifest.filter((e) => filters.length === 0 || filters.some((f) => e.id.includes(f))).map(loadCase);
}

/** The reference solution with one mutant applied. Throws unless `find` occurs exactly once. */
export function applyMutant(solution: Record<string, string>, m: Mutant): Record<string, string> {
  const hits = Object.entries(solution).filter(([, src]) => src.split(m.find).length === 2);
  const total = Object.values(solution).reduce((n, src) => n + src.split(m.find).length - 1, 0);
  if (total !== 1 || hits.length !== 1) throw new Error(`mutant ${m.name}: expected 1 match, found ${total}`);
  const [path, src] = hits[0]!;
  return { ...solution, [path]: src.replace(m.find, () => m.replace) };
}
