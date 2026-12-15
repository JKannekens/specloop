import type { LoadError, TestReport } from "@specloop/core";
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
  /** Whether a project looks like this toolchain's, for `toolchain: "auto"`. */
  detect(project: DetectFiles): Promise<boolean>;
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
  readonly prompts: Pick<ToolchainPrompts, "testNames" | "testFramework" | "language" | "needlessChecks"> & {
    /** Test agent rule: how a test imports the project's code, e.g. "with relative imports from …". */
    readonly testImports: string;
  };
}

/** The project's files at the base commit, before they're written anywhere. */
export interface DetectFiles {
  files: ReadonlySet<string>;
  read(path: string): Promise<string>;
  /** Where every feature's acceptance tests go. */
  acceptanceDir: string;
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
  /**
   * What the command runs. The project's suite alone runs without the feature's acceptance tests in
   * the project. Every result of the acceptance tests alone counts as the feature's, because not
   * every report names the files.
   */
  covers: "suite" | "acceptance" | "all";
  /** The report the command writes, relative to the project's root. A glob for a file per class. */
  report: string;
  /** Reads a report file. `output` is what the command printed, for what the report leaves out. */
  parse(report: string, output: string): TestReport;
  /**
   * For runners whose report leaves out files that don't load: why an acceptance test file has no
   * result, from what the command printed. Undefined when it doesn't say.
   */
  unreported?(file: string, output: string): LoadError | undefined;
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
