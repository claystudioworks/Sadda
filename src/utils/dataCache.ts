import { createLogger } from './logger';
import { TimeoutError } from './asyncTimeout';

export { TimeoutError };

const log = createLogger('DataCache');

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttlMs: number;
}

export interface CacheOptions {
  ttlMs?: number;
  persist?: boolean;
  forceRefresh?: boolean;
  /**
   * Perf F6: abort the caller without killing shared work. The underlying
   * fetch is cancelled only when EVERY attached caller has aborted (or the
   * sole caller aborts); invoke()-backed fetchers ignore the signal and run
   * to completion, but the aborted caller still stops waiting. Tauri IPC has
   * no cancellation API, so this is best-effort by design.
   */
  signal?: AbortSignal;
  /**
   * Stop waiting after this many ms and evict the in-flight entry so a
   * revisit/refresh starts a FRESH request instead of re-attaching to the
   * stuck one. The orphaned fetch keeps running (Tauri can't cancel it)
   * but its result is discarded. Throws TimeoutError.
   */
  timeoutMs?: number;
}

function abortError(): Error {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const e = new Error('Aborted');
    e.name = 'AbortError';
    return e;
  }
}

interface InflightEntry {
  promise: Promise<any>;
  controller: AbortController;
  /** Every attached caller (signal or not). */
  total: number;
  /** Attached callers that have aborted. */
  aborted: number;
}

export const CACHE_TTL = {
  SEARCH: 10 * 60 * 1000, // 10 minutes
  CHARTS: 30 * 60 * 1000, // 30 minutes
  STATIONS: 30 * 60 * 1000, // 30 minutes
  NEW_RELEASES: 60 * 60 * 1000, // 1 hour
  CATALOG_METADATA: 24 * 60 * 60 * 1000, // 24 hours (Artist, Album, Track details)
};

const STORAGE_PREFIX = 'sadda_cache_v1_';
const MAX_MEMORY_ENTRIES = 120;

export class DataCacheEngine {
  private memoryCache = new Map<string, CacheEntry<any>>();
  private inflightRequests = new Map<string, InflightEntry>();

  /**
   * Synchronously retrieve cached data if available (memory first, then storage).
   */
  get<T>(key: string): T | null {
    const entry = this.getEntry<T>(key);
    return entry ? entry.data : null;
  }

  /**
   * Retrieve cache entry with staleness information.
   */
  getEntry<T>(key: string): { data: T; isStale: boolean; timestamp: number } | null {
    // 1. Check in-memory LRU map
    if (this.memoryCache.has(key)) {
      const entry = this.memoryCache.get(key)!;
      const isStale = Date.now() - entry.timestamp > entry.ttlMs;
      // Promote key in map for LRU
      this.memoryCache.delete(key);
      this.memoryCache.set(key, entry);
      return { data: entry.data as T, isStale, timestamp: entry.timestamp };
    }

    // 2. Check localStorage
    try {
      const raw = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
      if (raw) {
        const parsed: CacheEntry<T> = JSON.parse(raw);
        if (parsed && parsed.data !== undefined) {
          const isStale = Date.now() - parsed.timestamp > parsed.ttlMs;
          // Hydrate memory cache
          this.setMemory(key, parsed);
          return { data: parsed.data, isStale, timestamp: parsed.timestamp };
        }
      }
    } catch (e) {
      log.warn(`Failed reading cache key ${key} from storage`, e);
    }

    return null;
  }

  /**
   * Set cached data in both in-memory map and persistent storage.
   */
  set<T>(key: string, data: T, ttlMs: number = CACHE_TTL.CHARTS, persist: boolean = true): void {
    if (data === null || data === undefined) return;

    const entry: CacheEntry<T> = {
      data,
      timestamp: Date.now(),
      ttlMs,
    };

    this.setMemory(key, entry);

    if (persist) {
      try {
        localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(entry));
      } catch (e) {
        // Handle storage quota exceeded by purging older cache items
        this.pruneStorage();
        try {
          localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(entry));
        } catch {
          // Ignore persistent write failure if storage is full
        }
      }
    }
  }

  /**
   * Invalidate a specific cache key or every key with the given prefix.
   * Memory and localStorage are purged symmetrically so stale entries can
   * never rehydrate from disk after a prefix invalidation.
   */
  invalidate(keyOrPrefix: string): void {
    // Memory: exact + prefix matches.
    this.memoryCache.delete(keyOrPrefix);
    for (const k of Array.from(this.memoryCache.keys())) {
      if (k.startsWith(keyOrPrefix)) {
        this.memoryCache.delete(k);
      }
    }
    // Storage: exact key plus every prefixed key (prefix purge parity).
    try {
      localStorage.removeItem(`${STORAGE_PREFIX}${keyOrPrefix}`);
      const prefixed = `${STORAGE_PREFIX}${keyOrPrefix}`;
      const stale: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefixed) && k !== prefixed) stale.push(k);
      }
      stale.forEach((k) => {
        try { localStorage.removeItem(k); } catch {}
      });
    } catch {}
    // Drop any in-flight fetch for the same prefix so callers re-fetch.
    // F6: abort the underlying request too (navigation-away cancellation).
    for (const k of Array.from(this.inflightRequests.keys())) {
      if (k === keyOrPrefix || k.startsWith(keyOrPrefix)) {
        const entry = this.inflightRequests.get(k);
        this.inflightRequests.delete(k);
        try {
          entry?.controller.abort();
        } catch {
          /* noop */
        }
      }
    }
  }

  /** Attach a caller to a shared in-flight fetch (F6 abort semantics). */
  private attach<T>(key: string, entry: InflightEntry, signal?: AbortSignal): Promise<T> {
    entry.total += 1;
    if (!signal) return entry.promise as Promise<T>;
    if (signal.aborted) {
      entry.aborted += 1;
      this.maybeAbortUnderlying(key, entry);
      return Promise.reject(abortError());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        entry.aborted += 1;
        this.maybeAbortUnderlying(key, entry);
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (v) => {
          signal.removeEventListener('abort', onAbort);
          resolve(v as T);
        },
        (e) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }

  private maybeAbortUnderlying(key: string, entry: InflightEntry): void {
    if (entry.aborted >= entry.total && this.inflightRequests.get(key) === entry) {
      try {
        entry.controller.abort();
      } catch {
        /* noop */
      }
    }
  }

  /**
   * Fetch with Stale-While-Revalidate (SWR) logic and in-flight request deduplication.
   */
  async fetchWithCache<T>(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    options: CacheOptions = {}
  ): Promise<T> {
    const ttlMs = options.ttlMs || CACHE_TTL.CHARTS;
    const persist = options.persist !== false;

    // If already in flight, reuse the promise to prevent duplicate simultaneous fetches
    const running = this.inflightRequests.get(key);
    if (running) {
      return this.attach<T>(key, running, options.signal);
    }

    const cached = this.getEntry<T>(key);

    // If cache is fresh and not force refreshed, return immediately
    if (cached && !cached.isStale && !options.forceRefresh) {
      return cached.data;
    }

    // Launch fetcher with an entry-owned controller so the last aborting
    // caller cancels the underlying request (when the fetcher wires it).
    const entry: InflightEntry = {
      promise: Promise.resolve(null as unknown as T),
      controller: new AbortController(),
      total: 0,
      aborted: 0,
    };
    this.inflightRequests.set(key, entry);
    entry.promise = (async () => {
      try {
        const freshData = await fetcher(entry.controller.signal);
        if (freshData !== null && freshData !== undefined) {
          this.set(key, freshData, ttlMs, persist);
        }
        return freshData;
      } catch (err) {
        // If network fetch fails but we have stale cache, gracefully return stale cache.
        // Exception: an orphaned generation (invalidated mid-flight — the entry
        // is no longer current) must NOT resolve stale into awaiting callers;
        // they re-fetch on remount instead of painting cancelled data.
        const orphaned = this.inflightRequests.get(key) !== entry;
        if (cached && !orphaned) {
          log.warn(`Network refresh failed for ${key}, falling back to stale cache`, err);
          return cached.data;
        }
        throw err;
      } finally {
        if (this.inflightRequests.get(key) === entry) this.inflightRequests.delete(key);
      }
    })();

    // If stale data is present, callers who await this will get fresh data, but useCachedData hook
    // will synchronously render the stale data and await in background!
    const pending = this.attach<T>(key, entry, options.signal);
    if (!options.timeoutMs || options.timeoutMs <= 0) return pending;
    // Race the wait (not the work): on timeout evict the entry so the next
    // caller starts fresh, then surface a TimeoutError. Promise.race already
    // observes the pending promise, so its late settlement never warns.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            if (this.inflightRequests.get(key) === entry) {
              this.inflightRequests.delete(key);
            }
            log.warn(`fetchWithCache timeout for ${key} after ${options.timeoutMs}ms — evicted, revisit will refetch`);
            reject(new TimeoutError(`fetchWithCache timeout for ${key}`, options.timeoutMs as number));
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private setMemory<T>(key: string, entry: CacheEntry<T>): void {
    if (this.memoryCache.size >= MAX_MEMORY_ENTRIES) {
      const oldestKey = this.memoryCache.keys().next().value;
      if (oldestKey) this.memoryCache.delete(oldestKey);
    }
    this.memoryCache.set(key, entry);
  }

  private pruneStorage(): void {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) {
          keysToRemove.push(k);
        }
      }
      // Remove oldest 30% of cache items
      keysToRemove.slice(0, Math.ceil(keysToRemove.length * 0.3)).forEach((k) => {
        localStorage.removeItem(k);
      });
    } catch {}
  }
}

export const dataCache = new DataCacheEngine();
