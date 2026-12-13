# Implementation Plan: Cron Schedules

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export function nextRun(expression: string, after: Date): Date;
```

Tests import it with `import { nextRun } from "../src/index.js";`

## Approach

1. Parse each field into a sorted list of allowed values, throwing SyntaxError on any malformed item.
2. Throw RangeError up front if a restricted day of the month can never occur in any allowed month (only when the day-of-week field is "*").
3. Start one minute after the given time, rounded down to the minute. Walk forward day by day (UTC) through matching days; in each, return the first allowed hour and minute at or after the start time.
