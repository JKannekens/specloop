import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { clauseIdsIn, fromJUnitXml, fromVitestJson, linesAboutClause, type JUnitCase, type LoadError, type TestReport, type VitestReport } from "@specloop/core";
import { globToRegExp, matchesAny } from "@specloop/sandbox";
import { z } from "zod";
import type { ProjectFacts, ProjectToolchain, TestCommand } from "./project-toolchain.js";

/** A comment in the failing sample, on the line that fails. The builder must never get to see it. */
export const HIDDEN_MARKER = "specloop-hidden";

/** A relative path or glob inside the project. */
const inside = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => !p.startsWith("/") && !p.split("/").includes(".."), "must be a path inside the project");
/** A folder that goes into commands, so it has no characters a shell reads as something else. */
const folder = inside.refine((p) => /^[\w.\-/]+$/.test(p), "use only letters, digits, '.', '_', '-' and '/'");
const command = z.string().min(1).max(4000);
const pattern = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => {
    try {
      return Boolean(new RegExp(p, "m"));
    } catch {
      return false;
    }
  }, "must be a regular expression");
const testCommand = z.object({ run: command, report: inside }).strict();

/**
 * A toolchain as data: everything specloop has to know to run a project's tests, in any language.
 * `docs/design/stacks.md` describes the fields. {dir}, {feature} and {clause} are filled in.
 */
export const ToolchainDescription = z
  .object({
    name: z.string().max(60).regex(/^[a-z0-9][a-z0-9._-]*$/, "use lowercase letters, digits, '.', '_' and '-'"),
    /** The Docker image the install and every command run in. */
    image: z.string().max(300).regex(/^[a-z0-9][\w./:@-]*$/, "must be a Docker image, e.g. python:3.12-slim-bookworm"),
    /** Runs once per version of `inputs`, with network access. Left out: the image has everything. */
    install: z
      .object({
        command,
        /** The files that decide what gets installed, with the one that pins the versions. */
        inputs: z.array(inside).min(1),
        /** What the install leaves in the project: mounted read-only while agents work. */
        folders: z.array(inside).min(1),
        /** Folders inside those that tools have to write to. */
        scratch: z.array(inside).default([]),
      })
      .strict()
      .optional(),
    env: z.record(z.string().regex(/^[A-Za-z_]\w*$/), z.string().max(2000)).default({}),
    /** Runs the project's own tests, exactly as the project configures them. */
    suite: testCommand,
    /** Runs the tests in {dir}, and no others. */
    acceptance: testCommand,
    format: z.enum(["junit-xml", "jest-json"]).default("junit-xml"),
    /** Where every feature's acceptance tests go, when the project has to have them somewhere. */
    acceptanceDir: folder.optional(),
    /** A clause's test file, in {dir}. */
    acceptanceFile: inside.refine((p) => p.includes("{clause}"), "must contain {clause}"),
    testFiles: z.array(inside).min(1),
    /** What the builder can't change, besides the tests, the install's inputs and WELL_KNOWN_CONFIG. */
    protect: z.array(inside).default([]),
    /** Marks a failed entry of a JUnit report as a file that didn't load: its class, name or message. */
    loadError: pattern.optional(),
    /** In the output of a test that didn't load: the code it tests doesn't exist yet. */
    missingCode: pattern,
    checks: z.record(z.string().regex(/^[a-z][\w-]*$/, "use lowercase letters, digits, '_' and '-'"), command).default({}),
    prompts: z
      .object({
        language: z.string().min(1).max(2000),
        testFramework: z.string().min(1).max(2000),
        testNames: z.string().min(1).max(2000).optional(),
        testImports: z.string().min(1).max(500).optional(),
      })
      .strict(),
    /** Small tests whose results are known, one test each. They prove the rest of the toolchain. */
    samples: z
      .object({
        /** Uses the project's code, and passes. */
        passes: z.string().min(1).max(10_000),
        /** Fails, with HIDDEN_MARKER in a comment on the line that fails. */
        fails: z.string().min(1).max(10_000).refine((s) => s.includes(HIDDEN_MARKER), `needs "${HIDDEN_MARKER}" in a comment on the line that fails`),
        /** Uses a module, class or function that doesn't exist. */
        missingCode: z.string().min(1).max(10_000),
        /** Has a syntax error. */
        broken: z.string().min(1).max(10_000),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ToolchainDescription = z.output<typeof ToolchainDescription>;

/** Manifests, lockfiles and test config that are protected whatever a description says. */
export const WELL_KNOWN_CONFIG: readonly string[] = [
  // JavaScript and TypeScript
  "package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", ".yarnrc*", ".npmrc", "bun.lock*",
  "tsconfig*.json", "vitest.config.*", "vitest.workspace.*", "vite.config.*", "jest.config.*", ".mocharc*", "babel.config.*", ".babelrc*",
  // Python
  "pyproject.toml", "setup.py", "setup.cfg", "requirements*.txt", "uv.lock", "poetry.lock", "Pipfile*", "pytest.ini", ".pytest.ini", "tox.ini", "conftest.py", "sitecustomize.py", "*.pth", ".python-version",
  // Go, Rust
  "go.mod", "go.sum", "go.work*", "Cargo.toml", "Cargo.lock",
  // Java, Kotlin, .NET
  "pom.xml", "build.gradle*", "settings.gradle*", "gradle.properties", "gradle.lockfile", "*.csproj", "*.sln", "Directory.Build.*", "packages.lock.json",
  // PHP, Ruby, Elixir
  "composer.json", "composer.lock", "phpunit.xml*", "Gemfile*", ".rspec", "spec_helper.rb", "mix.exs", "mix.lock",
];

/** An ID as a valid identifier in most languages, because file names often become module or class names. */
export function asIdentifier(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9]+/g, "_");
  return /^\d/.test(safe) ? `f${safe}` : safe;
}

/** A description as a toolchain for the run loop, which then can't tell it from a built-in one. */
export function describedToolchain(d: ToolchainDescription): ProjectToolchain {
  const missingSource = new RegExp(d.missingCode, "m");
  const inputs = (d.install?.inputs ?? []).map((i) => globToRegExp(anchored(i)));
  const fill = (text: string, p: ProjectFacts) => text.replaceAll("{dir}", `'${p.featureDir}'`).replaceAll("{feature}", asIdentifier(p.featureId));
  const command = (covers: "suite" | "acceptance", p: ProjectFacts): TestCommand => ({
    covers,
    run: fill(d[covers].run, p),
    report: d[covers].report,
    parse: (report, output) => (d.format === "jest-json" ? fromJest(report, missingSource) : fromJUnit(report, output, d.loadError, missingSource)),
    unreported(file, output) {
      const printed = clauseIdsIn(file).map((id) => linesAboutClause(output, id)).filter(Boolean);
      return printed.length ? explained(file, printed, missingSource) : undefined;
    },
  });
  return {
    name: d.name,
    detect: async () => false,
    looksFor: "nothing: a project asks for it",
    image: async () => d.image,
    deps: {
      plan(files) {
        if (!d.install) return undefined;
        const missing = d.install.inputs.filter((i) => !files.some((f) => matchesAny(f, [anchored(i)])));
        if (missing.length) throw new Error(`The toolchain ${d.name} installs from ${missing.join(" and ")}, which the project doesn't have.`);
        return { command: d.install.command, key: JSON.stringify([d.install.command, d.install.folders]) };
      },
      isManifest: (path) => matchesAny(path, inputs),
      async folders(root) {
        for (const f of d.install?.folders ?? []) {
          const st = await lstat(join(root, f)).catch(() => undefined);
          if (!st?.isDirectory()) throw new Error(`The install left no ${f} folder.`);
        }
        return d.install?.folders ?? [];
      },
      scratch: () => d.install?.scratch ?? [],
    },
    env: d.env,
    isTestFile: (path) => matchesAny(path, d.testFiles),
    acceptanceFile: (p, clauseId) => `${p.featureDir}/${d.acceptanceFile.replaceAll("{feature}", asIdentifier(p.featureId)).replaceAll("{clause}", asIdentifier(clauseId))}`,
    testCommands: (p, only) => (only === "acceptance" ? [command("acceptance", p)] : [command("suite", p), command("acceptance", p)]),
    missingSource,
    protect: [
      {
        globs: [...(d.install?.inputs ?? []).map(anchored), ...d.protect, ...WELL_KNOWN_CONFIG],
        refusal: "dependency manifests, lockfiles or test config (you can't add packages)",
        summary: ["dependency manifests, lockfiles and test config", ...(d.protect.length ? [`(also ${d.protect.join(", ")})`] : [])].join(" "),
      },
    ],
    defaultChecks: () => (Object.keys(d.checks).length ? d.checks : { test: d.suite.run }),
    prompts: {
      testNames:
        d.prompts.testNames ??
        "Start every test name with its clause ID, in a form the language allows: US1-AS2, US1_AS2 or us1_as2. Results are matched to clauses by every clause ID in a test's full name, class and file names included, so never mention another clause's ID in those.",
      testFramework: d.prompts.testFramework,
      language: d.prompts.language,
      needlessChecks: "checks for inputs the language or its types already rule out",
      testImports: d.prompts.testImports ?? "the way the project's own tests import them",
    },
  };
}

/** A path without a slash names a file at the root, not one at any depth. */
const anchored = (path: string) => (path.includes("/") ? path : `/${path}`);

function fromJUnit(xml: string, output: string, loadError: string | undefined, missingSource: RegExp): TestReport {
  const pattern = loadError ? new RegExp(loadError, "m") : undefined;
  return fromJUnitXml(xml, {
    loadError(c: JUnitCase): LoadError | undefined {
      const p = c.problems[0];
      if (!pattern || !p || !pattern.test([c.classname, c.name, p.message].join("\n"))) return undefined;
      const file = [c.file, c.name, c.classname, c.suite].find((n) => clauseIdsIn(n).length) ?? (c.file || c.name);
      // Some runners only print the reason, and the report just says that the file failed.
      const printed = clauseIdsIn(file).map((id) => linesAboutClause(output, id));
      return explained(file, [p.message, p.text, ...printed], missingSource);
    },
  });
}

function fromJest(json: string, missingSource: RegExp): TestReport {
  const report = fromVitestJson(JSON.parse(json) as VitestReport);
  return { ...report, loadErrors: report.loadErrors.map((e) => explained(e.file, [e.message], missingSource)) };
}

/** A load error with its cause on the first line: missing code, else the last error the runner names. */
function explained(file: string, parts: string[], missingSource: RegExp): LoadError {
  const output = parts.filter((p) => p.trim()).join("\n");
  const lines = output.split("\n").map((l) => l.trim());
  const cause = lines.find((l) => missingSource.test(l)) ?? lines.filter((l) => /error|exception/i.test(l)).at(-1);
  return { file, message: cause ? `${cause}\n${output}` : output, output };
}
