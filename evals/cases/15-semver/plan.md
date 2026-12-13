# Implementation Plan: Version Ranges

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function compare(a: string, b: string): -1 | 0 | 1;
export function satisfies(version: string, range: string): boolean;
export function maxSatisfying(versions: string[], range: string): string | null;
```

Tests import them with `import { compare, satisfies, maxSatisfying } from "../src/index.js";`

## Approach

1. Parse versions with one regular expression into major, minor, patch and a list of prerelease identifiers (numbers or strings).
2. Parse a range into parts, each a list of simple comparators (<, <=, >, >=, =); expand ^ and ~ into a lower and an upper comparator.
3. A version satisfies a part when every comparator holds and, if the version has a prerelease, some comparator in the part has a prerelease on the same major.minor.patch.
