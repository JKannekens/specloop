# Implementation Plan: Durations

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function parseDuration(text: string): number; // seconds
export function formatDuration(seconds: number): string;
```

Tests import them with `import { parseDuration, formatDuration } from "../src/index.js";`

Errors are the built-in `SyntaxError` (parseDuration) and `RangeError` (formatDuration).

## Approach

1. parseDuration: trim, then match one regular expression with an optional group per unit in the order d, h, m, s, allowing spaces between groups. Reject an empty match.
2. formatDuration: divide by 86400, 3600, 60 and 1 in turn and join the non-zero parts.
