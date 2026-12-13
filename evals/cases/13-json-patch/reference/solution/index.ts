export type Operation =
  | { op: "add"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "replace"; path: string; value: unknown }
  | { op: "move"; from: string; path: string }
  | { op: "copy"; from: string; path: string }
  | { op: "test"; path: string; value: unknown };

export class PatchError extends Error {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(`Operation ${index}: ${message}`);
    this.name = "PatchError";
  }
}

class Failure extends Error {}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function decode(path: unknown): string[] {
  if (typeof path !== "string") throw new Failure("path must be a string");
  if (path === "") return [];
  if (!path.startsWith("/")) throw new Failure(`Invalid pointer "${path}"`);
  return path
    .slice(1)
    .split("/")
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function arrayIndex(arr: unknown[], key: string, forAdd: boolean): number {
  if (forAdd && key === "-") return arr.length;
  if (!/^(0|[1-9]\d*)$/.test(key)) throw new Failure(`Invalid array index "${key}"`);
  const i = Number(key);
  if (i > arr.length || (!forAdd && i === arr.length)) throw new Failure(`Index ${key} is out of bounds`);
  return i;
}

function child(container: unknown, key: string): unknown {
  if (Array.isArray(container)) return container[arrayIndex(container, key, false)];
  if (isObject(container) && Object.hasOwn(container, key)) return container[key];
  throw new Failure(`Path does not exist at "${key}"`);
}

function get(doc: unknown, keys: string[]): unknown {
  return keys.reduce<unknown>((node, key) => child(node, key), doc);
}

function add(doc: unknown, keys: string[], value: unknown): unknown {
  if (keys.length === 0) return value;
  const parent = get(doc, keys.slice(0, -1));
  const key = keys.at(-1)!;
  if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, true), 0, value);
  else if (isObject(parent)) parent[key] = value;
  else throw new Failure("Parent is not an object or array");
  return doc;
}

function remove(doc: unknown, keys: string[]): unknown {
  if (keys.length === 0) throw new Failure("Cannot remove the whole document");
  const parent = get(doc, keys.slice(0, -1));
  const key = keys.at(-1)!;
  if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, false), 1);
  else if (isObject(parent) && Object.hasOwn(parent, key)) delete parent[key];
  else throw new Failure(`Path does not exist at "${key}"`);
  return doc;
}

function replace(doc: unknown, keys: string[], value: unknown): unknown {
  get(doc, keys);
  if (keys.length === 0) return value;
  const parent = get(doc, keys.slice(0, -1));
  const key = keys.at(-1)!;
  if (Array.isArray(parent)) parent[arrayIndex(parent, key, false)] = value;
  else (parent as Obj)[key] = value;
  return doc;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return a === b;
}

function needValue(op: Obj): unknown {
  if (!("value" in op)) throw new Failure(`"${String(op.op)}" needs a value`);
  return structuredClone(op.value);
}

function applyOne(doc: unknown, op: Obj): unknown {
  const keys = decode(op.path);
  switch (op.op) {
    case "add":
      return add(doc, keys, needValue(op));
    case "remove":
      return remove(doc, keys);
    case "replace":
      return replace(doc, keys, needValue(op));
    case "move": {
      const from = decode(op.from);
      if (op.path !== op.from && (op.path as string).startsWith(`${op.from as string}/`)) {
        throw new Failure("Cannot move a value into its own child");
      }
      const value = get(doc, from);
      if (op.path === op.from) return doc;
      return add(remove(doc, from), keys, value);
    }
    case "copy":
      return add(doc, keys, structuredClone(get(doc, decode(op.from))));
    case "test":
      if (!deepEqual(get(doc, keys), needValue(op))) throw new Failure("Test failed");
      return doc;
    default:
      throw new Failure(`Unknown op "${String(op.op)}"`);
  }
}

export function applyPatch(document: unknown, patch: Operation[]): unknown {
  let doc = structuredClone(document);
  patch.forEach((op, index) => {
    try {
      doc = applyOne(doc, op as unknown as Obj);
    } catch (e) {
      throw new PatchError(e instanceof Error ? e.message : String(e), index);
    }
  });
  return doc;
}
