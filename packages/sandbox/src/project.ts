import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { matchesAny } from "./glob.js";

/**
 * Files no agent and no command should see, even when the project tracks them: secrets and
 * registry tokens. A project's `exclude` setting adds to this list.
 */
export const ALWAYS_EXCLUDED = [".env*", "*.pem", "*.key", "id_rsa*", "id_ed25519*", ".npmrc"];

interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs git with the given arguments in `cwd`, without a shell. */
export function git(cwd: string, args: string[], input?: string): Promise<Output> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
    child.stderr?.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
    child.on("error", (e) => resolve({ code: null, stdout, stderr: stderr + e.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
  return r.stdout.trim();
}

/** The commit the project's folder has checked out. */
export function headCommit(root: string): Promise<string> {
  return gitOk(root, ["rev-parse", "HEAD"]);
}

/** Whether tracked files in the project's folder have uncommitted changes. Untracked files don't count. */
export async function hasUncommittedChanges(root: string): Promise<boolean> {
  return (await gitOk(root, ["status", "--porcelain", "--untracked-files=no", "--", "."])) !== "";
}

/**
 * Writes the project's tracked files at `commit` into `dest`, which must be empty, and leaves out
 * the excluded ones. `root` may be a folder inside the repository: then only that folder is written,
 * with paths relative to it. Returns the files written, relative to `dest`.
 */
export async function snapshotCommit(root: string, commit: string, dest: string, exclude: readonly string[] = []): Promise<string[]> {
  const prefix = await gitOk(root, ["rev-parse", "--show-prefix"]);
  // Run from the top: in a subfolder, git archive would also limit the archive to that subfolder.
  const top = await gitOk(root, ["rev-parse", "--show-toplevel"]);
  await mkdir(dest, { recursive: true });
  const archive = spawn("git", ["archive", "--format=tar", `${commit}:${prefix}`], { cwd: top, stdio: ["ignore", "pipe", "pipe"] });
  const tar = spawn("tar", ["-x", "-f", "-", "-C", dest], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  archive.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
  tar.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
  tar.stdin.on("error", (e) => (stderr += e.message));
  archive.stdout.pipe(tar.stdin);
  // Wait for both: either one can exit first.
  const exited = (child: ChildProcess) =>
    new Promise<number | null>((resolve) => {
      child.on("error", (e) => {
        stderr += e.message;
        resolve(null);
      });
      child.on("close", resolve);
    });
  const [archiveCode, tarCode] = await Promise.all([exited(archive), exited(tar)]);
  if (archiveCode !== 0 || tarCode !== 0) throw new Error(`Couldn't read the project at ${commit.slice(0, 12)}: ${stderr.trim().slice(0, 500)}`);

  const excluded = [...ALWAYS_EXCLUDED, ...exclude];
  const kept: string[] = [];
  for (const f of await walk(dest)) {
    if (matchesAny(f, excluded)) await rm(join(dest, f), { force: true });
    else kept.push(f);
  }
  return kept.sort();
}

/** Every file and symlink under `dir`, relative to it, with forward slashes. */
async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  const go = async (abs: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const p = join(abs, e.name);
      if (e.isDirectory()) await go(p);
      else out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  await go(dir);
  return out;
}

/**
 * A patch that `git apply` accepts at the project's root, from the files at the base commit
 * (`baseDir`) to `files` (new or changed contents) with `deleted` removed.
 */
export async function makePatch(baseDir: string, files: Record<string, string>, deleted: readonly string[] = []): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), "specloop-patch-"));
  try {
    const a = join(work, "a");
    const b = join(work, "b");
    await mkdir(a);
    await mkdir(b);
    const fromBase = async (path: string) => {
      await mkdir(dirname(join(a, path)), { recursive: true });
      await cp(join(baseDir, path), join(a, path)).catch(() => undefined);
    };
    for (const [path, content] of Object.entries(files)) {
      await fromBase(path);
      await mkdir(dirname(join(b, path)), { recursive: true });
      await writeFile(join(b, path), content, "utf8");
    }
    for (const path of deleted) await fromBase(path);
    const r = await git(work, ["diff", "--no-index", "--no-prefix", "--no-color", "--no-renames", "--binary", "a", "b"]);
    // --no-index exits 1 when the folders differ.
    if (r.code !== 0 && r.code !== 1) throw new Error(`git diff failed: ${r.stderr.trim().slice(0, 500)}`);
    return r.stdout;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
