import { fromVitestJson, mapResults, type Clause, type VerificationSummary, type VitestReport } from "@specloop/core";

/** What the agents need to know about a language and test runner, whatever the run starts from. */
export interface AgentToolchain {
  /** Short identifier, e.g. "typescript-vitest". */
  readonly name: string;
  /** Path of a clause's hidden test file. It must contain the clause ID. */
  testFile(clauseId: string): string;
  /** Commands the builder may run through run_check, by name. */
  readonly builderChecks: Readonly<Record<string, string>>;
  /**
   * Matches a load error caused only by code that doesn't exist yet. In the red check that is
   * expected; any other load error means the test file itself is broken.
   */
  readonly missingSource: RegExp;
  /** The language- and runner-specific parts of the agents' system prompts. */
  readonly prompts: ToolchainPrompts;
}

/**
 * Everything specloop assumes about the language and test runner of a run that starts from an empty
 * src/, in one place. A run on a project's existing code has a ProjectToolchain instead.
 * The loop itself (separate src/ and tests/ folders, the red check, feedback) is the same for
 * every toolchain. The sandbox must already hold the toolchain's dependencies, because agent
 * commands run without network access. Test files go under tests/.
 */
export interface Toolchain extends AgentToolchain {
  /** Project files written into every sandbox before an agent starts. */
  readonly seed: Readonly<Record<string, string>>;
  readonly verify: {
    /** Runs every test under tests/ and writes a report to reportFile. */
    readonly command: string;
    /** Where the command writes its report, relative to the workspace root. */
    readonly reportFile: string;
    /** Maps the report file's contents to a result per clause. */
    summarize(report: string, targets: Pick<Clause, "id">[]): VerificationSummary;
  };
}

export interface ToolchainPrompts {
  /** Test agent rule: how to name tests so results map back to clauses. */
  readonly testNames: string;
  /** Test agent rule: the test framework and how to import it. */
  readonly testFramework: string;
  /** Builder rule: language and module conventions. */
  readonly language: string;
  /** Builder: checks the language already makes needless, as one item in a list of things to leave out. */
  readonly needlessChecks: string;
  /** Builder rule: what run_check is for and how the builder's own test files are named. */
  readonly runCheck: string;
  /** What must hold, besides the code being complete, before the builder calls finish. */
  readonly readyWhen: string;
}

/** TypeScript ES modules on Node, tested with vitest. The default. */
export const typescriptVitest: Toolchain = {
  name: "typescript-vitest",
  seed: {
    "package.json": JSON.stringify({ name: "feature", private: true, type: "module" }, null, 2),
    "tsconfig.json": JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: ["node"],
        },
        include: ["src"],
      },
      null,
      2,
    ),
  },
  testFile: (clauseId) => `tests/${clauseId}.test.ts`,
  builderChecks: {
    typecheck: "npx tsc --noEmit -p .",
    own_tests: "npx vitest run src --reporter=dot --passWithNoTests",
  },
  verify: {
    command: "npx vitest run tests --reporter=json --outputFile=.specloop/report.json",
    reportFile: ".specloop/report.json",
    summarize: (report, targets) => mapResults(fromVitestJson(JSON.parse(report) as VitestReport), targets),
  },
  missingSource: /Cannot find module ['"][./]*src\/|Failed to load url [./]*src\/|Does the file exist\?/,
  prompts: {
    testNames:
      'Start every test name with its clause ID: it("US1-AS2: redirects with 301", ...). Results are matched to clauses by every clause ID in a test\'s full name, describe blocks included, so never mention another clause\'s ID in a test or describe name.',
    testFramework: 'Use vitest (import { describe, it, expect } from "vitest").',
    language: "Use TypeScript with ES modules. Relative imports use the .js extension.",
    needlessChecks: "runtime type checks on arguments TypeScript already types",
    runCheck:
      "Use run_check to typecheck and to run any tests you write yourself in src/ (files ending in .test.ts). Those tests check what the spec says, not behaviour you added.",
    readyWhen: "typechecks",
  },
};

/** Every toolchain for runs that start from an empty src/, by name. */
export const toolchains: Readonly<Record<string, Toolchain>> = {
  [typescriptVitest.name]: typescriptVitest,
};
