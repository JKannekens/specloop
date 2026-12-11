#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkTasks, validate } from "./analyze.js";
import { parseSpec } from "./parse-spec.js";
import { parseTasks } from "./parse-tasks.js";

/**
 * Usage: specloop-parse <feature-dir> [--json]
 * <feature-dir> is a Spec Kit feature folder, e.g. specs/001-url-shortener
 */
const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const asJson = args.includes("--json");

if (!dir) {
  console.error("Usage: specloop-parse <feature-dir> [--json]");
  process.exit(2);
}

const specPath = join(dir, "spec.md");
const tasksPath = join(dir, "tasks.md");
if (!existsSync(specPath)) {
  console.error(`No spec.md in ${dir}`);
  process.exit(2);
}

const spec = parseSpec(readFileSync(specPath, "utf8"), specPath);
const tasks = existsSync(tasksPath) ? parseTasks(readFileSync(tasksPath, "utf8"), tasksPath) : undefined;
const linked = tasks ? linkTasks(spec, tasks) : [];
const issues = validate(spec, tasks);
const errors = issues.filter((i) => i.level === "error");

if (asJson) {
  console.log(JSON.stringify({ spec, tasks: linked, issues }, null, 2));
} else {
  console.log(`${spec.title || "(untitled)"}`);
  console.log(`  ${spec.stories.length} stories, ${spec.clauses.length} clauses, ${linked.length} tasks`);
  for (const s of spec.stories) {
    const n = spec.clauses.filter((c) => c.story === s.id).length;
    console.log(`  ${s.id} [${s.priority ?? "-"}] ${s.title}  (${n} acceptance)`);
  }
  for (const i of issues) {
    console.log(`  ${i.level === "error" ? "✗" : "!"} ${i.message}  (${i.source?.file}:${i.source?.line})`);
  }
  console.log(errors.length ? `\nBlocked: ${errors.length} error(s).` : "\nReady to build.");
}
process.exit(errors.length ? 1 : 0);
