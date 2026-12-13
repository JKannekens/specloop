# Implementation Plan: ISBN Check

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function isValidIsbn(text: string): boolean;
export function toIsbn13(isbn10: string): string;
```

Tests import them with `import { isValidIsbn, toIsbn13 } from "../src/index.js";`

toIsbn13 throws a plain `Error` for invalid input.

## Approach

1. Remove hyphens and spaces and uppercase the rest.
2. Check the ISBN-10 or ISBN-13 shape with a regular expression, then the checksum.
3. toIsbn13: validate as ISBN-10, prefix "978" to its first 9 digits and append the ISBN-13 check digit, (10 - sum mod 10) mod 10.
