import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, cp, link, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hostUser, type ExecResult } from "./executors.js";
import { removeTree, unlock } from "./unlock.js";

export interface InstallPlan {
  /** The file that pins the versions, when it isn't one of the recipe's manifests. Part of the cache key. */
  lockfile?: string;
  /** More for the cache key, when the same files can be installed in more than one way. */
  key?: string;
  /** Runs in the project's folder, with network access, before any agent starts. */
  command: string;
  /** The error when the install leaves no dependency folder. Without one, that's fine: nothing to install. */
  ifEmpty?: string;
}

/** How one language installs a project's dependencies, and where they end up. */
export interface DepsRecipe {
  /**
   * The install for a project with these files, or undefined when there's nothing to install.
   * Throws when an install wouldn't be repeatable, for example without a lockfile.
   */
  plan(files: readonly string[]): InstallPlan | undefined;
  /** Files besides the lockfile that decide what gets installed. They're part of the cache key. */
  isManifest(path: string): boolean;
  /** The folders an install left in `root`, relative to it. Throws when one it needs isn't there. */
  folders(root: string): Promise<string[]>;
  /** Given those folders, the ones inside them that tools write to while they run. */
  scratch(folders: readonly string[]): string[];
}

/**
 * How to install a Node project's dependencies, from the lockfile at its root. Undefined when the
 * project has no package.json at its root. Throws when it has one but no lockfile, because
 * an install without one could give each run different versions.
 */
export function installPlan(files: readonly string[]): InstallPlan | undefined {
  const has = (f: string) => files.includes(f);
  if (has("pnpm-lock.yaml")) return { lockfile: "pnpm-lock.yaml", command: "corepack pnpm install --frozen-lockfile", ifEmpty: NO_NODE_MODULES };
  if (has("package-lock.json")) return { lockfile: "package-lock.json", command: "npm ci --no-audit --no-fund" };
  if (has("yarn.lock")) {
    // Yarn 2+ (Berry) has .yarnrc.yml; Yarn 1 doesn't.
    const command = has(".yarnrc.yml") ? "corepack yarn install --immutable" : "corepack yarn install --frozen-lockfile";
    return { lockfile: "yarn.lock", command, ifEmpty: NO_NODE_MODULES };
  }
  if (has("package.json")) throw new Error("The project has a package.json but no lockfile (package-lock.json, pnpm-lock.yaml or yarn.lock). Commit one first.");
  return undefined;
}

const NO_NODE_MODULES = "The install left no node_modules folder. Yarn Plug'n'Play isn't supported: set nodeLinker: node-modules.";

const NODE_MANIFEST = /(^|\/)(package\.json|pnpm-workspace\.yaml|\.yarnrc\.yml)$/;

/** Node projects with npm, pnpm or Yarn. */
export const nodeDeps: DepsRecipe = {
  plan: installPlan,
  isManifest: (path) => NODE_MANIFEST.test(path),
  folders: (root) => foldersNamed("node_modules", root),
  // Vite bundles a config file into .vite-temp, and Vitest keeps its results cache in .vite.
  scratch: (folders) => folders.flatMap((f) => [`${f}/.vite`, `${f}/.vite-temp`]),
};

/** The dependency folders of an installed project, kept in the dependency cache. */
export interface Deps {
  /** The cache entry: the project's files at install time, with their dependency folders. */
  dir: string;
  /** Dependency folders, relative to the project's root, e.g. "node_modules", "packages/a/node_modules". */
  paths: string[];
  /** Folders inside those that commands may write to, e.g. "node_modules/.vite". */
  scratch: string[];
}

/** Runs an install command in a folder. */
export type Installer = (dir: string, command: string, timeoutMs: number) => Promise<ExecResult>;

/**
 * Installs the project's dependencies once per lockfile and keeps them in `cacheDir`. The entry's
 * key covers the manifests, the lockfile, the image and the plan's `key`, so a change to any of
 * them installs again. `snapshotDir` is the project at the base commit; it isn't changed.
 */
export async function prepareDeps(opts: {
  recipe: DepsRecipe;
  snapshotDir: string;
  files: readonly string[];
  cacheDir: string;
  /** Part of the cache key: dependencies built for one image may not run on another. */
  image: string;
  install: Installer;
  timeoutMs?: number;
}): Promise<Deps & { cached: boolean }> {
  const { recipe } = opts;
  const plan = recipe.plan(opts.files);
  if (!plan) return { dir: opts.snapshotDir, paths: [], scratch: [], cached: true };
  const installed = (paths: string[]): Deps => ({ dir, paths, scratch: recipe.scratch(paths) });

  const hash = createHash("sha256").update(`image ${opts.image}\n`);
  if (plan.key !== undefined) hash.update(`plan ${plan.key}\n`);
  for (const f of opts.files.filter((f) => recipe.isManifest(f) || f === plan.lockfile).sort()) {
    hash.update(`${f}\n`).update(await readFile(join(opts.snapshotDir, f))).update("\n");
  }
  const key = hash.digest("hex").slice(0, 32);
  const dir = join(opts.cacheDir, key);
  const done = await readFile(join(dir, ".specloop-deps.json"), "utf8").catch(() => undefined);
  if (done) return { ...installed((JSON.parse(done) as { paths: string[] }).paths), cached: true };

  await mkdir(opts.cacheDir, { recursive: true });
  const tmp = `${dir}.tmp-${randomBytes(4).toString("hex")}`;
  try {
    await cp(opts.snapshotDir, tmp, { recursive: true, verbatimSymlinks: true });
    const r = await opts.install(tmp, plan.command, opts.timeoutMs ?? 15 * 60_000);
    if (r.code !== 0) {
      const out = (r.stdout + "\n" + r.stderr).trim().split("\n").slice(-30).join("\n");
      throw new Error(`Installing the project's dependencies (${plan.command}) failed${r.timedOut ? " (timed out)" : ""}:\n${out}`);
    }
    const paths = await recipe.folders(tmp);
    if (plan.ifEmpty && paths.length === 0) throw new Error(plan.ifEmpty);
    // Once here, so every workspace's copy can be changed and deleted. Containers mount it read-only.
    for (const p of paths) await unlock(join(tmp, p));
    await writeFile(join(tmp, ".specloop-deps.json"), JSON.stringify({ paths, command: plan.command }));
    await rename(tmp, dir).catch(async (e: NodeJS.ErrnoException) => {
      // Another run installed the same entry meanwhile: keep theirs.
      if (e.code !== "ENOTEMPTY" && e.code !== "EEXIST") throw e;
      await removeTree(tmp);
    });
    return { ...installed(paths), cached: false };
  } catch (e) {
    await removeTree(tmp);
    throw e;
  }
}

/** Folders with this name under `root`, not counting the ones inside each other. */
async function foldersNamed(name: string, root: string): Promise<string[]> {
  const out: string[] = [];
  const go = async (rel: string) => {
    for (const e of await readdir(join(root, rel), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name === ".git") continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === name) out.push(p);
      else await go(p);
    }
  };
  await go("");
  return out.sort();
}

/**
 * Gives a workspace the cached dependency folders, as hardlinked copies: fast, and no extra disk
 * space. Each container mounts them read-only (DockerOptions.readOnly), so a command can't change
 * the shared files. The scratch folders are fresh, empty and the workspace's own:
 * a write there can't reach the cache through a hardlink.
 */
export async function linkDeps(deps: Deps, workspaceRoot: string): Promise<void> {
  for (const p of deps.paths) {
    const dest = join(workspaceRoot, p);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dirname(dest), { recursive: true });
    if (!(await cpLinked(join(deps.dir, p), dest))) await copyLinked(join(deps.dir, p), dest);
  }
  for (const s of deps.scratch) {
    const dest = join(workspaceRoot, s);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
  }
}

/** `cp -al`: GNU cp copies a tree as hardlinks in one process. False when it isn't available. */
function cpLinked(src: string, dest: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("cp", ["-al", src, dest], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

/** The same in JavaScript: hardlinks, or plain copies across filesystems. Symlinks stay symlinks. */
async function copyLinked(src: string, dest: string): Promise<void> {
  await rm(dest, { recursive: true, force: true });
  const st = await lstat(src);
  if (st.isSymbolicLink()) return symlink(await readlink(src), dest);
  if (st.isFile()) return link(src, dest).catch(() => copyFile(src, dest));
  if (!st.isDirectory()) return;
  await mkdir(dest, { recursive: true });
  for (const name of await readdir(src)) await copyLinked(join(src, name), join(dest, name));
}

/** Runs an install on the host, for the local sandbox (development and tests: not isolated). */
export function localInstaller(): Installer {
  return (dir, command, timeoutMs) =>
    new Promise((resolve) => {
      const started = Date.now();
      const child = spawn("sh", ["-c", command], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? dir, CI: "1", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (b: Buffer) => (stdout = (stdout + b.toString("utf8")).slice(-64 * 1024)));
      child.stderr.on("data", (b: Buffer) => (stderr = (stderr + b.toString("utf8")).slice(-64 * 1024)));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ code: null, stdout, stderr: `${stderr}\n${e.message}`, timedOut, durationMs: Date.now() - started });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut, durationMs: Date.now() - started });
      });
    });
}

/**
 * Runs an install in a container that has network access. Only the project's own files are in it,
 * at the base commit: no agent has run, and no secrets are passed in. Install scripts run, because
 * many packages need them.
 */
export function dockerInstaller(image: string, dockerBin = "docker"): Installer {
  return (dir, command, timeoutMs) =>
    new Promise((resolve) => {
      const started = Date.now();
      const name = `specloop-install-${randomBytes(6).toString("hex")}`;
      const child = spawn(dockerBin, [
        "run", "--rm", "--name", name,
        "--network", "bridge",
        "--memory", "4g",
        "--cpus", "2",
        "--pids-limit", "1024",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--user", hostUser(),
        "-e", "CI=1",
        "-e", "HOME=/tmp",
        "-e", "COREPACK_HOME=/tmp/corepack",
        "-e", "COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
        "-v", `${dir}:/work:rw`,
        "-w", "/work",
        image,
        "sh", "-c", command,
      ], { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const keep = (s: string, b: Buffer) => (s + b.toString("utf8")).slice(-64 * 1024);
      child.stdout.on("data", (b: Buffer) => (stdout = keep(stdout, b)));
      child.stderr.on("data", (b: Buffer) => (stderr = keep(stderr, b)));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        spawn(dockerBin, ["kill", name], { stdio: "ignore" }).on("error", () => {});
      }, timeoutMs);
      const finish = (code: number | null, extra = "") => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr: stderr + extra, timedOut, durationMs: Date.now() - started });
      };
      child.on("error", (e) => finish(null, `\n${e.message}`));
      child.on("close", (code) => finish(code));
    });
}
