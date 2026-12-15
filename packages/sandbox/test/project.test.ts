import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApplyRefused,
  commitFile,
  commitFiles,
  commitToBranch,
  DockerExecutor,
  headCommit,
  hasUncommittedChanges,
  installPlan,
  linkDeps,
  LocalExecutor,
  makePatch,
  matchesAny,
  nodeDeps,
  prepareDeps,
  snapshotCommit,
  Workspace,
  type DepsRecipe,
  type Installer,
} from "../src/index.js";

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "specloop-project-test-"));
  temps.push(d);
  return d;
};
const put = async (root: string, files: Record<string, string>) => {
  for (const [p, c] of Object.entries(files)) {
    await mkdir(dirname(join(root, p)), { recursive: true });
    await writeFile(join(root, p), c);
  }
};
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

/** A git repository with one commit. */
async function repo(files: Record<string, string>): Promise<string> {
  const root = await temp();
  await put(root, files);
  sh(root, "init", "-q", "-b", "main");
  sh(root, "add", "-A");
  sh(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
  return root;
}

describe("matchesAny", () => {
  it("follows .gitignore's rules for names, folders and anchored paths", () => {
    const cases: [string, string, boolean][] = [
      ["*.pem", "a/b/key.pem", true],
      ["*.pem", "key.pem.txt", false],
      [".env*", "app/.env.local", true],
      [".github/", ".github/workflows/ci.yml", true],
      [".github/", "x/.github/a", true],
      ["/.github/", "x/.github/a", false],
      ["**/package.json", "package.json", true],
      ["**/package.json", "packages/a/package.json", true],
      ["**/tsconfig*.json", "tsconfig.base.json", true],
      ["src/legacy/**", "src/legacy/a/b.ts", true],
      ["src/legacy/**", "src/x.ts", false],
      ["tests/acceptance", "tests/acceptance/f/US1-AS1.test.ts", true],
      ["{a,b}.ts", "x/b.ts", true],
      ["file[0-9].ts", "file3.ts", true],
    ];
    for (const [glob, path, want] of cases) expect([glob, path, matchesAny(path, [glob])]).toEqual([glob, path, want]);
  });
});

describe("snapshotCommit", () => {
  it("writes the tracked files at a commit, without secrets or uncommitted changes", async () => {
    const root = await repo({
      "package.json": "{}",
      "src/a.ts": "export const a = 1;\n",
      ".env": "TOKEN=x",
      "certs/dev.pem": "x",
      "fixtures/big.json": "{}",
    });
    const commit = await headCommit(root);
    expect(await hasUncommittedChanges(root)).toBe(false);
    await writeFile(join(root, "src/a.ts"), "export const a = 2;\n");
    await writeFile(join(root, "untracked.ts"), "x");
    expect(await hasUncommittedChanges(root)).toBe(true);

    const dest = await temp();
    const files = await snapshotCommit(root, commit, dest, ["fixtures/"]);
    expect(await commitFiles(root, commit, ["fixtures/"])).toEqual(files);
    expect(files).toEqual(["package.json", "src/a.ts"]);
    expect(await readFile(join(dest, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("writes only the project's folder when it is inside the repository", async () => {
    const root = await repo({ "apps/web/package.json": "{}", "apps/web/src/x.ts": "x", "other/y.ts": "y" });
    const dest = await temp();
    const files = await snapshotCommit(join(root, "apps/web"), await headCommit(root), dest);
    expect(await commitFiles(join(root, "apps/web"), await headCommit(root))).toEqual(files);
    for (const f of files) expect(await commitFile(join(root, "apps/web"), await headCommit(root), f)).toBe((await readFile(join(dest, f), "utf8")).trim());
    expect(files).toEqual(["package.json", "src/x.ts"]);
  });

  it("says when the folder isn't a git repository", async () => {
    await expect(headCommit(await temp())).rejects.toThrow(/git rev-parse HEAD failed/);
  });
});

describe("makePatch", () => {
  it("makes a patch that git apply accepts at the base commit", async () => {
    const root = await repo({ "src/a.ts": "export const a = 1;\n", "src/old.ts": "old\n", "README.md": "hi\n" });
    const base = await temp();
    await snapshotCommit(root, await headCommit(root), base);
    const patch = await makePatch(base, { "src/a.ts": "export const a = 2;\n", "src/new.ts": "export const n = 0;\n" }, ["src/old.ts"]);
    expect(patch).toContain("diff --git a/src/a.ts b/src/a.ts");
    expect(patch).toContain("+export const a = 2;");
    expect(patch).toContain("--- /dev/null\n+++ b/src/new.ts");
    expect(patch).toContain("+++ /dev/null");

    execFileSync("git", ["apply", "-"], { cwd: root, input: patch });
    expect(await readFile(join(root, "src/a.ts"), "utf8")).toBe("export const a = 2;\n");
    expect(await readFile(join(root, "src/new.ts"), "utf8")).toBe("export const n = 0;\n");
    await expect(stat(join(root, "src/old.ts"))).rejects.toThrow();
  });
});

describe("commitToBranch", () => {
  /** A repository whose git identity is set, as a user's would be. */
  async function userRepo(files: Record<string, string>): Promise<string> {
    const root = await repo(files);
    sh(root, "config", "user.name", "Dev");
    sh(root, "config", "user.email", "dev@example.com");
    return root;
  }
  /** The run's patch: the project at `commit`, with these changes. */
  async function patchAt(root: string, commit: string, files: Record<string, string>, deleted: string[] = []): Promise<string> {
    const base = await temp();
    await snapshotCommit(root, commit, base);
    return makePatch(base, files, deleted);
  }

  it("commits the change on a new branch at the base commit, and leaves the checkout alone", async () => {
    const root = await userRepo({ "src/a.ts": "export const a = 1;\n", "src/old.ts": "old\n" });
    const base = await headCommit(root);
    const patch = await patchAt(root, base, { "src/a.ts": "export const a = 2;\n", "tests/acceptance/001-x/US1-AS1.test.ts": "test\n" }, ["src/old.ts"]);
    // Since the run: another commit, uncommitted work, and a hook that would leave a mark.
    await put(root, { "src/b.ts": "b\n" });
    sh(root, "add", "-A");
    sh(root, "commit", "-q", "-m", "later");
    await put(root, { "src/a.ts": "export const a = 99; // work in progress\n", ".git/hooks/pre-commit": "#!/bin/sh\ntouch hook-ran\n", ".git/hooks/post-commit": "#!/bin/sh\ntouch hook-ran\n" });
    execFileSync("chmod", ["+x", join(root, ".git/hooks/pre-commit"), join(root, ".git/hooks/post-commit")]);
    const head = await headCommit(root);
    const status = sh(root, "status", "--porcelain");

    const r = await commitToBranch({ root, baseCommit: base, branch: "specloop/001-x-abcd1234", patch, message: "specloop: 001-x (run abcd1234)\n\nGenerated-by: specloop run abcd1234\n" });
    expect(r.branch).toBe("specloop/001-x-abcd1234");
    expect(sh(root, "rev-parse", `${r.commit}^`).trim()).toBe(base);
    expect(sh(root, "show", `${r.commit}:src/a.ts`)).toBe("export const a = 2;\n");
    expect(sh(root, "show", `${r.commit}:tests/acceptance/001-x/US1-AS1.test.ts`)).toBe("test\n");
    expect(sh(root, "ls-tree", "-r", "--name-only", r.commit).split("\n")).not.toContain("src/old.ts");
    expect(sh(root, "log", "-1", "--format=%an <%ae>%n%B", r.commit)).toBe("Dev <dev@example.com>\nspecloop: 001-x (run abcd1234)\n\nGenerated-by: specloop run abcd1234\n\n");

    // The checkout is as it was: same commit, branch, uncommitted work and status; no hook ran.
    expect(await headCommit(root)).toBe(head);
    expect(sh(root, "branch", "--show-current").trim()).toBe("main");
    expect(await readFile(join(root, "src/a.ts"), "utf8")).toBe("export const a = 99; // work in progress\n");
    expect(sh(root, "status", "--porcelain")).toBe(status);
    expect(existsSync(join(root, "hook-ran"))).toBe(false);

    // Never twice.
    await expect(commitToBranch({ root, baseCommit: base, branch: r.branch, patch, message: "again" })).rejects.toThrow(new ApplyRefused("The branch specloop/001-x-abcd1234 already exists"));
  });

  it("puts a project in a subfolder back in its folder", async () => {
    const root = await userRepo({ "apps/web/src/x.ts": "x\n", "other/y.ts": "y\n" });
    const web = join(root, "apps/web");
    const base = await headCommit(root);
    const patch = await patchAt(web, base, { "src/x.ts": "x2\n" });
    const r = await commitToBranch({ root: web, baseCommit: base, branch: "specloop/sub", patch, message: "m" });
    expect(sh(root, "show", `${r.commit}:apps/web/src/x.ts`)).toBe("x2\n");
    expect(sh(root, "show", `${r.commit}:other/y.ts`)).toBe("y\n");
  });

  it("refuses a missing base commit, a patch that doesn't apply and a bad branch name", async () => {
    const root = await userRepo({ "src/a.ts": "a\n" });
    const base = await headCommit(root);
    const patch = await patchAt(root, base, { "src/a.ts": "b\n" });
    const opts = { root, baseCommit: base, branch: "specloop/x", patch, message: "m" };
    await expect(commitToBranch({ ...opts, baseCommit: "0123456789abcdef0123456789abcdef01234567" })).rejects.toThrow(/base commit 0123456789ab isn't in the repository any more/);
    await expect(commitToBranch({ ...opts, patch: patch.replace("-a", "-not-there") })).rejects.toThrow(/The patch doesn't apply at/);
    await expect(commitToBranch({ ...opts, branch: "bad..name" })).rejects.toThrow(/Not a valid branch name/);
    await expect(commitToBranch({ ...opts, patch: "" })).rejects.toThrow(/didn't change anything/);
    expect(sh(root, "branch", "--list", "specloop/*")).toBe("");
  });
});

describe("dependencies", () => {
  it("picks the install command from the lockfile", () => {
    expect(installPlan(["package.json", "package-lock.json"])?.command).toBe("npm ci --no-audit --no-fund");
    expect(installPlan(["package.json", "pnpm-lock.yaml"])?.command).toBe("corepack pnpm install --frozen-lockfile");
    expect(installPlan(["package.json", "yarn.lock"])?.command).toBe("corepack yarn install --frozen-lockfile");
    expect(installPlan(["package.json", "yarn.lock", ".yarnrc.yml"])?.command).toBe("corepack yarn install --immutable");
    expect(installPlan(["README.md"])).toBeUndefined();
    expect(() => installPlan(["package.json"])).toThrow(/no lockfile/);
  });

  it("installs once per lockfile, and links the cached node_modules into each workspace", async () => {
    const snapshot = await temp();
    const files = { "package.json": "{}", "package-lock.json": "{}", "packages/a/package.json": "{}", "src/x.ts": "x" };
    await put(snapshot, files);
    const cacheDir = await temp();
    const calls: string[] = [];
    // Stands in for npm ci: creates node_modules at the root and in one workspace package.
    const install: Installer = async (dir, command) => {
      calls.push(command);
      await put(dir, { "node_modules/dep/index.js": "module.exports = 1;", "packages/a/node_modules/b/index.js": "b" });
      return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
    };
    const opts = { recipe: nodeDeps, snapshotDir: snapshot, files: Object.keys(files), cacheDir, image: "node:22-bookworm-slim", install };
    const first = await prepareDeps(opts);
    expect(first).toMatchObject({ cached: false, paths: ["node_modules", "packages/a/node_modules"] });
    const again = await prepareDeps(opts);
    expect(again).toMatchObject({ cached: true, dir: first.dir, paths: first.paths, scratch: first.scratch });
    expect(calls).toEqual(["npm ci --no-audit --no-fund"]);
    // The snapshot itself is untouched.
    await expect(stat(join(snapshot, "node_modules"))).rejects.toThrow();

    // A different lockfile is a different entry.
    await writeFile(join(snapshot, "package-lock.json"), '{"v":2}');
    expect((await prepareDeps(opts)).dir).not.toBe(first.dir);

    const ws = await temp();
    await linkDeps(first, ws);
    const linked = await stat(join(ws, "node_modules/dep/index.js"));
    const cached = await stat(join(first.dir, "node_modules/dep/index.js"));
    expect(linked.ino).toBe(cached.ino);
    expect(await readFile(join(ws, "packages/a/node_modules/b/index.js"), "utf8")).toBe("b");
    // Vite and Vitest write in node_modules: each workspace has its own empty folders for that.
    expect(first.scratch).toEqual(["node_modules/.vite", "node_modules/.vite-temp", "packages/a/node_modules/.vite", "packages/a/node_modules/.vite-temp"]);
    for (const s of first.scratch) expect((await stat(join(ws, s))).isDirectory()).toBe(true);
    expect(existsSync(join(first.dir, "node_modules/.vite"))).toBe(false);
  });

  it("reports a failed install with its output", async () => {
    const snapshot = await temp();
    await put(snapshot, { "package.json": "{}", "package-lock.json": "{}" });
    const install: Installer = async () => ({ code: 1, stdout: "", stderr: "npm ERR! 404 Not Found: left-pad", timedOut: false, durationMs: 1 });
    await expect(prepareDeps({ recipe: nodeDeps, snapshotDir: snapshot, files: ["package.json", "package-lock.json"], cacheDir: await temp(), image: "i", install })).rejects.toThrow(
      /npm ci --no-audit --no-fund\) failed:\nnpm ERR! 404/,
    );
  });
});

describe("a dependency recipe", () => {
  it("installs another language's dependencies into its own folder", async () => {
    const snapshot = await temp();
    await put(snapshot, { "deps.lock": "1", "deps.toml": "a" });
    const recipe: DepsRecipe = {
      plan: (files) => (files.includes("deps.lock") ? { lockfile: "deps.lock", command: "fetch", ifEmpty: "nothing was installed" } : undefined),
      isManifest: (p) => p === "deps.toml",
      folders: async (root) => ((await readdir(root)).includes("env") ? ["env"] : []),
      scratch: (folders) => folders.map((f) => `${f}/cache`),
    };
    const install: Installer = async (dir) => {
      await put(dir, { "env/lib.txt": "x" });
      return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
    };
    const opts = { recipe, snapshotDir: snapshot, files: ["deps.lock", "deps.toml"], cacheDir: await temp(), image: "i", install };
    const first = await prepareDeps(opts);
    expect(first).toMatchObject({ paths: ["env"], scratch: ["env/cache"], cached: false });
    // The manifest is part of the key, like the lockfile.
    await writeFile(join(snapshot, "deps.toml"), "b");
    expect((await prepareDeps(opts)).dir).not.toBe(first.dir);
    // So is the plan's own key, for recipes that can install the same files in more than one way.
    const other = await prepareDeps({ ...opts, recipe: { ...recipe, plan: () => ({ command: "fetch --all", key: "fetch --all" }) } });
    expect(other.cached).toBe(false);

    await expect(prepareDeps({ ...opts, cacheDir: await temp(), install: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 }) })).rejects.toThrow("nothing was installed");
    expect(await prepareDeps({ ...opts, files: [] })).toMatchObject({ paths: [], scratch: [], cached: true });
  });
});

describe("an install that leaves read-only folders", () => {
  // Go marks every folder in its module cache read-only. Then nothing in them can be deleted.
  const recipe: DepsRecipe = { plan: () => ({ command: "fetch" }), isManifest: () => false, folders: async () => ["mods"], scratch: () => ["mods/pkg@v1/tmp"] };
  const install = (code: number): Installer => async (dir) => {
    execFileSync("sh", ["-c", "mkdir -p mods/pkg@v1/sub && echo x > mods/pkg@v1/sub/a.go && chmod 444 mods/pkg@v1/sub/a.go && chmod 555 mods/pkg@v1/sub mods/pkg@v1 mods"], { cwd: dir });
    return { code, stdout: "", stderr: "unknown revision v9", timedOut: false, durationMs: 1 };
  };
  // Not `temps`: cleaning those up can't delete read-only folders either.
  const cache = () => Workspace.create("specloop-project-test-");

  it("can be linked into a workspace and cleaned up, and stays as it is in the cache", async () => {
    const at = await cache();
    const deps = await prepareDeps({ recipe, snapshotDir: await temp(), files: [], cacheDir: at.root, image: "i", install: install(0) });
    const ws = await Workspace.create("specloop-project-test-");
    await linkDeps(deps, ws.root);
    await linkDeps(deps, ws.root); // again, over the last one
    expect(await readFile(join(ws.root, "mods/pkg@v1/sub/a.go"), "utf8")).toBe("x\n");
    expect(await readdir(join(ws.root, "mods/pkg@v1/tmp"))).toEqual([]);
    expect((await stat(ws.root)).mode & 0o777).toBe(0o700); // still only its owner's
    await ws.dispose();
    expect(existsSync(ws.root)).toBe(false);
    // The files are hardlinks: what cleaning up does to a workspace must not reach the cache.
    expect((await stat(join(deps.dir, "mods/pkg@v1/sub/a.go"))).mode & 0o777).toBe(0o444);
    await at.dispose();
    expect(existsSync(at.root)).toBe(false);
  });

  it("doesn't stop a workspace from being deleted when a command made them", async () => {
    // Many folders, so that the first delete is still busy when it's denied.
    const ws = await Workspace.create("specloop-project-test-");
    execFileSync("sh", ["-c", "for i in $(seq 150); do mkdir -p c/$i/a/b && echo x > c/$i/a/b/f; done && chmod 555 c/*0/a/b c/*5/a"], { cwd: ws.root });
    await ws.dispose();
    expect(existsSync(ws.root)).toBe(false);
  });

  it("reports why it failed, and leaves nothing behind", async () => {
    const at = await cache();
    await expect(prepareDeps({ recipe, snapshotDir: await temp(), files: [], cacheDir: at.root, image: "i", install: install(1) })).rejects.toThrow("unknown revision v9");
    expect(await readdir(at.root)).toEqual([]);
    await at.dispose();
  });
});

describe("extra environment for a toolchain's commands", () => {
  it("reaches containers and local commands", async () => {
    const args = new DockerExecutor({ env: { GOPROXY: "off" } }).buildArgs("/w", "true", "n");
    expect(args[args.indexOf("GOPROXY=off") - 1]).toBe("-e");
    const ws = await temp();
    const r = await new LocalExecutor(ws, { GOPROXY: "off" }).run(ws, 'echo "$GOPROXY $CI"', { timeoutMs: 10_000 });
    expect(r.stdout).toBe("off 1\n");
  });
});

describe("Workspace.delete", () => {
  it("deletes a file and refuses paths outside the workspace", async () => {
    const ws = Workspace.at(await temp());
    await ws.write("src/a.ts", "a");
    await ws.delete("src/a.ts");
    expect(await ws.exists("src/a.ts")).toBe(false);
    await expect(ws.delete("../x")).rejects.toThrow(/escapes/);
  });
});

describe("DockerExecutor for a project's image", () => {
  it("mounts the project's node_modules read-only and doesn't link the runner image's", () => {
    const args = new DockerExecutor({
      image: "node:22-bookworm-slim",
      linkDeps: false,
      readOnly: ["node_modules", "packages/a/node_modules"],
      writable: ["node_modules/.vite"],
    }).buildArgs("/w", "npx vitest run", "n");
    expect(args).toContain("/w/node_modules:/work/node_modules:ro");
    expect(args).toContain("/w/node_modules/.vite:/work/node_modules/.vite:rw");
    expect(args).toContain("/w/packages/a/node_modules:/work/packages/a/node_modules:ro");
    expect(args.at(-1)).toBe("npx vitest run");
    expect(args).toContain("none");
  });
});
