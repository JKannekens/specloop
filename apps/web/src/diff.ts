/** A line diff for comparing one build's file with the next. */

export interface DiffLine {
  kind: "same" | "add" | "del";
  /** Line number in the old file (same, del) and the new one (same, add). */
  a?: number;
  b?: number;
  text: string;
}

/** Above this many cells the middle part is shown as replaced, not diffed line by line. */
const MAX_CELLS = 4_000_000;

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: "same", a: i + 1, b: i + 1, text: a[i]! });
  out.push(...middle(a, b, start, endA, endB));
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push({ kind: "same", a: i + 1, b: j + 1, text: a[i]! });
  return out;
}

/** Longest-common-subsequence diff of a[start..endA) against b[start..endB). */
function middle(a: string[], b: string[], start: number, endA: number, endB: number): DiffLine[] {
  const n = endA - start;
  const m = endB - start;
  const del = (i: number): DiffLine => ({ kind: "del", a: i + 1, text: a[i]! });
  const add = (j: number): DiffLine => ({ kind: "add", b: j + 1, text: b[j]! });
  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    const out: DiffLine[] = [];
    for (let i = start; i < endA; i++) out.push(del(i));
    for (let j = start; j < endB; j++) out.push(add(j));
    return out;
  }

  // lcs[i][j]: LCS length of a[start+i..endA) and b[start+j..endB), stored row by row.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      out.push({ kind: "same", a: start + i + 1, b: start + j + 1, text: a[start + i]! });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
      out.push(del(start + i++));
    } else {
      out.push(add(start + j++));
    }
  }
  while (i < n) out.push(del(start + i++));
  while (j < m) out.push(add(start + j++));
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === "add") added++;
    else if (l.kind === "del") removed++;
  }
  return { added, removed };
}
