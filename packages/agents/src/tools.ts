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

const MAX_LISTED = 500;
const MAX_MATCHES = 100;
const MAX_LINES = 2000;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;

/**
 * The tools that only read a project: `list_files` takes a folder, `read_file` takes line ranges
 * for long files, and `search` finds text across files, because a real repository is too big to
 * read whole. `hidden` files (installed dependencies) are only listed and searched when the agent
 * names their folder.
 */
export function projectReadTools(ws: Workspace, hidden?: (path: string) => boolean): Tool[] {
  const listIn = async (dir: string) => {
    const files = await ws.list(dir).catch((e: unknown) => {
      if (e instanceof PathEscapeError) refuseEscapes(e);
      throw e;
    });
    return hidden && !hidden(dir) ? files.filter((f) => !hidden(f)) : files;
  };
  return [
    {
      name: "read_file",
      description: `Read a file in the project. For a long file, pass from and to (line numbers, from 1) to read part of it; without them you get the first ${MAX_LINES} lines.`,
      input_schema: {
        type: "object",
        properties: { path: { type: "string" }, from: { type: "integer", minimum: 1 }, to: { type: "integer", minimum: 1 } },
        required: ["path"],
      },
      async run(input) {
        const path = str(input, "path");
        const content = await ws.read(path).catch((e: unknown) => {
          if (e instanceof PathEscapeError) refuseEscapes(e);
          throw new ToolError(`No such file: ${path}`);
        });
        if (content.slice(0, 8192).includes("\0")) throw new ToolError(`${path} is a binary file`);
        const lines = content.split("\n");
        const ranged = input.from !== undefined || input.to !== undefined;
        if (!ranged && lines.length <= MAX_LINES) return content;
        const from = Math.max(1, Number(input.from ?? 1));
        const to = Math.min(lines.length, Number(input.to ?? from + MAX_LINES - 1));
        if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) throw new ToolError("from and to must be line numbers, with from <= to");
        return `[${path}: lines ${from}-${to} of ${lines.length}]\n${lines.slice(from - 1, to).join("\n")}`;
      },
    },
    {
      name: "list_files",
      description: `List the project's files, or the files in one folder. At most ${MAX_LISTED} at a time.`,
      input_schema: { type: "object", properties: { dir: { type: "string", description: "A folder, e.g. src/api. Default: the whole project." } } },
      async run(input) {
        const dir = typeof input.dir === "string" && input.dir.trim() && input.dir.trim() !== "." ? input.dir.trim().replace(/\/+$/, "") : ".";
        const files = await listIn(dir);
        if (!files.length) return "(no files)";
        if (files.length <= MAX_LISTED) return files.join("\n");
        return `${files.slice(0, MAX_LISTED).join("\n")}\n… ${files.length - MAX_LISTED} more. List a folder to see them.`;
      },
    },
    {
      name: "search",
      description: `Find text in the project's files. Returns path:line: text for at most ${MAX_MATCHES} matching lines.`,
      input_schema: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "The text to find." },
          regex: { type: "boolean", description: "Treat pattern as a JavaScript regular expression. Default false." },
          dir: { type: "string", description: "Only search this folder." },
        },
        required: ["pattern"],
      },
      async run(input) {
        const pattern = str(input, "pattern");
        if (!pattern) throw new ToolError("pattern must not be empty");
        let re: RegExp;
        try {
          re = new RegExp(input.regex === true ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        } catch (e) {
          throw new ToolError(`Invalid regular expression: ${(e as Error).message}`);
        }
        const dir = typeof input.dir === "string" && input.dir.trim() ? input.dir.trim().replace(/\/+$/, "") : ".";
        const files = await listIn(dir);
        const out: string[] = [];
        for (const f of files) {
          const content = await ws.read(f).catch(() => "");
          if (content.length > MAX_SEARCH_FILE_BYTES || content.slice(0, 8192).includes("\0")) continue;
          const lines = content.split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (!re.test(lines[i]!)) continue;
            out.push(`${f}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
            if (out.length >= MAX_MATCHES) return `${out.join("\n")}\n… stopped at ${MAX_MATCHES} matches. Narrow the pattern or the folder.`;
          }
        }
        return out.length ? out.join("\n") : "(no matches)";
      },
    },
  ];
}

/**
 * File tools for a run on a project's existing code: the agent can read the whole workspace, and
 * write (and, for the builder, delete) wherever `refusal` allows. Paths written or deleted go into
 * `touched`. `hidden` is as in projectReadTools.
 */
export function projectFileTools(
  ws: Workspace,
  scope: {
    refusal: (path: string) => string | undefined;
    hidden?: (path: string) => boolean;
    canDelete: boolean;
    touched?: Set<string>;
    writeHint: string;
  },
): Tool[] {
  const refuse = (path: string) => {
    const why = scope.refusal(path);
    if (why) throw new ToolRefused(why);
  };
  const tools: Tool[] = [
    {
      name: "write_file",
      description: `Create or overwrite a file. ${scope.writeHint} Always send the full file content.`,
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
        refuse(path);
        if (content.length > MAX_FILE_BYTES) throw new ToolError("File too large");
        await ws.write(path, content).catch(refuseEscapes);
        scope.touched?.add(path);
        return `Wrote ${path} (${content.split("\n").length} lines)`;
      },
    },
    ...projectReadTools(ws, scope.hidden),
  ];
  if (scope.canDelete) {
    tools.push({
      name: "delete_file",
      description: "Delete a file you are allowed to change.",
      input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      async run(input) {
        const path = str(input, "path");
        refuse(path);
        await ws.delete(path).catch((e: unknown) => {
          if (e instanceof PathEscapeError) refuseEscapes(e);
          throw new ToolError(`No such file: ${path}`);
        });
        scope.touched?.add(path);
        return `Deleted ${path}`;
      },
    });
  }
  return tools;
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
