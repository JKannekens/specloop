import { readFile } from "node:fs/promises";
import { fromVitestJson, type VitestReport } from "@specloop/core";
import { nodeDeps } from "@specloop/sandbox";
import { typescriptVitest } from "../toolchain.js";
import type { BaseFiles, ProjectToolchain } from "./project-toolchain.js";

/** The config specloop writes in the verify sandbox: the project's own, plus the acceptance tests. */
export const VITEST_WRAPPER = "vitest.specloop.config.mjs";

const CONFIG_NAMES = ["vitest", "vite"].flatMap((n) => ["ts", "mts", "cts", "js", "mjs", "cjs"].map((e) => `${n}.config.${e}`));

/** Existing TypeScript (or JavaScript) projects tested with vitest, installed with npm, pnpm or Yarn. */
export const typescriptVitestProject: ProjectToolchain = {
  name: typescriptVitest.name,
  async detect({ files, read, acceptanceDir }) {
    for (const file of new Set(["package.json", join(packageOf(files, acceptanceDir), "package.json")])) {
      if (files.has(file) && listsVitest(await read(file))) return true;
    }
    return false;
  },
  looksFor: "vitest in the project's package.json",

  // Debian, because native packages target glibc far more often than musl.
  image: async (base, versions) => `node:${versions.node === "auto" ? await nodeVersion(base) : versions.node}-bookworm-slim`,
  deps: nodeDeps,
  env: {},

  // Vitest's default naming.
  isTestFile: (path) => /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path),
  acceptanceFile: (project, clauseId) => `${project.featureDir}/${clauseId}.test.ts`,
  testCommands(project, only) {
    const root = packageOf(project.files, project.acceptanceDir);
    const config = CONFIG_NAMES.find((n) => project.files.has(join(root, n)));
    const acceptance = relativeTo(root, project.featureDir);
    const filter = only === "acceptance" ? ` '${acceptance}/'` : "";
    return [
      {
        files: { [join(root, VITEST_WRAPPER)]: wrapperConfig(config, acceptance) },
        covers: only,
        run: inFolder(root, `npx vitest run --config ${VITEST_WRAPPER} --reporter=json --outputFile=.specloop/report.json --passWithNoTests${filter}`),
        report: join(root, ".specloop/report.json"),
        parse: (report) => fromVitestJson(JSON.parse(report) as VitestReport),
      },
    ];
  },
  missingSource: /Cannot find module|Failed to load url|Does the file exist\?|does not provide an export named/,

  protect: [
    {
      globs: ["**/package.json", "**/package-lock.json", "**/pnpm-lock.yaml", "**/pnpm-workspace.yaml", "**/yarn.lock", "**/.yarnrc*", "**/.npmrc"],
      refusal: "dependency manifests or lockfiles (you can't add packages)",
      summary: "package.json files and lockfiles",
    },
    {
      globs: ["**/vitest.config.*", "**/vitest.workspace.*", "**/vite.config.*", "**/tsconfig*.json", VITEST_WRAPPER],
      refusal: "test or compiler config",
      summary: "vitest, vite and tsconfig files",
    },
  ],
  defaultChecks(project) {
    const root = packageOf(project.files, project.acceptanceDir);
    const checks: Record<string, string> = {};
    if (project.files.has(join(root, "tsconfig.json"))) checks.typecheck = inFolder(root, "npx tsc --noEmit -p .");
    checks.test = inFolder(root, "npx vitest run --reporter=dot --passWithNoTests");
    return checks;
  },
  prompts: {
    testNames: typescriptVitest.prompts.testNames,
    testFramework: 'Use vitest (import { describe, it, expect } from "vitest"), and the project\'s test helpers where they fit.',
    language: "Use TypeScript, and follow the project's module conventions (look at how existing files import each other).",
    needlessChecks: typescriptVitest.prompts.needlessChecks,
    testImports: "with relative imports from the test file's folder",
  },
};

/** Whether a package.json has vitest among its dependencies. Jest and other runners have one too. */
function listsVitest(packageJson: string): boolean {
  try {
    const p = JSON.parse(packageJson) as Record<string, Record<string, string> | undefined>;
    return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some((k) => p[k]?.vitest !== undefined);
  } catch {
    return false;
  }
}

/** The Node major version from the project's .nvmrc, else 22. */
async function nodeVersion(base: BaseFiles): Promise<number> {
  if (!base.files.includes(".nvmrc")) return 22;
  const m = /^\s*v?(\d+)/.exec(await readFile(join(base.dir, ".nvmrc"), "utf8"));
  return m ? Number(m[1]) : 22;
}

/**
 * The folder vitest and the checks run in: the package the acceptance tests are in, which is the
 * nearest folder at or above them with a package.json. "" for the project's root.
 */
function packageOf(files: ReadonlySet<string>, acceptanceDir: string): string {
  const parts = acceptanceDir.split("/");
  for (let i = parts.length; i > 0; i--) {
    const dir = parts.slice(0, i).join("/");
    if (files.has(`${dir}/package.json`)) return dir;
  }
  return "";
}

/** A vitest config that loads the project's own and adds the feature's acceptance folder to `include`. */
export function wrapperConfig(projectConfig: string | undefined, acceptanceFolder: string): string {
  return [
    "// Written by specloop for verify: the project's vitest config, with the feature's acceptance tests included.",
    ...(projectConfig ? [`import * as project from "./${projectConfig}";`, "const loaded = project.default ?? {};"] : ["const loaded = {};"]),
    'const base = typeof loaded === "function" ? await loaded({ command: "serve", mode: "test" }) : loaded;',
    "const test = base.test ?? {};",
    "export default {",
    "  ...base,",
    "  test: {",
    "    ...test,",
    `    include: [...(test.include ?? ["**/*.{test,spec}.?(c|m)[jt]s?(x)"]), ${JSON.stringify(`${acceptanceFolder}/**/*.test.ts`)}],`,
    "    watch: false,",
    "  },",
    "};",
    "",
  ].join("\n");
}

const inFolder = (dir: string, command: string) => (dir ? `cd '${dir}' && ${command}` : command);
const join = (dir: string, file: string) => (dir ? `${dir}/${file}` : file);
const relativeTo = (dir: string, path: string) => (dir && path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path);
