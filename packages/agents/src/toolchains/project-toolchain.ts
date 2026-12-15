import type { TestReport } from "@specloop/core";
import type { DepsRecipe } from "@specloop/sandbox";
import type { ToolchainPrompts } from "../toolchain.js";

/**
 * A language and test runner, for runs on a project's existing code. ProjectLayout does everything
 * that is the same in every language: what each agent may read and write, the project's suite at
 * the base commit, the red check, verify, regressions and feedback.
 */
export interface ProjectToolchain {
  /** Short identifier, e.g. "typescript-vitest". */
  readonly name: string;
  /** Whether a project with these files looks like this toolchain's, for `toolchain: "auto"`. */
  detect(files: ReadonlySet<string>): boolean;
  /** What detect looks for, for the message when no toolchain matches. */
  readonly looksFor: string;

  /** The Docker image the install and every command run in. */
  image(base: BaseFiles, versions: RuntimeVersions): Promise<string>;
  /** How dependencies are installed, with network access, before any agent starts. */
  readonly deps: DepsRecipe;
  /** Extra environment variables for every command. */
  readonly env: Readonly<Record<string, string>>;

  /** Whether a path is a test file by the runner's naming. The builder can't change existing ones. */
  isTestFile(path: string): boolean;
  /** Where a clause's acceptance test goes, under project.featureDir. The name must contain the clause ID. */
  acceptanceFile(project: ProjectFacts, clauseId: string): string;
  /** Commands that run the feature's acceptance tests, alone or with the project's whole suite. */
  testCommands(project: ProjectFacts, only: "acceptance" | "all"): TestCommand[];
  /** Matches a load error that only says a module the feature adds doesn't exist yet. */
  readonly missingSource: RegExp;

  /** What the builder can never change, besides the project's tests and specloop's own files. */
  readonly protect: readonly ProtectedGroup[];
  /** The builder's checks when the project sets none. One named "typecheck" must also pass in verify. */
  defaultChecks(project: ProjectFacts): Record<string, string>;
  /** The language-specific parts of the agents' prompts. The rest is the same for every project. */
  readonly prompts: Pick<ToolchainPrompts, "testNames" | "testFramework" | "language" | "needlessChecks">;
}

/** The project's files at the base commit. */
export interface BaseFiles {
  dir: string;
  /** Relative to dir. */
  files: readonly string[];
}

/** The project's settings for the language version in the sandbox. "auto": from the project's files. */
export interface RuntimeVersions {
  node: number | "auto";
}

/** Where things are in the project. Paths are relative to its root, without slashes at the ends. */
export interface ProjectFacts {
  /** Every file at the base commit. */
  files: ReadonlySet<string>;
  /** Where every feature's acceptance tests go. */
  acceptanceDir: string;
  /** Where this feature's go: <acceptanceDir>/<featureId>. */
  featureDir: string;
  featureId: string;
}

export interface TestCommand {
  run: string;
  /** The report the command writes, relative to the project's root. */
  report: string;
  parse(report: string): TestReport;
  /** Files specloop writes before it runs the command, by path in the project. */
  files?: Readonly<Record<string, string>>;
}

export interface ProtectedGroup {
  globs: readonly string[];
  /** Completes "You can't change …" when the builder tries. */
  refusal: string;
  /** Names the files in the builder's system prompt. */
  summary: string;
}
