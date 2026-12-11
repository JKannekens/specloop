import type { Clause, ParsedSpec, Task } from "@specloop/core";

/** Render a parsed spec compactly for a prompt, grouped by story. */
export function renderSpec(spec: ParsedSpec, opts: { includeEdge?: boolean } = {}): string {
  const lines: string[] = [`# ${spec.title}`];
  for (const s of spec.stories) {
    lines.push("", `## ${s.id} (${s.priority ?? "-"}): ${s.title}`, s.description);
    for (const c of spec.clauses.filter((c) => c.story === s.id)) lines.push(`- ${renderClause(c)}`);
  }
  const reqs = spec.clauses.filter((c) => c.kind === "requirement");
  if (reqs.length) lines.push("", "## Requirements", ...reqs.map((c) => `- ${c.id}: ${c.text}`));
  if (opts.includeEdge !== false) {
    const edges = spec.clauses.filter((c) => c.kind === "edge");
    if (edges.length) lines.push("", "## Edge cases", ...edges.map((c) => `- ${c.id}: ${c.text}`));
  }
  if (spec.entities.length)
    lines.push("", "## Entities", ...spec.entities.map((e) => `- ${e.name}: ${e.description}`));
  if (spec.assumptions.length) lines.push("", "## Assumptions", ...spec.assumptions.map((a) => `- ${a}`));
  return lines.join("\n");
}

export function renderClause(c: Clause): string {
  if (c.gwt) return `${c.id}: Given ${c.gwt.given}, When ${c.gwt.when}, Then ${c.gwt.then}`;
  return `${c.id}: ${c.text}`;
}

export function renderTasks(tasks: Task[]): string {
  return tasks
    .map((t) => `- ${t.done ? "[x]" : "[ ]"} ${t.id}${t.story ? ` (${t.story})` : ""}: ${t.description}`)
    .join("\n");
}
