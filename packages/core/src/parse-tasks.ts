import type { ListItem } from "mdast";
import type { ParsedTasks, Task } from "./types.js";
import { lineOf, normalize, parseMarkdown, text } from "./util.js";

// "[ ] T012 [P] [US1] Create model in src/models/x.py (depends on T010)"
const TASK_RE = /^(?:\[( |x|X)\]\s+)?(T\d+)\s+((?:\[[^\]]+\]\s*)*)([\s\S]+)$/;
const FILE_RE = /(?:^|[\s(`])((?:[\w.\-[\]]+\/)+[\w.\-[\]]+\.[A-Za-z0-9]+)/g;
const DEPENDS_RE = /\(depends on ([^)]+)\)/i;

export function parseTaskLine(
  raw: string,
  ctx: { file: string; line: number; phase?: string; checked?: boolean | null },
): Task | undefined {
  const m = TASK_RE.exec(normalize(raw));
  if (!m) return undefined;
  const flags = [...(m[3] ?? "").matchAll(/\[([^\]]+)\]/g)].map((f) => f[1]!.trim());
  const description = m[4]!.trim();
  const story = flags.find((f) => /^US\d+$/i.test(f))?.toUpperCase();
  const depends = DEPENDS_RE.exec(description)?.[1] ?? "";
  const done = typeof ctx.checked === "boolean" ? ctx.checked : (m[1] ?? " ").toLowerCase() === "x";
  return {
    id: m[2]!,
    done,
    parallel: flags.some((f) => f.toUpperCase() === "P"),
    ...(story ? { story } : {}),
    ...(ctx.phase ? { phase: ctx.phase } : {}),
    description,
    files: [...description.matchAll(FILE_RE)].map((f) => f[1]!),
    dependsOn: [...depends.matchAll(/T\d+/g)].map((d) => d[0]),
    clauseIds: [],
    source: { file: ctx.file, line: ctx.line },
  };
}

/** Parse a Spec Kit tasks.md into structured tasks, grouped by phase. */
export function parseTasks(markdown: string, file = "tasks.md"): ParsedTasks {
  const root = parseMarkdown(markdown);
  const tasks: Task[] = [];
  let title = "";
  let phase: string | undefined;

  for (const node of root.children) {
    if (node.type === "heading") {
      const h = text(node);
      if (node.depth === 1) title = h.replace(/^Tasks:\s*/i, "");
      else if (node.depth === 2) phase = /^Phase\s+\d+/i.test(h) ? h : undefined;
      continue;
    }
    if (node.type !== "list") continue;
    node.children.forEach((item: ListItem) => {
      const task = parseTaskLine(text(item), {
        file,
        line: lineOf(item),
        ...(phase ? { phase } : {}),
        checked: item.checked ?? null,
      });
      if (task) tasks.push(task);
    });
  }
  return { title, tasks };
}
