import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findConstitution } from "../src/index.js";

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-constitution-"));
  root = join(dir, "project");
  await mkdir(root);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const put = async (path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};

const CURRENT = ".specify/memory/constitution.md";
const OLDER = "memory/constitution.md";

describe("findConstitution", () => {
  it("finds the current Spec Kit location", async () => {
    await put(CURRENT, "# Shop Constitution\n\n### I. No runtime dependencies\n");
    expect(findConstitution(root)).toEqual({ path: CURRENT, text: "# Shop Constitution\n\n### I. No runtime dependencies\n" });
  });

  it("finds the older location", async () => {
    await put(OLDER, "# Shop Constitution\n");
    expect(findConstitution(root)).toEqual({ path: OLDER, text: "# Shop Constitution\n" });
  });

  it("prefers the current location when both exist", async () => {
    await put(CURRENT, "# current\n");
    await put(OLDER, "# older\n");
    expect(findConstitution(root)?.path).toBe(CURRENT);
  });

  it("returns null when there is none, or no root", async () => {
    expect(findConstitution(root)).toBeNull();
    expect(findConstitution(join(dir, "nowhere"))).toBeNull();
  });

  it("ignores a file that leads out of the project through a symlink", async () => {
    await writeFile(join(dir, "outside.md"), "# Someone else's rules\n");
    await mkdir(join(root, ".specify", "memory"), { recursive: true });
    await symlink(join(dir, "outside.md"), join(root, CURRENT));
    expect(findConstitution(root)).toBeNull();
  });

  it("ignores a folder symlink that leads out of the project", async () => {
    await mkdir(join(dir, "elsewhere", "memory"), { recursive: true });
    await writeFile(join(dir, "elsewhere", "memory", "constitution.md"), "# Someone else's rules\n");
    await symlink(join(dir, "elsewhere"), join(root, ".specify"));
    await put(OLDER, "# Shop Constitution\n");
    expect(findConstitution(root)?.path).toBe(OLDER);
  });

  it("follows a symlink that stays inside the project", async () => {
    await put("docs/rules.md", "# Shop Constitution\n");
    await mkdir(join(root, ".specify", "memory"), { recursive: true });
    await symlink(join(root, "docs", "rules.md"), join(root, CURRENT));
    expect(findConstitution(root)).toEqual({ path: CURRENT, text: "# Shop Constitution\n" });
  });

  it("skips a folder, an empty file and Spec Kit's unfilled template", async () => {
    await mkdir(join(root, CURRENT), { recursive: true });
    expect(findConstitution(root)).toBeNull();

    await put(OLDER, "  \n");
    expect(findConstitution(root)).toBeNull();

    await put(OLDER, "# [PROJECT_NAME] Constitution\n\n### [PRINCIPLE_1_NAME]\n[PRINCIPLE_1_DESCRIPTION]\n");
    expect(findConstitution(root)).toBeNull();
  });

  it("falls back to the older location when the current one is still the template", async () => {
    await put(CURRENT, "# [PROJECT_NAME] Constitution\n");
    await put(OLDER, "# Shop Constitution\n");
    expect(findConstitution(root)?.path).toBe(OLDER);
  });
});
