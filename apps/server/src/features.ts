import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FeatureDoc } from "@specloop/agents";
import { linkTasks, parseSpec, parseTasks, planIssues, validate, type Issue, type ParsedSpec, type ParsedTasks } from "@specloop/core";

export const SAFE_ID = /^[A-Za-z0-9][\w.-]*$/;

export interface Feature {
  id: string;
  dir: string;
  spec: ParsedSpec;
  plan: string;
  tasks?: ParsedTasks;
  /** Spec Kit's contracts/ files and data-model.md, which both agents get after the plan. */
  docs: FeatureDoc[];
  issues: Issue[];
}

/** At most this much of contracts/ and data-model.md goes to the agents. */
const MAX_DOCS_BYTES = 100 * 1024;

/**
 * Spec Kit feature folders under one root (folders that contain spec.md).
 * Features are only ever looked up by folder name, never by path, so a request
 * can't point the server at arbitrary files.
 */
export class FeatureRepo {
  /** @param opts.checkPlan also warn about the plan (template text, no public interface): for runs on existing code */
  constructor(
    readonly root: string,
    private readonly opts: { checkPlan?: boolean } = {},
  ) {}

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
    const plan = read("plan.md") ?? "";
    const docs = readDocs(dir);
    const issues = validate(spec, parsed);
    if (this.opts.checkPlan) issues.push(...planIssues(plan, { hasContracts: docs.some((d) => d.title.startsWith("Contract")) }));
    return { id, dir, spec, plan, ...(tasks ? { tasks } : {}), docs, issues };
  }
}

/**
 * The feature's contracts/ files (Spec Kit puts the public interface there) and data-model.md,
 * up to MAX_DOCS_BYTES. Symlinks are skipped, so nothing outside the feature folder is read.
 */
function readDocs(dir: string): FeatureDoc[] {
  const docs: FeatureDoc[] = [];
  let bytes = 0;
  const add = (title: string, file: string) => {
    const st = lstatSync(file, { throwIfNoEntry: false });
    if (!st?.isFile() || bytes + st.size > MAX_DOCS_BYTES) return;
    const content = readFileSync(file, "utf8");
    if (content.includes("\0")) return;
    bytes += st.size;
    docs.push({ title, content });
  };
  const walk = (rel: string) => {
    const abs = join(dir, rel);
    const st = lstatSync(abs, { throwIfNoEntry: false });
    if (!st?.isDirectory()) return;
    for (const name of readdirSync(abs).sort()) {
      const p = `${rel}/${name}`;
      const s = lstatSync(join(dir, p));
      if (s.isDirectory()) walk(p);
      else if (s.isFile()) add(`Contract: ${p}`, join(dir, p));
    }
  };
  walk("contracts");
  add("Data model", join(dir, "data-model.md"));
  return docs;
}
