export interface CacheOptions {
  ttlMs?: number;
  now?: () => number;
}

interface Entry<V> {
  value: V;
  setAt: number;
}

export class LruCache<K, V> {
  private readonly entries = new Map<K, Entry<V>>();
  private readonly ttlMs: number | undefined;
  private readonly now: () => number;

  constructor(
    readonly capacity: number,
    options: CacheOptions = {},
  ) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError(`Invalid capacity: ${capacity}`);
    if (options.ttlMs !== undefined && !(options.ttlMs > 0)) throw new RangeError(`Invalid ttlMs: ${options.ttlMs}`);
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
  }

  private expired(e: Entry<V>): boolean {
    return this.ttlMs !== undefined && this.now() >= e.setAt + this.ttlMs;
  }

  private live(key: K): Entry<V> | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (this.expired(e)) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  private prune(): void {
    for (const [k, e] of this.entries) if (this.expired(e)) this.entries.delete(k);
  }

  get(key: K): V | undefined {
    const e = this.live(key);
    if (!e) return undefined;
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.value;
  }

  set(key: K, value: V): void {
    const setAt = this.now();
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else {
      this.prune();
      if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value as K);
    }
    this.entries.set(key, { value, setAt });
  }

  has(key: K): boolean {
    return this.live(key) !== undefined;
  }

  delete(key: K): boolean {
    return this.live(key) !== undefined && this.entries.delete(key);
  }

  get size(): number {
    this.prune();
    return this.entries.size;
  }

  keys(): K[] {
    this.prune();
    return [...this.entries.keys()].reverse();
  }
}
