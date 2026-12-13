import { expect, it } from "vitest";
import { applyPatch, PatchError } from "../src/index.js";

type Op = Parameters<typeof applyPatch>[1][number];
const patch = (doc: unknown, ...ops: unknown[]) => applyPatch(doc, ops as Op[]);

function patchError(fn: () => unknown): PatchError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PatchError);
    expect(e).toBeInstanceOf(Error);
    return e as PatchError;
  }
  throw new Error("expected a PatchError");
}

it("US1-AS1 adds an object key", () => {
  expect(patch({ a: 1 }, { op: "add", path: "/b", value: 2 })).toEqual({ a: 1, b: 2 });
  expect(patch({ a: { b: {} } }, { op: "add", path: "/a/b/c", value: [1] })).toEqual({ a: { b: { c: [1] } } });
});

it("US1-AS2 inserts into an array", () => {
  expect(patch({ list: [1, 2, 3] }, { op: "add", path: "/list/1", value: 9 })).toEqual({ list: [1, 9, 2, 3] });
  expect(patch({ list: [1, 2, 3] }, { op: "add", path: "/list/0", value: 0 })).toEqual({ list: [0, 1, 2, 3] });
  expect(patch({ list: [1, 2, 3] }, { op: "add", path: "/list/3", value: 4 })).toEqual({ list: [1, 2, 3, 4] });
});

it("US1-AS3 appends with -", () => {
  expect(patch({ list: [1, 2, 3] }, { op: "add", path: "/list/-", value: 4 })).toEqual({ list: [1, 2, 3, 4] });
  expect(patch([], { op: "add", path: "/-", value: "x" })).toEqual(["x"]);
});

it("US1-AS4 removes keys and array items", () => {
  expect(patch({ a: 1, b: 2 }, { op: "remove", path: "/a" })).toEqual({ b: 2 });
  expect(patch({ list: [1, 2, 3] }, { op: "remove", path: "/list/0" })).toEqual({ list: [2, 3] });
});

it("US1-AS5 replaces a value", () => {
  expect(patch({ a: 1 }, { op: "replace", path: "/a", value: 5 })).toEqual({ a: 5 });
  expect(patch({ list: [1, 2] }, { op: "replace", path: "/list/1", value: 7 })).toEqual({ list: [1, 7] });
});

it("US1-AS6 throws a PatchError when replacing or removing a missing path", () => {
  patchError(() => patch({ a: 1 }, { op: "replace", path: "/missing", value: 1 }));
  patchError(() => patch({ a: 1 }, { op: "remove", path: "/missing" }));
  patchError(() => patch({ list: [1] }, { op: "remove", path: "/list/1" }));
});

it("US2-AS1 moves a value", () => {
  expect(patch({ a: 1 }, { op: "move", from: "/a", path: "/b" })).toEqual({ b: 1 });
  expect(patch({ list: [1, 2, 3] }, { op: "move", from: "/list/0", path: "/list/-" })).toEqual({ list: [2, 3, 1] });
});

it("US2-AS2 copies a value as a separate object", () => {
  const result = patch({ a: { x: 1 } }, { op: "copy", from: "/a", path: "/c" }) as { a: { x: number }; c: { x: number } };
  expect(result).toEqual({ a: { x: 1 }, c: { x: 1 } });
  result.c.x = 2;
  expect(result.a.x).toBe(1);
});

it("US2-AS3 tests values by deep equality", () => {
  const doc = { a: { x: [1, { y: 2 }], z: "s" } };
  expect(patch(doc, { op: "test", path: "/a", value: { z: "s", x: [1, { y: 2 }] } }, { op: "add", path: "/ok", value: true })).toEqual({
    ...doc,
    ok: true,
  });
  patchError(() => patch(doc, { op: "test", path: "/a/x", value: [{ y: 2 }, 1] }));
  patchError(() => patch(doc, { op: "test", path: "/a/z", value: "S" }));
  patchError(() => patch(doc, { op: "test", path: "/a", value: { x: [1, { y: 2 }] } }));
});

it("US2-AS4 refuses to move a value into its own child", () => {
  patchError(() => patch({ a: { b: 1 } }, { op: "move", from: "/a", path: "/a/b" }));
  expect(patch({ a: 1, ab: 2 }, { op: "move", from: "/a", path: "/ab" })).toEqual({ ab: 1 });
});

it("US3-AS1 applies all or nothing and reports the failing index", () => {
  const doc = { a: 1, b: [1, 2] };
  const e = patchError(() =>
    patch(
      doc,
      { op: "replace", path: "/a", value: 2 },
      { op: "add", path: "/b/-", value: 3 },
      { op: "remove", path: "/nope" },
      { op: "add", path: "/c", value: 4 },
    ),
  );
  expect(e.index).toBe(2);
  expect(doc).toEqual({ a: 1, b: [1, 2] });
});

it("US3-AS2 never modifies the document passed in", () => {
  const doc = { a: { b: [1, 2] }, c: 1 };
  const result = patch(doc, { op: "add", path: "/a/b/-", value: 3 }, { op: "remove", path: "/c" }) as typeof doc;
  expect(doc).toEqual({ a: { b: [1, 2] }, c: 1 });
  expect(result).toEqual({ a: { b: [1, 2, 3] } });
});

it("US3-AS3 decodes ~1 and ~0 in that order", () => {
  expect(patch({ "a/b": 1 }, { op: "replace", path: "/a~1b", value: 2 })).toEqual({ "a/b": 2 });
  expect(patch({ "m~n": 1 }, { op: "remove", path: "/m~0n" })).toEqual({});
  expect(patch({ "~1": 1, "/": 2 }, { op: "remove", path: "/~01" })).toEqual({ "/": 2 });
});

it("EC-1 returns an equal copy for an empty patch", () => {
  const doc = { a: [1, { b: 2 }] };
  const result = patch(doc);
  expect(result).toEqual(doc);
  expect(result).not.toBe(doc);
});

it("EC-2 allows a move to the same path", () => {
  expect(patch({ a: 1 }, { op: "move", from: "/a", path: "/a" })).toEqual({ a: 1 });
});

it("EC-3 treats numeric-looking object keys as keys", () => {
  expect(patch({ "1": "x" }, { op: "replace", path: "/1", value: "y" })).toEqual({ "1": "y" });
});

it("FR-002 rejects leading zeros and out-of-range indexes", () => {
  patchError(() => patch({ list: [1, 2] }, { op: "replace", path: "/list/01", value: 0 }));
  patchError(() => patch({ list: [1, 2] }, { op: "add", path: "/list/3", value: 0 }));
  patchError(() => patch({ list: [1, 2] }, { op: "replace", path: "/list/-", value: 0 }));
  patchError(() => patch({ list: [1, 2] }, { op: "remove", path: "/list/-1" }));
});

it("FR-003 replaces an existing key on add and needs the parent", () => {
  expect(patch({ a: 1 }, { op: "add", path: "/a", value: 2 })).toEqual({ a: 2 });
  patchError(() => patch({}, { op: "add", path: "/x/y", value: 1 }));
});

it("FR-004 needs the from of copy and move to exist", () => {
  patchError(() => patch({}, { op: "copy", from: "/x", path: "/y" }));
  patchError(() => patch({}, { op: "move", from: "/x", path: "/y" }));
  patchError(() => patch({}, { op: "test", path: "/x", value: 1 }));
});

it("FR-005 replaces the whole document at the empty path and refuses to remove it", () => {
  expect(patch({ a: 1 }, { op: "replace", path: "", value: [1] })).toEqual([1]);
  expect(patch({ a: 1 }, { op: "add", path: "", value: { b: 2 } })).toEqual({ b: 2 });
  patchError(() => patch({ a: 1 }, { op: "remove", path: "" }));
});

it("FR-007 rejects unknown ops and missing fields", () => {
  expect(patchError(() => patch({}, { op: "add", path: "/a", value: 1 }, { op: "frobnicate", path: "/a" })).index).toBe(1);
  patchError(() => patch({}, { op: "add", path: "/a" }));
  patchError(() => patch({}, { op: "add", value: 1 }));
  patchError(() => patch({ a: 1 }, { op: "move", path: "/b" }));
});

it("FR-008 shares no objects with the input", () => {
  const inner = { x: [1] };
  const doc = { inner, other: 1 };
  const result = patch(doc, { op: "replace", path: "/other", value: 2 }) as typeof doc;
  result.inner.x.push(2);
  expect(inner.x).toEqual([1]);
});
