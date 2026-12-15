import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, cp, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { removeTree } from "./unlock.js";

const IGNORED = new Set(["node_modules", ".git", "dist", "coverage"]);

export class PathEscapeError extends Error {
  constructor(path: string) {
    super(`Path escapes the workspace: ${path}`);
    this.name = "PathEscapeError";
  }
}

/**
 * A directory on the host that one agent attempt works in.
 * Every path from an agent goes through resolve(), so "../../etc/passwd" or an absolute path
 * can never read or write outside the root.
 */
export class Workspace {
  private constructor(readonly root: string) {}

  static async create(prefix = "specloop-"): Promise<Workspace> {
    return new Workspace(await mkdtemp(join(tmpdir(), prefix)));
  }

  static at(root: string): Workspace {
    return new Workspace(resolve(root));
  }

  resolve(rel: string): string {
    if (!rel || isAbsolute(rel) || rel.includes("\0")) throw new PathEscapeError(rel);
    const full = resolve(this.root, rel);
    if (full !== this.root && !full.startsWith(this.root + sep)) throw new PathEscapeError(rel);
    const parts = relative(this.root, full).split(sep);
    if (parts.some((p) => IGNORED.has(p))) throw new PathEscapeError(rel);
    return full;
  }

  /**
   * resolve(), and refuses a path that is a symlink or goes through one. The project can have them,
   * and a command can plant one: following it here would leave the sandbox, because this code runs
   * on the host.
   */
  private async real(rel: string): Promise<string> {
    const full = this.resolve(rel);
    let at = this.root;
    for (const part of relative(this.root, full).split(sep).filter(Boolean)) {
      at = join(at, part);
      const st = await lstat(at).catch(() => undefined);
      if (!st) break;
      if (st.isSymbolicLink()) throw new PathEscapeError(rel);
    }
    return full;
  }

  async write(rel: string, content: string): Promise<void> {
    const full = await this.real(rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }

  async read(rel: string): Promise<string> {
    return readFile(await this.real(rel), "utf8");
  }

  /** Deletes a file. Refuses a symlink, like read and write. */
  async delete(rel: string): Promise<void> {
    const full = await this.real(rel);
    if (!(await lstat(full)).isFile()) throw new Error(`Not a file: ${rel}`);
    await rm(full);
  }

  async exists(rel: string): Promise<boolean> {
    return lstat(this.resolve(rel)).then(
      () => true,
      () => false,
    );
  }

  /** All files under `dir`, relative to the root, skipping node_modules, .git and build output. */
  async list(dir = "."): Promise<string[]> {
    const start = dir === "." ? this.root : await this.real(dir);
    const out: string[] = [];
    const walk = async (abs: string) => {
      const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (IGNORED.has(e.name)) continue;
        const p = join(abs, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) out.push(relative(this.root, p).split(sep).join("/"));
      }
    };
    await walk(start);
    return out.sort();
  }

  /** Copy files matching `filter` from another workspace into this one. */
  async copyFrom(other: Workspace, filter: (rel: string) => boolean = () => true): Promise<string[]> {
    const files = (await other.list()).filter(filter);
    for (const f of files) {
      const dest = this.resolve(f);
      await mkdir(dirname(dest), { recursive: true });
      await cp(other.resolve(f), dest);
    }
    return files;
  }

  async dispose(): Promise<void> {
    await removeTree(this.root);
  }
}
