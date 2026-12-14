import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

/**
 * Where Spec Kit keeps a project's constitution, relative to the project root: the current
 * location first, then the one older Spec Kit versions used.
 */
export const CONSTITUTION_PATHS = [".specify/memory/constitution.md", "memory/constitution.md"] as const;

/** A project's constitution: the rules that apply to every feature in it. */
export interface Constitution {
  /** Relative to the project root: one of CONSTITUTION_PATHS. */
  path: string;
  text: string;
}

/** Spec Kit's constitution template starts with this, until /speckit.constitution fills it in. */
const TEMPLATE_MARKER = "[PROJECT_NAME]";

/**
 * The project's constitution: the first of CONSTITUTION_PATHS under `root` that is a file with
 * rules in it. Null when there is none. These don't count:
 * - a path that leads out of `root`, for example through a symlink
 * - an empty file
 * - Spec Kit's template that was never filled in (it still has "[PROJECT_NAME]")
 */
export function findConstitution(root: string): Constitution | null {
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return null;
  }
  for (const path of CONSTITUTION_PATHS) {
    let real: string;
    try {
      real = realpathSync(join(root, path));
    } catch {
      continue; // not there
    }
    if (!inside(realRoot, real) || !statSync(real).isFile()) continue;
    const text = readFileSync(real, "utf8");
    if (text.trim() === "" || text.includes(TEMPLATE_MARKER)) continue;
    return { path, text };
  }
  return null;
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
