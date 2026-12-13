# Implementation Plan: Split Money

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function splitEvenly(totalCents: number, people: number): number[];
export function allocate(totalCents: number, weights: number[]): number[];
```

Tests import them with `import { splitEvenly, allocate } from "../src/index.js";`

Results are in the same order as the weights.

## Approach

Largest remainder method, in integers:

1. Validate the inputs; handle a negative total by allocating its absolute value and negating.
2. For each weight, share = floor(total × weight / sum of weights) and remainder = (total × weight) mod sum.
3. Hand out the leftover cents one at a time by remainder, largest first, earlier index first on ties.
4. splitEvenly calls allocate with weights of 1.
