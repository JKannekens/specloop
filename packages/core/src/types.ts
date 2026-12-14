import { z } from "zod";

export const SourceRef = z.object({
  file: z.string(),
  line: z.number().int().nonnegative(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const ClauseKind = z.enum(["requirement", "acceptance", "success", "edge"]);
export type ClauseKind = z.infer<typeof ClauseKind>;

export const Priority = z.string().regex(/^P\d+$/);

export const GivenWhenThen = z.object({
  given: z.string(),
  when: z.string(),
  then: z.string(),
});
export type GivenWhenThen = z.infer<typeof GivenWhenThen>;

/** One verifiable statement from a spec. Tests and code link back to `id`. */
export const Clause = z.object({
  id: z.string(), // "FR-003" | "US1-AS2" | "SC-001" | "EC-1"
  kind: ClauseKind,
  text: z.string(),
  story: z.string().optional(), // "US1"
  priority: Priority.optional(),
  gwt: GivenWhenThen.optional(),
  /** Open questions from [NEEDS CLARIFICATION: ...] markers. Non-empty = blocked. */
  clarifications: z.array(z.string()),
  /** Short content hash of the normalized text, used for drift detection. */
  hash: z.string(),
  source: SourceRef,
});
export type Clause = z.infer<typeof Clause>;

export const Story = z.object({
  id: z.string(), // "US1"
  number: z.number().int().positive(),
  title: z.string(),
  priority: Priority.optional(),
  description: z.string(),
  whyPriority: z.string().optional(),
  independentTest: z.string().optional(),
  source: SourceRef,
});
export type Story = z.infer<typeof Story>;

export const Entity = z.object({
  name: z.string(),
  description: z.string(),
  source: SourceRef,
});
export type Entity = z.infer<typeof Entity>;

export const ParsedSpec = z.object({
  title: z.string(),
  meta: z.record(z.string()),
  stories: z.array(Story),
  clauses: z.array(Clause),
  entities: z.array(Entity),
  assumptions: z.array(z.string()),
});
export type ParsedSpec = z.infer<typeof ParsedSpec>;

export const Task = z.object({
  id: z.string(), // "T012"
  done: z.boolean(),
  parallel: z.boolean(),
  story: z.string().optional(), // "US1"
  phase: z.string().optional(),
  description: z.string(),
  files: z.array(z.string()),
  dependsOn: z.array(z.string()),
  /** Filled in by linkTasks(): clauses this task is expected to satisfy. */
  clauseIds: z.array(z.string()),
  source: SourceRef,
});
export type Task = z.infer<typeof Task>;

export const ParsedTasks = z.object({
  title: z.string(),
  tasks: z.array(Task),
});
export type ParsedTasks = z.infer<typeof ParsedTasks>;

export type IssueLevel = "error" | "warning";
export interface Issue {
  level: IssueLevel;
  code:
    | "needs-clarification"
    | "duplicate-id"
    | "story-without-acceptance"
    | "unfilled-placeholder"
    | "unparsed-scenario"
    | "unknown-story"
    | "unknown-dependency"
    /** The project's test suite couldn't run at the base commit (a run on existing code). */
    | "project-suite"
    /** plan.md still has Spec Kit template text. */
    | "plan-template-text"
    /** Neither plan.md nor contracts/ defines the public interface. */
    | "no-public-interface";
  message: string;
  ref?: string;
  source?: SourceRef;
}
