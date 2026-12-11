# Implementation Plan: Slugify

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function slugify(input: string): string;
```

Tests import it with `import { slugify } from "../src/index.js";`

## Approach

1. Normalize to NFKD and strip combining marks (accents).
2. Lowercase.
3. Replace every run of characters outside `a-z0-9` with a single dash.
4. Trim leading and trailing dashes.
