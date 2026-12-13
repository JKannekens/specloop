# Implementation Plan: LRU Cache

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export interface CacheOptions {
  ttlMs?: number;
  now?: () => number; // milliseconds; defaults to Date.now
}

export class LruCache<K, V> {
  constructor(capacity: number, options?: CacheOptions);
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  has(key: K): boolean;
  delete(key: K): boolean;
  get size(): number;
  keys(): K[]; // most recently used first
}
```

Tests import it with `import { LruCache } from "../src/index.js";`

## Approach

1. Store entries in a Map, whose iteration order is insertion order: the first entry is the least recently used.
2. A use (get or set) deletes the key and inserts it again to move it to the end.
3. Each entry remembers when it was set; check expiry lazily whenever an entry is looked at, and sweep all expired entries before counting or evicting.
