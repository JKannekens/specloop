import { runProcess } from "./executors.js";

/** An image that can't be used: its name is wrong, or there's no such tag. Another name would fix it. */
export class UnknownImageError extends Error {}

/** Whether an image is one of Docker's own ("python:3.12"), and not from an account or another registry. */
export function isOfficialImage(image: string): boolean {
  return !repository(image).replace(/^(?:index\.)?docker\.io\//, "").replace(/^library\//, "").includes("/");
}

/** The name without its tag and digest. A colon before the last slash is a registry's port. */
const repository = (image: string) => image.replace(/@.*$/, "").replace(/:[^/:]*$/, "");

/**
 * An image with its digest: "python:3.12" becomes "python:3.12@sha256:…", so a tag that moves later
 * doesn't change what runs. Pulls the image when this machine doesn't have it. An image that was
 * built here and has no digest stays as it is.
 */
export async function pinImage(image: string, opts: { dockerBin?: string; timeoutMs?: number } = {}): Promise<string> {
  const docker = (...args: string[]) => runProcess(opts.dockerBin ?? "docker", args, { timeoutMs: opts.timeoutMs ?? 10 * 60_000, env: process.env });
  const inspect = async () => {
    const r = await docker("image", "inspect", "--format", "{{json .RepoDigests}}", image);
    return r.code === 0 ? ((JSON.parse(r.stdout) as string[] | null) ?? []) : undefined;
  };
  let digests = await inspect();
  if (!digests) {
    const r = await docker("pull", "--quiet", image);
    if (r.code !== 0) {
      const why = (r.stderr || r.stdout).trim().slice(-500);
      const message = `Couldn't get the Docker image ${image}${r.timedOut ? " in time" : ""}: ${why}`;
      throw /not found|manifest unknown|no such manifest|no matching manifest|access denied|does not exist|invalid reference/i.test(why) ? new UnknownImageError(message) : new Error(message);
    }
    digests = (await inspect()) ?? [];
  }
  if (image.includes("@")) return image;
  const found = digests.find((d) => repository(d) === repository(image)) ?? digests[0];
  return found ? `${image}@${found.split("@")[1]}` : image;
}

/** Why Docker can't be used on this machine now, or undefined when it can. */
export async function dockerProblem(dockerBin = "docker"): Promise<string | undefined> {
  const r = await runProcess(dockerBin, ["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000, env: process.env });
  return r.code === 0 ? undefined : `Docker isn't available: ${(r.stderr || r.stdout).trim().slice(0, 300) || "no answer"}`;
}
