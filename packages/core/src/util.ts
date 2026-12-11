import { createHash } from "node:crypto";
import type { Root, RootContent } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkParse from "remark-parse";
import { unified } from "unified";

export function parseMarkdown(markdown: string): Root {
  return unified().use(remarkParse).parse(markdown);
}

/** Plain text of a node, whitespace collapsed. Bold/italics markers are dropped. */
export function text(node: RootContent | Root): string {
  return normalize(toString(node));
}

export function normalize(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Stable short hash of clause text, insensitive to whitespace changes. */
export function hashText(s: string): string {
  return createHash("sha256").update(normalize(s)).digest("hex").slice(0, 12);
}

export function lineOf(node: { position?: { start: { line: number } } }): number {
  return node.position?.start.line ?? 0;
}

const CLARIFY_RE = /\[NEEDS CLARIFICATION:\s*([^\]]+)\]/g;

export function extractClarifications(s: string): string[] {
  return [...s.matchAll(CLARIFY_RE)].map((m) => normalize(m[1] ?? ""));
}

/** Square-bracket placeholders left over from the template, e.g. "[Brief Title]". */
export function findPlaceholders(s: string): string[] {
  const withoutClarify = s.replace(CLARIFY_RE, "");
  return [...withoutClarify.matchAll(/\[([^\]\n]{2,})\]/g)]
    .map((m) => m[1] ?? "")
    .filter((p) => !/^(P|US\d+|x| )$/i.test(p));
}
