import type { ExecResult, Executor } from "./executors.js";
import { Workspace } from "./workspace.js";

export * from "./executors.js";
export * from "./workspace.js";
export * from "./glob.js";
export * from "./project.js";
export * from "./deps.js";
export * from "./images.js";

/** A workspace plus a way to run commands in it. */
export class Sandbox {
  constructor(
    readonly workspace: Workspace,
    private readonly executor: Executor,
    private readonly defaultTimeoutMs = 120_000,
  ) {}

  get kind(): string {
    return this.executor.kind;
  }

  exec(command: string, timeoutMs = this.defaultTimeoutMs): Promise<ExecResult> {
    return this.executor.run(this.workspace.root, command, { timeoutMs });
  }

  static async create(executor: Executor, prefix?: string): Promise<Sandbox> {
    return new Sandbox(await Workspace.create(prefix), executor);
  }

  dispose(): Promise<void> {
    return this.workspace.dispose();
  }
}
