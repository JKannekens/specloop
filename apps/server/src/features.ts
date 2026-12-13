import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { linkTasks, parseSpec, parseTasks, validate, type Issue, type ParsedSpec, type ParsedTasks } from "@specloop/core";

export const SAFE_ID = /^[A-Za-z0-9][\w.-]*$/;

export interface Feature {
  id: string;
  dir: string;
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  issues: Issue[];
}

/**
 * Spec Kit feature folders under one root (folders that contain spec.md).
 * Features are only ever looked up by folder name, never by path, so a request
 * can't point the server at arbitrary files.
 */
export class FeatureRepo {
  constructor(readonly root: string) {}

  ids(): string[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((d) => SAFE_ID.test(d) && statSync(join(this.root, d)).isDirectory())
      .filter((d) => existsSync(join(this.root, d, "spec.md")))
      .sort();
  }

  get(id: string): Feature | undefined {
    if (!SAFE_ID.test(id) || !this.ids().includes(id)) return undefined;
    const dir = join(this.root, id);
    const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : undefined);
    const spec = parseSpec(read("spec.md")!, "spec.md");
    const tasksRaw = read("tasks.md");
    const parsed = tasksRaw ? parseTasks(tasksRaw, "tasks.md") : undefined;
    // Each task's clauseIds lists the clauses of its user story, for the dashboard's clause view.
    const tasks = parsed ? { ...parsed, tasks: linkTasks(spec, parsed) } : undefined;
    return { id, dir, spec, plan: read("plan.md") ?? "", ...(tasks ? { tasks } : {}), issues: validate(spec, parsed) };
  }
}
