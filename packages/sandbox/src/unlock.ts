import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Makes every folder in `dir` writable for its owner. Some tools leave read-only ones: Go does in
 * its module cache. Nothing in those can be deleted or created, not even by the owner. Files
 * keep their mode: one can be a hardlink to a file in the dependency cache.
 */
export async function unlock(dir: string): Promise<void> {
  try {
    const { mode } = await lstat(dir);
    if ((mode & 0o700) !== 0o700) await chmod(dir, mode | 0o700);
    for (const e of await readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await unlock(join(dir, e.name));
  } catch (e) {
    if (!gone(e)) throw e;
  }
}

/**
 * Deletes a folder for good, read-only folders in it included. Don't create it again: after the
 * first denied delete, the rest of `rm` can still be deleting (so unlock() can find folders gone).
 */
export async function removeTree(dir: string): Promise<void> {
  const remove = () => rm(dir, { recursive: true, force: true });
  await remove().catch(async (e: NodeJS.ErrnoException) => {
    if (e.code !== "EACCES" && e.code !== "EPERM") throw e;
    await unlock(dir);
    await remove();
  });
}
