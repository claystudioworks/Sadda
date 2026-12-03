import { createLogger } from './logger';

const log = createLogger('DataCache');

export const CACHE_TTL = {
  SEARCH: 10 * 60 * 1000,
  CHARTS: 30 * 60 * 1000,
  STATIONS: 30 * 60 * 1000,
  NEW_RELEASES: 60 * 60 * 1000,
  CATALOG_METADATA: 24 * 60 * 60 * 1000,
};

// Preserve the installed app's snapshot format. TanStack Query owns the
// in-memory cache, request lifecycle, and freshness decisions.
const STORAGE_PREFIX = 'sadda_cache_v1_';

function keysWithPrefix(prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function getEntry<T>(key: string): { data: T; timestamp: number } | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (entry?.data != null && Number.isFinite(entry.timestamp) && entry.timestamp > 0) {
      return { data: entry.data, timestamp: entry.timestamp };
    }
  } catch (error) {
    log.debug('Could not read query snapshot', key, error);
  }
  return null;
}

export const dataCache = {
  getEntry,
  get<T>(key: string): T | null {
    return getEntry<T>(key)?.data ?? null;
  },
  set<T>(key: string, data: T, ttlMs: number = CACHE_TTL.CHARTS): void {
    if (data == null) return;
    try {
      const storageKey = STORAGE_PREFIX + key;
      const entry = JSON.stringify({ data, timestamp: Date.now(), ttlMs });
      try {
        localStorage.setItem(storageKey, entry);
      } catch {
        const keys = keysWithPrefix(STORAGE_PREFIX);
        keys.slice(0, Math.ceil(keys.length * 0.3)).forEach(key => localStorage.removeItem(key));
        localStorage.setItem(storageKey, entry);
      }
    } catch (error) {
      log.debug('Could not save query snapshot', key, error);
    }
  },
  invalidate(prefix: string): void {
    try {
      keysWithPrefix(STORAGE_PREFIX + prefix).forEach(key => localStorage.removeItem(key));
    } catch { /* Storage may be unavailable. */ }
  },
};
