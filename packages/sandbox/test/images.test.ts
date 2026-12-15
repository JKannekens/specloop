import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dockerProblem, isOfficialImage, pinImage, UnknownImageError } from "../src/index.js";

const A = `sha256:${"a".repeat(64)}`;
const B = `sha256:${"b".repeat(64)}`;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "specloop-images-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Stands in for docker: `local` are the images this machine has, `pull` is what happens on a pull. */
async function docker(opts: { local?: Record<string, string[]>; pulled?: string[]; pullError?: string }) {
  const bin = join(dir, "docker");
  const log = join(dir, "log");
  await writeFile(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const local = ${JSON.stringify(opts.local ?? {})};
if (args[0] === "pull") {
  const error = ${JSON.stringify(opts.pullError ?? null)};
  if (error) { console.error(error); process.exit(1); }
  fs.writeFileSync(${JSON.stringify(join(dir, "pulled"))}, "1");
} else if (args[0] === "image") {
  const digests = local[args.at(-1)] ?? (fs.existsSync(${JSON.stringify(join(dir, "pulled"))}) ? ${JSON.stringify(opts.pulled ?? [])} : undefined);
  if (!digests) { console.error("No such image"); process.exit(1); }
  console.log(JSON.stringify(digests));
}
`,
  );
  await chmod(bin, 0o755);
  return { dockerBin: bin, calls: async () => (await readFile(log, "utf8")).trim().split("\n").map((l) => l.split(" ").slice(0, 2).join(" ")) };
}

describe("pinImage", () => {
  it("adds the digest of the image this machine has, without a pull", async () => {
    const d = await docker({ local: { "python:3.12": [`mirror.example/python@${B}`, `python@${A}`] } });
    expect(await pinImage("python:3.12", d)).toBe(`python:3.12@${A}`);
    expect(await d.calls()).toEqual(["image inspect"]);
  });

  it("pulls an image it doesn't have", async () => {
    const d = await docker({ pulled: [`localhost:5000/team/app@${A}`] });
    expect(await pinImage("localhost:5000/team/app:1", d)).toBe(`localhost:5000/team/app:1@${A}`);
    expect(await d.calls()).toEqual(["image inspect", "pull --quiet", "image inspect"]);
  });

  it("keeps an image that is pinned already, or that only exists here", async () => {
    const d = await docker({ local: { [`python:3.12@${A}`]: [`python@${A}`], "mine:latest": [] } });
    expect(await pinImage(`python:3.12@${A}`, d)).toBe(`python:3.12@${A}`);
    expect(await pinImage("mine:latest", d)).toBe("mine:latest");
  });

  it("tells a wrong name from a pull that couldn't be done", async () => {
    const wrong = await docker({ pullError: "Error response from daemon: manifest for python:9.9 not found: manifest unknown" });
    await expect(pinImage("python:9.9", wrong)).rejects.toBeInstanceOf(UnknownImageError);
    const offline = await docker({ pullError: "dial tcp: lookup registry-1.docker.io: no such host" });
    const e = await pinImage("python:3.12", offline).catch((e: unknown) => e);
    expect(e).not.toBeInstanceOf(UnknownImageError);
    expect((e as Error).message).toMatch(/^Couldn't get the Docker image python:3\.12: .*no such host/);
  });
});

it.each([
  ["python:3.12-slim-bookworm", true],
  [`golang@${A}`, true],
  ["docker.io/library/node:22", true],
  ["ghcr.io/astral-sh/uv:latest", false],
  ["someone/python:3.12", false],
  ["localhost:5000/python", false],
])("%s is official: %s", (image, official) => {
  expect(isOfficialImage(image)).toBe(official);
});

it("says why Docker can't be used", async () => {
  expect(await dockerProblem((await docker({})).dockerBin)).toBeUndefined();
  expect(await dockerProblem(join(dir, "nothing-here"))).toMatch(/^Docker isn't available: .*ENOENT/);
});
