import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { localStorageLru } from './lruCache';

/**
 * localStorage stub that emulates a quota: `setItem` throws a
 * QuotaExceededError-style exception once `cap` distinct keys are stored.
 */
class QuotaStorage {
  cap: number;
  private map = new Map<string, string>();

  constructor(cap: number) {
    this.cap = cap;
  }

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.map.size >= this.cap && !this.map.has(key)) {
      const err = new Error(`The quota has been exceeded (${key})`);
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, String(value));
  }
}

describe('localStorageLru survives quota-exceeded errors', () => {
  let storage: QuotaStorage;

  beforeEach(() => {
    // cap 3 ≈ two value entries + the LRU index key itself.
    storage = new QuotaStorage(3);
    globalThis.localStorage = storage as unknown as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it('evicts the oldest entry and retries when the quota is hit', () => {
    const lru = localStorageLru('sadda_test_', { max: 10 });
    lru.set('a', '1');
    lru.set('b', '2');

    // Storage is full now; the write of 'c' must evict the oldest ('a')
    // and succeed instead of silently dropping the value forever.
    lru.set('c', '3');

    expect(lru.get('c')).toBe('3');
    expect(lru.get('b')).toBe('2');
    expect(lru.get('a')).toBeNull();
  });

  it('never adds a key to the LRU index when the write still fails', () => {
    const lru = localStorageLru('sadda_test_', { max: 10 });
    lru.set('a', '1');
    lru.set('b', '2');

    // Simulate a full store that stays full: even the eviction doesn't help.
    storage.cap = 0;
    lru.set('c', '3');

    // No value was stored...
    expect(lru.get('c')).toBeNull();
    // ...and 'c' must not linger in the LRU index as a phantom entry.
    expect(lru.size()).toBe(2);
  });
});
