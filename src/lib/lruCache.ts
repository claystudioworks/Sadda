/**
 * lruCache.ts — reusable least-recently-used cache with optional TTL.
 *
 * Single implementation used everywhere the app used to hand-roll map
 * eviction (search payload cache, audio URL cache) or grow unboundedly
 * (sadda_*_img cover caches). `LruCache` is in-memory; `localStorageLru`
 * wraps a persistent namespace (localStorage) with the same LRU/TTL rules.
 */

export interface LruCacheOptions<V> {
  /** Hard bound on the number of live entries. 0 = unbounded (default 100). */
  max?: number;
  /** Entries older than this (ms) are treated as missing and pruned (default: no TTL). */
  ttlMs?: number;
  /** Called (with key + value) when an entry is dropped by eviction or TTL. */
  onEvict?: (key: string, value: V) => void;
}

interface Entry<V> {
  value: V;
  expiresAt: number | null;
}

export class LruCache<V> {
  private map = new Map<string, Entry<V>>();
  private readonly max: number;
  private readonly ttlMs: number;
  private readonly onEvict?: (key: string, value: V) => void;

  constructor(options: LruCacheOptions<V> = {}) {
    this.max = options.max && options.max > 0 ? options.max : 100;
    this.ttlMs = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : 0;
    this.onEvict = options.onEvict;
  }

  /** Read + touch. Expired/unknown entries return undefined and are pruned. */
  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.isExpired(entry)) {
      this.delete(key);
      return undefined;
    }
    // LRU promotion: re-insert so eviction always drops the oldest touch.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /** Write + touch. Evicts the least-recently-used entry past `max`. */
  set(key: string, value: V): void {
    const existing = this.map.get(key);
    if (existing) {
      // Refresh in place (same value), keeping position.
      existing.value = value;
      existing.expiresAt = this.ttlMs > 0 ? Date.now() + this.ttlMs : null;
      this.map.delete(key);
      this.map.set(key, existing);
      return;
    }
    if (this.max > 0 && this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : null });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.map.delete(key);
    try {
      if (!this.isExpired(entry) && entry.value !== undefined) {
        this.onEvict?.(key, entry.value);
      }
    } catch { /* never let eviction hooks break cache ops */ }
    return true;
  }

  clear(): void {
    for (const key of Array.from(this.map.keys())) this.delete(key);
  }

  get size(): number {
    return this.map.size;
  }

  /** Iterate live keys (oldest first). */
  keys(): string[] {
    for (const key of Array.from(this.map.keys())) {
      if (this.isExpired(this.map.get(key)!)) this.delete(key);
    }
    return Array.from(this.map.keys());
  }

  private isExpired(entry: Entry<V>): boolean {
    return entry.expiresAt !== null && entry.expiresAt <= Date.now();
  }
}

// ── Persistent (localStorage) LRU ───────────────────────────────────────────

export interface LocalStorageLruOptions {
  max?: number;
  ttlMs?: number;
  /** Value serializer (default: stores strings as-is). */
  serialize?: (value: string) => string;
  /** Value deserializer (default: returns the raw string). */
  deserialize?: (raw: string) => string | null;
}

/**
 * Bounded LRU over localStorage, keyed under one namespace.
 * The namespace prefix doubles as the storage key family:
 * `localStorageLru('sadda_artist_img_', { max: 300 })` manages
 * `sadda_artist_img_<name>` keys. Older unbounded entries created before the
 * LRU index existed are adopted on first touch and are the first eviction
 * candidates, so existing caches keep hitting.
 */
export function localStorageLru(
  namespace: string,
  options: LocalStorageLruOptions = {}
): { get: (key: string) => string | null; set: (key: string, value: string) => void; size: () => number } {
  const max = options.max && options.max > 0 ? options.max : 300;
  const ttlMs = options.ttlMs && options.ttlMs > 0 ? options.ttlMs : 0;
  const serialize = options.serialize ?? ((v: string) => v);
  const deserialize = options.deserialize ?? ((raw: string) => raw);
  const indexKey = `${namespace}__lru_index`;

  const readIndex = (): string[] => {
    try {
      const raw = localStorage.getItem(indexKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
    } catch {
      return [];
    }
  };

  const writeIndex = (keys: string[]): void => {
    try {
      localStorage.setItem(indexKey, JSON.stringify(keys));
    } catch { /* quota — the cache still works, just without eviction order */ }
  };

  const touch = (key: string): void => {
    const keys = readIndex();
    const idx = keys.indexOf(key);
    if (idx !== -1) keys.splice(idx, 1);
    keys.push(key); // most-recently-used at the tail
    const overflow = keys.length - max;
    if (overflow > 0) {
      const dropped = keys.splice(0, overflow); // least-recently-used at the head
      for (const k of dropped) {
        try { localStorage.removeItem(`${namespace}${k}`); } catch { /* noop */ }
      }
    }
    writeIndex(keys);
  };

  return {
    get(key: string): string | null {
      let raw: string | null = null;
      try { raw = localStorage.getItem(`${namespace}${key}`); } catch { return null; }
      if (raw === null) return null;
      // TTL: legacy entries carry no timestamp — treat as fresh on first read.
      if (ttlMs > 0) {
        try {
          const storedTs = localStorage.getItem(`${namespace}${key}__ts`);
          if (storedTs !== null) {
            const ts = Number(storedTs);
            if (Number.isFinite(ts) && Date.now() - ts > ttlMs) {
              try {
                localStorage.removeItem(`${namespace}${key}`);
                localStorage.removeItem(`${namespace}${key}__ts`);
              } catch { /* noop */ }
              return null;
            }
          }
        } catch { /* noop */ }
      }
      touch(key);
      return deserialize(raw);
    },

    set(key: string, value: string): void {
      try {
        localStorage.setItem(`${namespace}${key}`, serialize(value));
      } catch {
        // Quota exceeded — evict the oldest entry and retry once. If it
        // still fails, give up WITHOUT touching the index: a phantom key
        // (index lists it, value missing) used to corrupt eviction order
        // and left the store permanently full with every set failing.
        const keys = readIndex();
        const victim = keys[0];
        if (victim !== undefined) {
          try { localStorage.removeItem(`${namespace}${victim}`); } catch { /* noop */ }
          try { localStorage.removeItem(`${namespace}${victim}__ts`); } catch { /* noop */ }
        }
        try {
          localStorage.setItem(`${namespace}${key}`, serialize(value));
        } catch {
          return;
        }
      }
      if (ttlMs > 0) {
        try {
          localStorage.setItem(`${namespace}${key}__ts`, String(Date.now()));
        } catch { /* ttl timestamp is best-effort */ }
      }
      touch(key);
    },

    size(): number {
      return readIndex().length;
    },
  };
}