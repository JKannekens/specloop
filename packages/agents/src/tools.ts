import { PathEscapeError, type Sandbox, type Workspace } from "@specloop/sandbox";
import { ToolError, ToolRefused, type Tool } from "./loop.js";

const MAX_FILE_BYTES = 200_000;

function str(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  if (typeof v !== "string") throw new ToolError(`"${key}" must be a string`);
  return v;
}

/** A path the workspace rejects (escapes it, node_modules, a symlink) is a refusal, not a mistake. */
function refuseEscapes(e: unknown): never {
  if (e instanceof PathEscapeError) throw new ToolRefused(e.message);
  throw e;
}

const under = (prefixes: string[]) => (p: string) =>
  prefixes.some((pre) => p === pre.replace(/\/$/, "") || p.startsWith(pre.endsWith("/") ? pre : pre + "/"));

/**
 * read_file, write_file and list_files scoped to folders.
 * The builder gets src/ only; the test agent gets tests/ only. Neither can see the other's work.
 */
export function fileTools(ws: Workspace, scope: { read: string[]; write: string[] }): Tool[] {
  const canRead = under(scope.read);
  const canWrite = under(scope.write);
  return [
    {
      name: "write_file",
      description: `Create or overwrite a file. Allowed folders: ${scope.write.join(", ")}. Always send the full file content.`,
      input_schema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path relative to the project root, e.g. src/index.ts" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
      async run(input) {
        const path = str(input, "path");
        const content = str(input, "content");
        if (!canWrite(path)) throw new ToolRefused(`You can only write in: ${scope.write.join(", ")}`);
        if (content.length > MAX_FILE_BYTES) throw new ToolError("File too large");
        await ws.write(path, content).catch(refuseEscapes);
        return `Wrote ${path} (${content.split("\n").length} lines)`;
      },
    },
    {
      name: "read_file",
      description: `Read a file. Allowed folders: ${scope.read.join(", ")}.`,
      input_schema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
      async run(input) {
        const path = str(input, "path");
        if (!canRead(path)) throw new ToolRefused(`You can only read in: ${scope.read.join(", ")}`);
        return ws.read(path).catch((e: unknown) => {
          if (e instanceof PathEscapeError) refuseEscapes(e);
          throw new ToolError(`No such file: ${path}`);
        });
      },
    },
    {
      name: "list_files",
      description: "List the files you are allowed to read.",
      input_schema: { type: "object", properties: {} },
      async run() {
        const files = (await ws.list()).filter(canRead);
        return files.length ? files.join("\n") : "(no files yet)";
      },
    },
  ];
}

/**
 * Lets an agent run a fixed set of named checks, never arbitrary shell.
 * Output is trimmed so a noisy compiler can't flood the context.
 */
export function checkTool(sandbox: Sandbox, checks: Record<string, string>, timeoutMs = 120_000): Tool {
  const names = Object.keys(checks);
  return {
    name: "run_check",
    description: `Run a project check in the sandbox and get its output. Available: ${names.join(", ")}.`,
    input_schema: {
      type: "object",
      properties: { check: { type: "string", enum: names } },
      required: ["check"],
    },
    async run(input) {
      const name = str(input, "check");
      const cmd = checks[name];
      if (!cmd) throw new ToolError(`Unknown check. Use one of: ${names.join(", ")}`);
      const r = await sandbox.exec(cmd, timeoutMs);
      const out = (r.stdout + "\n" + r.stderr).trim().split("\n").slice(-80).join("\n");
      const status = r.timedOut ? "TIMED OUT" : r.code === 0 ? PASSED : `FAILED (exit ${r.code})`;
      return `${name}: ${status}\n${out}`;
    },
  };
}

const PASSED = "PASSED";

/** Whether a `run_check` result says the check passed. */
export function checkPassed(check: string, output: string): boolean {
  return output.startsWith(`${check}: ${PASSED}\n`);
}

export function finishTool(description: string): Tool {
  return {
    name: "finish",
    description,
    finishes: true,
    input_schema: {
      type: "object",
      properties: { summary: { type: "string", description: "One or two sentences on what you did." } },
      required: ["summary"],
    },
    async run() {
      return "Done.";
    },
  };
}
