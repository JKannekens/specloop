import type { List, ListItem, RootContent } from "mdast";
import {
  type Clause,
  type ClauseKind,
  type Entity,
  type GivenWhenThen,
  type ParsedSpec,
  type Story,
} from "./types.js";
import { extractClarifications, hashText, lineOf, normalize, parseMarkdown, text } from "./util.js";

const STORY_RE = /^User Story\s+(\d+)\s*[-–—:]\s*(.+?)(?:\s*\(Priority:\s*(P\d+)\))?$/i;
const ID_CLAUSE_RE = /^((?:FR|NFR|SC)-\d+)\s*:\s*([\s\S]+)$/;
const GWT_RE = /^Given\s+([\s\S]+?),?\s+When\s+([\s\S]+?),?\s+Then\s+([\s\S]+?)\.?$/i;
const META_RE = /^([A-Za-z ]+):\s*([\s\S]+)$/;

type Section =
  | "scenarios"
  | "edge"
  | "requirements"
  | "entities"
  | "success"
  | "assumptions"
  | "other";

function sectionFor(heading: string): Section | undefined {
  const h = heading.toLowerCase();
  if (h.startsWith("user scenarios")) return "scenarios";
  if (h.startsWith("edge cases")) return "edge";
  if (h.startsWith("functional requirements") || h.startsWith("non-functional requirements") || h === "requirements")
    return "requirements";
  if (h.startsWith("key entities")) return "entities";
  if (h.startsWith("success criteria") || h.startsWith("measurable outcomes")) return "success";
  if (h.startsWith("assumptions")) return "assumptions";
  return undefined;
}

export function parseGwt(s: string): GivenWhenThen | undefined {
  const m = GWT_RE.exec(normalize(s));
  if (!m) return undefined;
  return { given: m[1]!.trim(), when: m[2]!.trim(), then: m[3]!.trim() };
}

/**
 * Parse a Spec Kit spec.md into stories, verifiable clauses, entities and assumptions.
 * Deterministic: relies on the template's headings and ID conventions, no LLM.
 */
export function parseSpec(markdown: string, file = "spec.md"): ParsedSpec {
  const root = parseMarkdown(markdown);
  const stories: Story[] = [];
  const clauses: Clause[] = [];
  const entities: Entity[] = [];
  const assumptions: string[] = [];
  const meta: Record<string, string> = {};
  let title = "";

  let section: Section = "other";
  let story: Story | undefined;
  let edgeCount = 0;
  let expectScenarios = false;

  const addClause = (
    kind: ClauseKind,
    id: string,
    body: string,
    line: number,
    extra: Partial<Clause> = {},
  ) => {
    clauses.push({
      id,
      kind,
      text: body,
      clarifications: extractClarifications(body),
      hash: hashText(body),
      source: { file, line },
      ...extra,
    });
  };

  const handleList = (list: List) => {
    list.children.forEach((item: ListItem, i) => {
      const body = text(item);
      const line = lineOf(item);

      if (section === "scenarios" && story && expectScenarios) {
        const gwt = parseGwt(body);
        addClause("acceptance", `${story.id}-AS${i + 1}`, body, line, {
          story: story.id,
          priority: story.priority,
          ...(gwt ? { gwt } : {}),
        });
        return;
      }
      if (section === "edge") {
        edgeCount += 1;
        addClause("edge", `EC-${edgeCount}`, body, line);
        return;
      }
      if (section === "requirements" || section === "success") {
        const m = ID_CLAUSE_RE.exec(body);
        if (m) {
          const kind: ClauseKind = m[1]!.startsWith("SC") ? "success" : "requirement";
          addClause(kind, m[1]!, m[2]!.trim(), line);
        }
        return;
      }
      if (section === "entities") {
        const m = /^([^:]+):\s*([\s\S]*)$/.exec(body);
        if (m) entities.push({ name: m[1]!.trim(), description: m[2]!.trim(), source: { file, line } });
        return;
      }
      if (section === "assumptions") {
        assumptions.push(body);
      }
    });
  };

  const handleParagraph = (node: RootContent) => {
    const t = text(node);
    if (!title) {
      // Metadata lines like "**Status**: Draft" before the first section.
      const m = META_RE.exec(t);
      if (m) meta[m[1]!.trim()] = m[2]!.trim();
      return;
    }
    if (section === "other" && !story) {
      const m = META_RE.exec(t);
      if (m && m[1]!.split(" ").length <= 3) meta[m[1]!.trim()] = m[2]!.trim();
      return;
    }
    if (story && section === "scenarios") {
      if (/^Acceptance Scenarios\s*:?$/i.test(t)) {
        expectScenarios = true;
        return;
      }
      const why = /^Why this priority\s*:\s*([\s\S]+)$/i.exec(t);
      if (why) return void (story.whyPriority = why[1]!.trim());
      const test = /^Independent Test\s*:\s*([\s\S]+)$/i.exec(t);
      if (test) return void (story.independentTest = test[1]!.trim());
      if (!story.description) story.description = t;
    }
  };

  for (const node of root.children) {
    if (node.type === "heading") {
      const h = text(node);
      if (node.depth === 1) {
        title = h.replace(/^Feature Specification:\s*/i, "");
        continue;
      }
      const sec = sectionFor(h);
      const sm = STORY_RE.exec(h);
      if (node.depth === 3 && sm) {
        const n = Number(sm[1]);
        story = {
          id: `US${n}`,
          number: n,
          title: sm[2]!.trim(),
          ...(sm[3] ? { priority: sm[3] } : {}),
          description: "",
          source: { file, line: lineOf(node) },
        };
        stories.push(story);
        section = "scenarios";
        expectScenarios = false;
        continue;
      }
      if (sec) {
        section = sec;
        if (sec !== "scenarios") story = undefined;
        expectScenarios = false;
      } else if (node.depth === 2) {
        section = "other";
        story = undefined;
      }
      continue;
    }
    if (node.type === "thematicBreak") {
      expectScenarios = false;
      continue;
    }
    if (node.type === "list") handleList(node);
    else if (node.type === "paragraph") handleParagraph(node);
  }

  if (!title) title = meta["Feature Specification"] ?? "";
  return { title, meta, stories, clauses, entities, assumptions };
}
