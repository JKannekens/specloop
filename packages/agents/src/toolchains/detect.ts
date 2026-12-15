import type { DetectFiles, ProjectToolchain } from "./project-toolchain.js";
import { typescriptVitestProject } from "./typescript-vitest.js";

/** The `toolchain` setting that picks one from the project's files. */
export const AUTO_TOOLCHAIN = "auto";

/** Every toolchain for runs on a project's existing code, by name. */
export const projectToolchains: Readonly<Record<string, ProjectToolchain>> = {
  [typescriptVitestProject.name]: typescriptVitestProject,
};

/** The one toolchain that fits a project, or why none could be picked. */
export async function detectToolchain(
  project: DetectFiles,
  known: readonly ProjectToolchain[] = Object.values(projectToolchains),
): Promise<{ toolchain: ProjectToolchain; problem?: never } | { toolchain?: never; problem: string }> {
  const matches: ProjectToolchain[] = [];
  for (const t of known) if (await t.detect(project)) matches.push(t);
  if (matches.length === 1) return { toolchain: matches[0]! };
  return matches.length
    ? { problem: `The project's files fit more than one toolchain: ${matches.map((t) => t.name).join(", ")}. Set "toolchain" in the project's settings to one of them.` }
    : {
        problem: `No toolchain fits the project's files. specloop knows ${known.map((t) => `${t.name} (${t.looksFor})`).join(", ")}. For anything else, describe it in "toolchain" in the project's settings.`,
      };
}
