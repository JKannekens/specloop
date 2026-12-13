# Implementation Plan: Word Wrap

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function wrap(text: string, width: number): string;
```

Tests import it with `import { wrap } from "../src/index.js";`

## Approach

1. Validate the width, then split the text on "\n" and wrap each line separately.
2. For a line, split on spaces, drop empty words, and build lines greedily.
3. A word longer than the width ends the current line, then is cut into pieces of the width; the last piece starts the next line.
4. Join the wrapped lines with "\n".
