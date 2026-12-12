import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffSpecs, linkTasks, parseGwt, parseSpec, parseTaskLine, parseTasks, validate } from "../src/index.js";

const fx = (p: string) => readFileSync(join(__dirname, "fixtures", p), "utf8");

describe("parseSpec on a filled spec", () => {
  const spec = parseSpec(fx("url-shortener/spec.md"));

  it("reads title and metadata", () => {
    expect(spec.title).toBe("URL Shortener");
    expect(spec.meta["Status"]).toBe("Draft");
    expect(spec.meta["Feature Branch"]).toBe("001-url-shortener");
  });

  it("reads stories with priority and test notes", () => {
    expect(spec.stories.map((s) => [s.id, s.priority, s.title])).toEqual([
      ["US1", "P1", "Shorten a URL"],
      ["US2", "P2", "Track clicks"],
    ]);
    expect(spec.stories[0]!.description).toMatch(/pastes a long URL/);
    expect(spec.stories[0]!.independentTest).toMatch(/following the returned short link/);
  });

  it("extracts acceptance scenarios as Given/When/Then clauses", () => {
    const as2 = spec.clauses.find((c) => c.id === "US1-AS2")!;
    expect(as2.kind).toBe("acceptance");
    expect(as2.story).toBe("US1");
    expect(as2.priority).toBe("P1");
    expect(as2.gwt).toEqual({
      given: "a short code exists",
      when: "someone visits /{code}",
      then: "they are redirected with HTTP 301 to the original URL",
    });
  });

  it("extracts requirements, success criteria and edge cases with IDs", () => {
    const ids = spec.clauses.map((c) => c.id);
    expect(ids).toEqual([
      "US1-AS1", "US1-AS2", "US1-AS3", "US2-AS1",
      "EC-1", "EC-2",
      "FR-001", "FR-002", "FR-003",
      "SC-001", "SC-002",
    ]);
    expect(spec.clauses.find((c) => c.id === "FR-001")!.text).toBe(
      "System MUST generate unique 7-character base62 codes",
    );
  });

  it("captures clarifications, entities and assumptions", () => {
    expect(spec.clauses.find((c) => c.id === "FR-003")!.clarifications).toEqual([
      "expiry period not specified - never, 30 days, configurable?",
    ]);
    expect(spec.entities.map((e) => e.name)).toEqual(["Link", "Click"]);
    expect(spec.assumptions).toEqual(["Users do not need accounts for v1"]);
  });

  it("records source lines for traceability", () => {
    const fr1 = spec.clauses.find((c) => c.id === "FR-001")!;
    const line = fx("url-shortener/spec.md").split("\n")[fr1.source.line - 1];
    expect(line).toContain("FR-001");
  });
});

describe("parseTasks and linking", () => {
  const spec = parseSpec(fx("url-shortener/spec.md"));
  const tasks = parseTasks(fx("url-shortener/tasks.md"));

  it("parses flags, files, dependencies and done state", () => {
    const t = Object.fromEntries(tasks.tasks.map((x) => [x.id, x]));
    expect(t["T001"]!.done).toBe(true);
    expect(t["T003"]).toMatchObject({ parallel: true, story: "US1", files: ["src/models/link.ts"] });
    expect(t["T007"]!.dependsOn).toEqual(["T005", "T006"]);
    expect(t["T005"]!.phase).toMatch(/^Phase 3/);
  });

  it("links story tasks to that story's acceptance clauses", () => {
    const linked = linkTasks(spec, tasks);
    expect(linked.find((t) => t.id === "T004")!.clauseIds).toEqual(["US1-AS1", "US1-AS2", "US1-AS3"]);
    expect(linked.find((t) => t.id === "T002")!.clauseIds).toEqual([]);
  });
});

describe("validate", () => {
  it("blocks on clarifications only, for the example spec", () => {
    const spec = parseSpec(fx("url-shortener/spec.md"));
    const issues = validate(spec, parseTasks(fx("url-shortener/tasks.md")));
    expect(issues.filter((i) => i.level === "error").map((i) => i.code)).toEqual(["needs-clarification"]);
  });

  it("flags stories without scenarios, duplicates and bad references", () => {
    const spec = parseSpec(
      ["# Feature Specification: X", "## User Scenarios & Testing",
       "### User Story 1 - Empty (Priority: P1)", "Nothing here.",
       "## Requirements", "- **FR-001**: A", "- **FR-001**: B"].join("\n\n"),
    );
    const tasks = parseTasks("- [ ] T001 [US9] Do it (depends on T099)");
    const codes = validate(spec, tasks).map((i) => i.code).sort();
    expect(codes).toEqual(["duplicate-id", "story-without-acceptance", "unknown-dependency", "unknown-story"]);
  });
});

describe("raw Spec Kit templates", () => {
  it("parse structurally and warn about unfilled placeholders", () => {
    const spec = parseSpec(fx("spec-template.md"));
    expect(spec.stories.map((s) => s.priority)).toEqual(["P1", "P2", "P3"]);
    expect(spec.clauses.filter((c) => c.kind === "requirement")).toHaveLength(7);
    expect(spec.clauses.filter((c) => c.kind === "success")).toHaveLength(4);
    const issues = validate(spec);
    expect(issues.some((i) => i.code === "unfilled-placeholder")).toBe(true);
    expect(issues.filter((i) => i.code === "needs-clarification")).toHaveLength(2);
  });

  it("parses every task line in the tasks template", () => {
    const raw = fx("tasks-template.md");
    const expected = new Set(raw.match(/^- \[ \] (T\d+)/gm)!.map((l) => l.slice(6)));
    const parsed = parseTasks(raw).tasks.map((t) => t.id);
    expect(new Set(parsed)).toEqual(expected);
  });
});

describe("diffSpecs (drift detection)", () => {
  it("detects added, removed and changed clauses, ignoring whitespace", () => {
    const before = parseSpec(fx("url-shortener/spec.md"));
    const edited = fx("url-shortener/spec.md")
      .replace("7-character base62", "8-character base62")
      .replace("- **SC-002**: The system handles 1000 redirects per second\n", "")
      .replace("**SC-001**: Redirects complete", "**SC-001**:   Redirects   complete")
      .replace("## Assumptions", "- **SC-003**: Zero data loss\n\n## Assumptions");
    const d = diffSpecs(before, parseSpec(edited));
    expect(d.changed.map((c) => c.after.id)).toEqual(["FR-001"]);
    expect(d.removed.map((c) => c.id)).toEqual(["SC-002"]);
    expect(d.added.map((c) => c.id)).toEqual(["SC-003"]);
  });
});

describe("quoted examples", () => {
  it("keeps whitespace inside quotes exactly as written", () => {
    const spec = parseSpec(readFileSync(join(__dirname, "../../../examples/002-slugify/spec.md"), "utf8"));
    const as2 = spec.clauses.find((c) => c.id === "US1-AS2")!;
    expect(as2.gwt!.given).toBe('text with repeated spaces or symbols such as "a  --  b!"');
  });

  it("still collapses whitespace outside quotes, including line breaks", () => {
    const spec = parseSpec('## Requirements\n\n- **FR-001**: Keep   "x  y"\n  as  \u201cp  q\u201d and the user\'s  \'m  n\'');
    expect(spec.clauses[0]!.text).toBe('Keep "x  y" as \u201cp  q\u201d and the user\'s \'m  n\'');
  });
});

describe("line helpers", () => {
  it("parseGwt handles missing commas", () => {
    expect(parseGwt("Given a user When they log in Then they see the dashboard")).toEqual({
      given: "a user", when: "they log in", then: "they see the dashboard",
    });
  });
  it("parseTaskLine ignores non-task lines", () => {
    expect(parseTaskLine("Just a note", { file: "x", line: 1 })).toBeUndefined();
  });
});
