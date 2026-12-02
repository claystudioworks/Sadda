/**
 * resourceLayer.ts — policy-driven resource loading (Batch 4).
 *
 * One key scheme (resourceKey, account-scoped), one in-flight dedupe +
 * stale-while-revalidate (dataCache, F6-abortable), per-type staleTime
 * (policy), SQLite persistence for persist-kinds (kv_store, debounced
 * mirror + explicit hydrate for cold start), stats for the PERF_DEBUG
 * panel, and an optimistic-update helper with rollback.
 *
 * Additive: no existing call site is rewired here. Migration happens
 * per-view with probe numbers, oldest overlapping caches removed last.
 */
import { dataCache } from '../../utils/dataCache';
import { TauriBackendService } from '../../utils/tauriBackend';
import { createLogger } from '../../utils/logger';
import { RESOURCE_POLICY, type ResourceKind } from './policy';
import { resourceKey } from './resourceKey';

const log = createLogger('Resource');

export type CacheHit = 'fresh' | 'stale' | 'miss';

export interface LoadResult<T> {
  data: T;
  hit: CacheHit;
}

interface Stats {
  fresh: number;
  stale: number;
  miss: number;
  perKind: Record<string, { fresh: number; stale: number; miss: number }>;
}

const stats: Stats = { fresh: 0, stale: 0, miss: 0, perKind: {} };

export function resourceStats(): Stats & { kinds: string[] } {
  return { ...stats, perKind: { ...stats.perKind }, kinds: Object.keys(stats.perKind) };
}

function record(kind: ResourceKind, hit: CacheHit): void {
  stats[hit] += 1;
  const k = stats.perKind[kind] ?? { fresh: 0, stale: 0, miss: 0 };
  k[hit] += 1;
  stats.perKind[kind] = k;
}

export interface LoadOptions<T> {
  fetcher: () => Promise<T>;
  account?: string | null;
  force?: boolean;
  signal?: AbortSignal;
  /** Normalize entities (e.g. upsert tracks) before caching. */
  normalize?: (data: T) => void;
}

/**
 * Load with SWR: fresh cache returns sync; stale returns sync AND
 * revalidates in background; miss fetches (deduped, abortable).
 */
export async function loadResource<T>(
  kind: ResourceKind,
  id: string,
  opts: LoadOptions<T>
): Promise<LoadResult<T>> {
  const policy = RESOURCE_POLICY[kind];
  const key = resourceKey(opts.account, kind, id);
  const entry = dataCache.getEntry<T>(key);
  const fresh = entry && Date.now() - entry.timestamp <= policy.staleTime && !opts.force;

  if (fresh && entry) {
    record(kind, 'fresh');
    return { data: entry.data, hit: 'fresh' };
  }
  if (entry && !opts.force) {
    record(kind, 'stale');
    // Background revalidate; errors fall back to stale inside dataCache.
    void dataCache
      .fetchWithCache(key, opts.fetcher, { ttlMs: policy.staleTime, persist: policy.persist, signal: opts.signal })
      .then((data) => {
        try {
          opts.normalize?.(data);
        } catch { /* noop */ }
      })
      .catch((err) => log.debug('Stale-while-revalidate refresh failed', err));
    return { data: entry.data, hit: 'stale' };
  }
  record(kind, 'miss');
  const data = await dataCache.fetchWithCache(key, opts.fetcher, {
    ttlMs: policy.staleTime,
    persist: policy.persist,
    forceRefresh: opts.force,
    signal: opts.signal,
  });
  try {
    opts.normalize?.(data);
  } catch { /* noop */ }
  if (policy.persist) void mirrorToKv(opts.account, kind, id, data);
  return { data, hit: 'miss' };
}

// Debounced kv mirror (one write per quiet window per key).
const kvTimers = new Map<string, ReturnType<typeof setTimeout>>();
function mirrorToKv(account: string | null | undefined, kind: ResourceKind, id: string, data: unknown): void {
  const a = (account || '').trim() || 'local';
  const k = `rl_${kind}_${(id || '').trim().toLowerCase()}`;
  const mapKey = `${a}::${k}`;
  if (kvTimers.has(mapKey)) return; // a mirror is already queued
  const timer = setTimeout(() => {
    kvTimers.delete(mapKey);
    let json = '';
    try {
      json = JSON.stringify({ data, ts: Date.now() });
    } catch {
      return;
    }
    TauriBackendService.kvSet(a, k, json).catch((e) => log.debug('kv mirror failed', e));
  }, 2000);
  kvTimers.set(mapKey, timer);
}

export interface OptimisticOptions<T> {
  apply: () => void;
  rollback: () => void;
  commit: () => Promise<T>;
}

/**
 * Optimistic update with rollback (likes, playlist edits): paint `apply`
 * immediately; on commit failure run `rollback` and rethrow.
 */
export async function optimistic<T>(opts: OptimisticOptions<T>): Promise<T> {
  opts.apply();
  try {
    return await opts.commit();
  } catch (err) {
    try {
      opts.rollback();
    } catch { /* rollback must not throw */ }
    throw err;
  }
}
