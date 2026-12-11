import type { Clause, Issue, ParsedSpec, ParsedTasks, Task } from "./types.js";
import { findPlaceholders } from "./util.js";

/** Attach to each task the acceptance clauses of the story it belongs to. */
export function linkTasks(spec: ParsedSpec, parsed: ParsedTasks): Task[] {
  const byStory = new Map<string, string[]>();
  for (const c of spec.clauses) {
    if (!c.story) continue;
    byStory.set(c.story, [...(byStory.get(c.story) ?? []), c.id]);
  }
  return parsed.tasks.map((t) => ({
    ...t,
    clauseIds: t.story ? (byStory.get(t.story) ?? []) : [],
  }));
}

/**
 * Check whether a spec (and optionally its tasks) is ready for agents to build.
 * Errors block a run; warnings are shown but don't block.
 */
export function validate(spec: ParsedSpec, parsed?: ParsedTasks): Issue[] {
  const issues: Issue[] = [];

  const seen = new Map<string, Clause>();
  for (const c of spec.clauses) {
    const prev = seen.get(c.id);
    if (prev) {
      issues.push({
        level: "error",
        code: "duplicate-id",
        message: `${c.id} is defined twice (lines ${prev.source.line} and ${c.source.line})`,
        ref: c.id,
        source: c.source,
      });
    }
    seen.set(c.id, c);

    for (const q of c.clarifications) {
      issues.push({
        level: "error",
        code: "needs-clarification",
        message: `${c.id} needs clarification: ${q}`,
        ref: c.id,
        source: c.source,
      });
    }
    for (const p of findPlaceholders(c.text)) {
      issues.push({
        level: "warning",
        code: "unfilled-placeholder",
        message: `${c.id} still contains template placeholder [${p}]`,
        ref: c.id,
        source: c.source,
      });
    }
    if (c.kind === "acceptance" && !c.gwt) {
      issues.push({
        level: "warning",
        code: "unparsed-scenario",
        message: `${c.id} is not in Given/When/Then form, so tests can't be generated reliably`,
        ref: c.id,
        source: c.source,
      });
    }
  }

  for (const s of spec.stories) {
    if (!spec.clauses.some((c) => c.story === s.id)) {
      issues.push({
        level: "error",
        code: "story-without-acceptance",
        message: `${s.id} "${s.title}" has no acceptance scenarios, so nothing can verify it`,
        ref: s.id,
        source: s.source,
      });
    }
  }

  if (parsed) {
    const storyIds = new Set(spec.stories.map((s) => s.id));
    const taskIds = new Set(parsed.tasks.map((t) => t.id));
    for (const t of parsed.tasks) {
      if (t.story && !storyIds.has(t.story)) {
        issues.push({
          level: "error",
          code: "unknown-story",
          message: `${t.id} references ${t.story}, which isn't in the spec`,
          ref: t.id,
          source: t.source,
        });
      }
      for (const d of t.dependsOn) {
        if (!taskIds.has(d)) {
          issues.push({
            level: "error",
            code: "unknown-dependency",
            message: `${t.id} depends on ${d}, which doesn't exist`,
            ref: t.id,
            source: t.source,
          });
        }
      }
    }
  }
  return issues;
}

export interface SpecDiff {
  added: Clause[];
  removed: Clause[];
  changed: { before: Clause; after: Clause }[];
}

/**
 * Compare two versions of a spec by clause ID and content hash.
 * Every test linked to a removed or changed clause is stale and must be re-verified.
 */
export function diffSpecs(before: ParsedSpec, after: ParsedSpec): SpecDiff {
  const prev = new Map(before.clauses.map((c) => [c.id, c]));
  const next = new Map(after.clauses.map((c) => [c.id, c]));
  const added = after.clauses.filter((c) => !prev.has(c.id));
  const removed = before.clauses.filter((c) => !next.has(c.id));
  const changed = after.clauses.flatMap((c) => {
    const b = prev.get(c.id);
    return b && b.hash !== c.hash ? [{ before: b, after: c }] : [];
  });
  return { added, removed, changed };
}
