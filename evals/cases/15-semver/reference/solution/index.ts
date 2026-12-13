interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre: (string | number)[];
}

const NUM = "(0|[1-9]\\d*)";
const PRE_ID = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const BUILD_ID = "[0-9A-Za-z-]+";
const VERSION = new RegExp(
  `^${NUM}\\.${NUM}\\.${NUM}(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?(?:\\+${BUILD_ID}(?:\\.${BUILD_ID})*)?$`,
);

function parse(v: string): SemVer {
  const m = typeof v === "string" ? VERSION.exec(v) : null;
  if (!m) throw new TypeError(`Invalid version: ${JSON.stringify(v)}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split(".").map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : [],
  };
}

function cmp(a: SemVer, b: SemVer): -1 | 0 | 1 {
  for (const k of ["major", "minor", "patch"] as const) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; ; i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
}

export function compare(a: string, b: string): -1 | 0 | 1 {
  return cmp(parse(a), parse(b));
}

type Op = "<" | "<=" | ">" | ">=" | "=";
interface Comparator {
  op: Op;
  v: SemVer;
}

const release = (major: number, minor: number, patch: number): SemVer => ({ major, minor, patch, pre: [] });

function comparators(text: string): Comparator[] {
  const m = /^(<=|>=|<|>|=|\^|~)?(.*)$/.exec(text)!;
  const op = m[1] ?? "=";
  const v = parse(m[2]!);
  if (op === "^") {
    const upper =
      v.major > 0 ? release(v.major + 1, 0, 0) : v.minor > 0 ? release(0, v.minor + 1, 0) : release(0, 0, v.patch + 1);
    return [{ op: ">=", v }, { op: "<", v: upper }];
  }
  if (op === "~") return [{ op: ">=", v }, { op: "<", v: release(v.major, v.minor + 1, 0) }];
  return [{ op: op as Op, v }];
}

function parseRange(range: string): Comparator[][] {
  if (typeof range !== "string") throw new TypeError("Range must be a string");
  return range.split("||").map((part) => {
    const items = part.trim().split(/\s+/).filter(Boolean);
    if (items.length === 0) throw new TypeError(`Invalid range: ${JSON.stringify(range)}`);
    return items.flatMap(comparators);
  });
}

function holds(c: Comparator, v: SemVer): boolean {
  const r = cmp(v, c.v);
  switch (c.op) {
    case "<":
      return r < 0;
    case "<=":
      return r <= 0;
    case ">":
      return r > 0;
    case ">=":
      return r >= 0;
    case "=":
      return r === 0;
  }
}

function matchesPart(part: Comparator[], v: SemVer): boolean {
  if (!part.every((c) => holds(c, v))) return false;
  if (v.pre.length === 0) return true;
  return part.some((c) => c.v.pre.length > 0 && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch);
}

export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  return parseRange(range).some((part) => matchesPart(part, v));
}

export function maxSatisfying(versions: string[], range: string): string | null {
  const parts = parseRange(range);
  let best: { text: string; v: SemVer } | null = null;
  for (const text of versions) {
    const v = parse(text);
    if (parts.some((part) => matchesPart(part, v)) && (best === null || cmp(v, best.v) > 0)) best = { text, v };
  }
  return best?.text ?? null;
}
