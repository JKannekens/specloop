import { describe, expect, it } from "vitest";
import { diffLines, diffStats, splitLines } from "../src/diff.js";
import { clock, modelName } from "../src/format.js";
import { match } from "../src/router.js";

const show = (old: string, next: string) =>
  diffLines(old, next).map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.a ?? "."}:${l.b ?? "."} ${l.text}`);

describe("diffLines", () => {
  it("shows a change between builds as removed and added lines, with both line numbers", () => {
    const v1 = "export function slugify(input: string): string {\n  return input.toLowerCase();\n}\n";
    const v2 = "export function slugify(input: string): string {\n  return input\n    .toLowerCase()\n    .trim();\n}\n";
    expect(show(v1, v2)).toEqual([
      " 1:1 export function slugify(input: string): string {",
      "-2:.   return input.toLowerCase();",
      "+.:2   return input",
      "+.:3     .toLowerCase()",
      "+.:4     .trim();",
      " 3:5 }",
    ]);
    expect(diffStats(diffLines(v1, v2))).toEqual({ added: 3, removed: 1 });
  });

  it("finds unchanged lines in the middle of a change", () => {
    expect(show("a\nb\nc\nd", "a\nx\nc\ny")).toEqual([" 1:1 a", "-2:. b", "+.:2 x", " 3:3 c", "-4:. d", "+.:4 y"]);
  });

  it("handles empty, identical and new files", () => {
    expect(diffLines("same\n", "same\n")).toEqual([{ kind: "same", a: 1, b: 1, text: "same" }]);
    expect(show("", "new\nfile")).toEqual(["+.:1 new", "+.:2 file"]);
    expect(show("gone", "")).toEqual(["-1:. gone"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\n\nb\n")).toEqual(["a", "", "b"]);
  });

  it("shows a huge rewrite as replaced instead of diffing it line by line", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const lines = diffLines(a, b);
    expect(diffStats(lines)).toEqual({ added: 3000, removed: 3000 });
    expect(lines[0]).toMatchObject({ kind: "del", a: 1 });
    expect(lines[3000]).toMatchObject({ kind: "add", b: 1 });
  });
});

describe("format", () => {
  it("formats durations and model names", () => {
    expect(clock(14_200, true)).toBe("00:14.2");
    expect(clock(21_000)).toBe("00:21");
    expect(clock(3_723_000)).toBe("1:02:03");
    expect(modelName("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(modelName("claude-sonnet-5")).toBe("Claude Sonnet 5");
    expect(modelName("scripted")).toBe("Scripted");
    expect(modelName("my-model")).toBe("my-model");
  });
});

describe("match", () => {
  it("matches routes and decodes their params", () => {
    expect(match("/runs/:id/code", "/runs/abc/code")).toEqual({ id: "abc" });
    expect(match("/p/:project/features/:id", "/p/my%20proj/features/002-slugify")).toEqual({ project: "my proj", id: "002-slugify" });
    expect(match("/runs/:id", "/runs/abc/code")).toBeNull();
    expect(match("/runs/:id", "/runs/%E0%A4%A")).toBeNull();
    expect(match("/projects", "/projects/")).toEqual({});
  });
});
