# Implementation Plan: JSON Patch

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export type Operation =
  | { op: "add"; path: string; value: unknown }
  | { op: "remove"; path: string }
  | { op: "replace"; path: string; value: unknown }
  | { op: "move"; from: string; path: string }
  | { op: "copy"; from: string; path: string }
  | { op: "test"; path: string; value: unknown };

export class PatchError extends Error {
  readonly index: number;
}

export function applyPatch(document: unknown, patch: Operation[]): unknown;
```

Tests import them with `import { applyPatch, PatchError } from "../src/index.js";`

## Approach

1. Deep-copy the document with structuredClone, then apply each operation to the copy in order.
2. Wrap each operation so any failure becomes a PatchError carrying that operation's index. Because only the copy is changed, a failure leaves the input untouched.
3. Helpers: decode a pointer into keys, look up the parent of a path, and resolve array indexes.
4. move = check from is not a prefix of path, read, remove, add. copy = read, deep-copy, add.
