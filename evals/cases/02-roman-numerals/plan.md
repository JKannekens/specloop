# Implementation Plan: Roman Numerals

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function toRoman(n: number): string;
export function fromRoman(text: string): number;
```

Tests import them with `import { toRoman, fromRoman } from "../src/index.js";`

Errors are the built-in `RangeError` (toRoman) and `SyntaxError` (fromRoman).

## Approach

1. toRoman: walk a table of values from 1000 (M) down to 1 (I), including the six subtractive pairs, appending symbols greedily.
2. fromRoman: uppercase the input, check it against the standard-form pattern, then sum the symbol values, subtracting a symbol that is smaller than the one after it.
