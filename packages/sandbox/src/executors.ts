import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { symlink, lstat } from "node:fs/promises";
import { join } from "node:path";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface ExecOptions {
  timeoutMs: number;
}

/** Runs a shell command inside a workspace directory. */
export interface Executor {
  readonly kind: string;
  run(workdir: string, command: string, opts: ExecOptions): Promise<ExecResult>;
}

const MAX_OUTPUT = 64 * 1024;

function capture(stream: NodeJS.ReadableStream | null, sink: { s: string }) {
  stream?.on("data", (chunk: Buffer) => {
    if (sink.s.length < MAX_OUTPUT) sink.s += chunk.toString("utf8");
  });
}

function truncate(s: string): string {
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + "\n…[output truncated]" : s;
}

/** Runs a program on the host and keeps the start of its output. */
export function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; detached?: boolean; onTimeout?: () => void },
): Promise<ExecResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: opts.detached ?? false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = { s: "" };
    const err = { s: "" };
    capture(child.stdout, out);
    capture(child.stderr, err);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      opts.onTimeout?.();
      try {
        // Negative pid kills the whole process group (detached children included).
        if (opts.detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }, opts.timeoutMs);
    const finish = (code: number | null, extra = "") => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: truncate(out.s),
        stderr: truncate(err.s + extra),
        timedOut,
        durationMs: Date.now() - started,
      });
    };
    child.on("error", (e) => finish(null, `\n${e.message}`));
    child.on("close", (code) => finish(code));
  });
}

/**
 * Runs commands directly on the host in the workspace folder.
 * NOT isolated: for local development and tests only. Agents get DockerExecutor.
 */
export class LocalExecutor implements Executor {
  readonly kind = "local";

  /**
   * @param depsDir a folder whose node_modules (vitest, typescript) is linked into each workspace
   * @param env extra environment variables for every command
   */
  constructor(
    private readonly depsDir: string,
    private readonly env: Readonly<Record<string, string>> = {},
  ) {}

  async run(workdir: string, command: string, opts: ExecOptions): Promise<ExecResult> {
    const link = join(workdir, "node_modules");
    if (!(await lstat(link).catch(() => undefined))) {
      await symlink(join(this.depsDir, "node_modules"), link, "dir");
    }
    return runProcess("sh", ["-c", command], {
      cwd: workdir,
      // A minimal environment: no API keys or tokens from the parent process leak in.
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: workdir, CI: "1", NO_COLOR: "1", ...this.env },
      timeoutMs: opts.timeoutMs,
      detached: true,
    });
  }
}

export interface DockerOptions {
  image: string;
  memory: string;
  cpus: string;
  pidsLimit: number;
  network: "none" | "bridge";
  dockerBin: string;
  /** uid:gid to run as inside the container. Defaults to the host user. */
  user: string;
  /**
   * Link the image's /deps/node_modules into the workspace before each command. True for the
   * runner image; false for a project's own image, whose dependencies are in the workspace.
   */
  linkDeps: boolean;
  /** Folders in the workspace, relative to it, mounted read-only: a project's dependencies (Deps.paths). */
  readOnly: string[];
  /** Folders inside the read-only ones that stay writable: tools' scratch folders (Deps.scratch). */
  writable: string[];
  /** Extra environment variables for every command. */
  env: Readonly<Record<string, string>>;
}

export const DEFAULT_DOCKER: DockerOptions = {
  image: "specloop-runner:latest",
  memory: "1g",
  cpus: "1",
  pidsLimit: 256,
  network: "none",
  dockerBin: "docker",
  user: hostUser(),
  linkDeps: true,
  readOnly: [],
  writable: [],
  env: {},
};

/**
 * Run containers as the host user, so files they write in the mounted workspace stay
 * readable and writable on the host (workspaces are created with mode 0700).
 */
export function hostUser(): string {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return uid === undefined || gid === undefined ? "1000:1000" : `${uid}:${gid}`;
}

/**
 * Runs each command in a fresh container: no network, capped memory/CPU/processes,
 * read-only root filesystem, all capabilities dropped, running as the host's (non-root) user.
 * Only the workspace is mounted, read-write.
 */
export class DockerExecutor implements Executor {
  readonly kind = "docker";
  readonly options: DockerOptions;

  constructor(options: Partial<DockerOptions> = {}) {
    this.options = { ...DEFAULT_DOCKER, ...options };
  }

  buildArgs(workdir: string, command: string, name: string): string[] {
    const o = this.options;
    return [
      "run", "--rm",
      "--name", name,
      "--network", o.network,
      "--memory", o.memory,
      "--memory-swap", o.memory,
      "--cpus", o.cpus,
      "--pids-limit", String(o.pidsLimit),
      "--read-only",
      "--tmpfs", "/tmp:rw,size=256m",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges",
      "--user", o.user,
      "-e", "CI=1",
      "-e", "NO_COLOR=1",
      "-e", "HOME=/tmp",
      ...Object.entries(o.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "-v", `${workdir}:/work:rw`,
      ...o.readOnly.flatMap((p) => ["-v", `${workdir}/${p}:/work/${p}:ro`]),
      ...o.writable.flatMap((p) => ["-v", `${workdir}/${p}:/work/${p}:rw`]),
      "-w", "/work",
      o.image,
      "sh", "-c", o.linkDeps ? `ln -sfn /deps/node_modules node_modules && ${command}` : command,
    ];
  }

  run(workdir: string, command: string, opts: ExecOptions): Promise<ExecResult> {
    const name = `specloop-${randomBytes(6).toString("hex")}`;
    const bin = this.options.dockerBin;
    return runProcess(bin, this.buildArgs(workdir, command, name), {
      timeoutMs: opts.timeoutMs,
      env: process.env,
      // Killing the docker CLI doesn't stop the container, so kill it by name.
      onTimeout: () => void spawn(bin, ["kill", name], { stdio: "ignore" }).on("error", () => {}),
    });
  }
}
