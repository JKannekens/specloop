import type { ProjectToolchain } from "./project-toolchain.js";
import { typescriptVitestProject } from "./typescript-vitest.js";

/** The `toolchain` setting that picks one from the project's files. */
export const AUTO_TOOLCHAIN = "auto";

/** Every toolchain for runs on a project's existing code, by name. */
export const projectToolchains: Readonly<Record<string, ProjectToolchain>> = {
  [typescriptVitestProject.name]: typescriptVitestProject,
};

/** The one toolchain that fits a project with these files, or why none could be picked. */
export function detectToolchain(
  files: readonly string[],
  known: readonly ProjectToolchain[] = Object.values(projectToolchains),
): { toolchain: ProjectToolchain; problem?: never } | { toolchain?: never; problem: string } {
  const set = new Set(files);
  const matches = known.filter((t) => t.detect(set));
  if (matches.length === 1) return { toolchain: matches[0]! };
  const choose = `If one of these is right, set "toolchain" in the project's settings.`;
  return matches.length
    ? { problem: `The project's files fit more than one toolchain: ${matches.map((t) => t.name).join(", ")}. ${choose}` }
    : { problem: `No toolchain fits the project's files. specloop knows ${known.map((t) => `${t.name} (${t.looksFor})`).join(", ")}. ${choose}` };
}
