# Implementation Plan: Rate Limiter

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export interface LimiterOptions {
  capacity: number;
  refillPerSecond: number;
  now?: () => number; // milliseconds; defaults to Date.now
}

export class RateLimiter {
  constructor(options: LimiterOptions);
  tryTake(cost?: number): boolean;
  available(): number;
  msUntil(cost?: number): number;
}
```

Tests import it with `import { RateLimiter } from "../src/index.js";`

## Approach

A token bucket: store the token count and the time it was last updated. Before every operation, add (elapsed ms / 1000) × refillPerSecond tokens, capped at the capacity, and move the update time forward.
