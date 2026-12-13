import { expect, it } from "vitest";
import { buildOrder, buildWaves, CycleError, MissingDependencyError } from "../src/index.js";

function thrown<E>(fn: () => unknown, type: new (...args: never[]) => E): E {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(type);
    expect(e).toBeInstanceOf(Error);
    return e as E;
  }
  throw new Error(`expected ${type.name}`);
}

it("US1-AS1 builds dependencies first", () => {
  expect(buildOrder({ app: ["lib"], lib: ["util"], util: [] })).toEqual(["util", "lib", "app"]);
});

it("US1-AS2 sorts independent tasks", () => {
  expect(buildOrder({ b: [], a: [], c: [] })).toEqual(["a", "b", "c"]);
});

it("US1-AS3 always takes the ready task that sorts first", () => {
  expect(buildOrder({ app: ["a", "b"], a: [], b: [], c: [] })).toEqual(["a", "b", "app", "c"]);
  expect(buildOrder({ z: [], y: ["z"], a: ["y"], m: [] })).toEqual(["m", "z", "y", "a"]);
});

it("US2-AS1 groups tasks into waves by depth", () => {
  expect(buildWaves({ app: ["lib", "ui", "util"], lib: ["util"], ui: ["util"], util: [] })).toEqual([["util"], ["lib", "ui"], ["app"]]);
});

it("US2-AS2 puts independent tasks in one sorted wave", () => {
  expect(buildWaves({ c: [], a: [], b: [] })).toEqual([["a", "b", "c"]]);
});

it("US3-AS1 reports a cycle starting at its first name", () => {
  const tasks = { app: ["ui"], ui: ["lib"], lib: ["net"], net: ["ui"] };
  expect(thrown(() => buildOrder(tasks), CycleError).cycle).toEqual(["lib", "net", "ui", "lib"]);
  expect(thrown(() => buildWaves(tasks), CycleError).cycle).toEqual(["lib", "net", "ui", "lib"]);
  expect(thrown(() => buildOrder({ b: ["c"], c: ["a"], a: ["b"] }), CycleError).cycle).toEqual(["a", "b", "c", "a"]);
});

it("US3-AS2 reports a task that depends on itself", () => {
  expect(thrown(() => buildOrder({ a: ["a"] }), CycleError).cycle).toEqual(["a", "a"]);
  expect(thrown(() => buildWaves({ b: [], a: ["a"] }), CycleError).cycle).toEqual(["a", "a"]);
});

it("US3-AS3 reports a missing dependency", () => {
  for (const fn of [buildOrder, buildWaves]) {
    const e = thrown(() => fn({ a: ["missing"] }), MissingDependencyError);
    expect(e.task).toBe("a");
    expect(e.dependency).toBe("missing");
  }
});

it("EC-1 returns nothing for no tasks", () => {
  expect(buildOrder({})).toEqual([]);
  expect(buildWaves({})).toEqual([]);
});

it("EC-2 counts a repeated dependency once", () => {
  expect(buildOrder({ app: ["lib", "lib"], lib: [] })).toEqual(["lib", "app"]);
  expect(buildWaves({ app: ["lib", "lib"], lib: [] })).toEqual([["lib"], ["app"]]);
});

it("EC-3 reports only the cycle when other tasks depend on it", () => {
  expect(thrown(() => buildOrder({ c: ["a"], a: ["b"], b: ["a"] }), CycleError).cycle).toEqual(["a", "b", "a"]);
});

it("FR-001 puts every task after its dependencies", () => {
  const tasks: Record<string, string[]> = {
    web: ["api", "ui"],
    api: ["db", "auth", "log"],
    ui: ["log"],
    auth: ["db", "log"],
    db: ["log"],
    log: [],
    cli: ["api"],
  };
  const order = buildOrder(tasks);
  expect([...order].sort()).toEqual(Object.keys(tasks).sort());
  for (const [t, deps] of Object.entries(tasks)) for (const d of deps) expect(order.indexOf(d)).toBeLessThan(order.indexOf(t));
});

it("FR-002 compares names by code units", () => {
  expect(buildOrder({ a: [], B: [], b: [], A: [] })).toEqual(["A", "B", "a", "b"]);
  expect(buildWaves({ a: [], B: [] })).toEqual([["B", "a"]]);
});

it("FR-003 places a task in the wave after its latest dependency", () => {
  expect(buildWaves({ d: ["c", "a"], c: ["b"], b: ["a"], a: [], e: ["a"] })).toEqual([["a"], ["b", "e"], ["c"], ["d"]]);
});

it("FR-005 checks missing dependencies first and reports the first one", () => {
  const e = thrown(() => buildOrder({ z: ["q"], b: ["y", "x"], a: ["a"] }), MissingDependencyError);
  expect(e.task).toBe("b");
  expect(e.dependency).toBe("x");
});

it("FR-006 does not modify the input", () => {
  const tasks = { b: ["a", "a"], a: [] as string[] };
  buildOrder(tasks);
  buildWaves(tasks);
  expect(tasks).toEqual({ b: ["a", "a"], a: [] });
  expect(Object.keys(tasks)).toEqual(["b", "a"]);
});
