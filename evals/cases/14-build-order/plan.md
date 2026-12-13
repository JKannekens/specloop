# Implementation Plan: Build Order

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class CycleError extends Error {
  readonly cycle: string[];
}
export class MissingDependencyError extends Error {
  readonly task: string;
  readonly dependency: string;
}

/** tasks maps each task name to the names of the tasks it depends on. */
export function buildOrder(tasks: Record<string, string[]>): string[];
export function buildWaves(tasks: Record<string, string[]>): string[][];
```

Tests import them with `import { buildOrder, buildWaves, CycleError, MissingDependencyError } from "../src/index.js";`

## Approach

1. Check for missing dependencies, then find a cycle with a depth-first search and rotate it to start at its smallest name.
2. buildOrder: Kahn's algorithm, always taking the smallest ready name (keep the ready list sorted).
3. buildWaves: a task's wave is 0 without dependencies, else 1 + the largest wave among its dependencies; group and sort.
