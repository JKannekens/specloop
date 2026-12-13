# Implementation Plan: CSV Import

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class CsvError extends Error {
  readonly line: number;
}
export function parseCsv(text: string, delimiter?: string): string[][]; // delimiter defaults to ","
```

Tests import them with `import { parseCsv, CsvError } from "../src/index.js";`

## Approach

A single pass over the text, one field at a time:

1. If the field starts with a quote, read until the closing quote, turning "" into ", then require a delimiter, line break or end.
2. Otherwise read until the delimiter or a line break.
3. After a line break, end the row; if the text ends right after it, stop without adding an empty row.
4. Track the current line number for errors.
