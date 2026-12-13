/**
 * Re-grade saved runs with the current grader and reference material, without calling a model.
 * Reads each run's code and tests from <variant>/out/, re-runs src/grade.ts, and rewrites the
 * grade fields in results.jsonl (the previous file is kept as results.jsonl.bak).
 *
 *   tsx src/regrade.ts <flow>/<variant> "<reason>" [case filters…]
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DockerExecutor, Workspace } from "@specloop/sandbox";
import { loadCases } from "./cases.js";
import { gradeRun } from "./grade.js";

const [dir, reason, ...filters] = process.argv.slice(2);
if (!dir || !reason) {
  console.error('usage: tsx src/regrade.ts <flow>/<variant> "<reason>" [case filters…]');
  process.exit(2);
}
const executor = new DockerExecutor();
const cases = new Map(loadCases().map((c) => [c.id, c]));
const resultsPath = join(dir, "results.jsonl");
const rows = readFileSync(resultsPath, "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as Record<string, any>);

async function tree(root: string, sub: string): Promise<Record<string, string>> {
  if (!existsSync(join(root, sub))) return {};
  const ws = Workspace.at(root);
  const out: Record<string, string> = {};
  for (const f of await ws.list(sub)) out[f] = await ws.read(f);
  return out;
}

let changed = 0;
let next = 0;
const todo = rows.filter((r) => !filters.length || filters.some((f) => String(r.prompt_id).includes(f)));
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (next < todo.length) {
      const r = todo[next++]!;
      const c = cases.get(r.prompt_id);
      if (!c) throw new Error(`unknown case ${r.prompt_id}`);
      const out = join(dir, "out", `${r.prompt_id}_rep${r.rep}`);
      const { scores, details } = await gradeRun(
        c,
        { src: await tree(out, "src"), tests: await tree(out, "tests"), specloopStatus: r.specloop_status },
        executor,
      );
      const before = JSON.stringify(r.grade);
      if (before !== JSON.stringify(scores)) {
        changed++;
        console.log(`${r.prompt_id} rep${r.rep}: ${before} -> ${JSON.stringify(scores)}`);
      }
      r.grade = scores;
      r.grading = details;
      r.meta = { ...(r.meta ?? {}), regraded: reason };
      writeFileSync(join(out, "grading.json"), JSON.stringify({ scores, ...details }, null, 2) + "\n");
    }
  }),
);
copyFileSync(resultsPath, resultsPath + ".bak");
writeFileSync(resultsPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(`re-graded ${todo.length} run(s), ${changed} changed`);
