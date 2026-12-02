import { useState, useEffect, useRef, useCallback } from 'react';
import { dataCache, CACHE_TTL } from '../utils/dataCache';
import { asBackendError } from '../utils/backend/errors';

export interface UseCachedDataOptions<T> {
  ttlMs?: number;
  enabled?: boolean;
  initialData?: T;
  persist?: boolean;
  /** Stop waiting after ms; evicts inflight so refresh retries fresh. */
  timeoutMs?: number;
}

export interface UseCachedDataResult<T> {
  data: T | null;
  isLoading: boolean;
  isRevalidating: boolean;
  error: Error | null;
  refresh: () => Promise<T | null>;
  setData: (value: T | ((prev: T | null) => T | null)) => void;
}

export function useCachedData<T>(
  key: string | null | undefined,
  fetcher: () => Promise<T>,
  options: UseCachedDataOptions<T> = {}
): UseCachedDataResult<T> {
  const {
    ttlMs = CACHE_TTL.CHARTS,
    enabled = true,
    initialData = null,
    persist = true,
    timeoutMs,
  } = options;

  // Check cache synchronously on initial render to prevent loading flicker
  const initialEntry = key ? dataCache.getEntry<T>(key) : null;
  const initialValue = initialEntry ? initialEntry.data : initialData;
  const initialLoading = Boolean(key && enabled && !initialValue);

  const [data, setData] = useState<T | null>(initialValue);
  const [isLoading, setIsLoading] = useState<boolean>(initialLoading);
  const [isRevalidating, setIsRevalidating] = useState<boolean>(
    Boolean(key && enabled && initialEntry && initialEntry.isStale)
  );
  const [error, setError] = useState<Error | null>(null);
  // The key the current `data`/`error` belong to. Until a run for the new
  // key settles, the hook reports loading instead of "settled with no data",
  // so pages never flash their empty / not-available state between
  // navigation and the first response.
  const [settledKey, setSettledKey] = useState<string | null>(initialValue ? (key ?? null) : null);

  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  }, [fetcher]);
  // Perf F6: per-run controller — key change, unmount, or navigation aborts
  // the wait so a stale generation can never paint over fresh state.
  const abortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(
    async (forceRefresh = false, signal?: AbortSignal): Promise<T | null> => {
      if (!key || !enabled) return null;

      const cached = dataCache.getEntry<T>(key);

      // If we already have fresh data and not forcing refresh, sync state and return
      if (cached && !cached.isStale && !forceRefresh) {
        setData(cached.data);
        setSettledKey(key);
        setIsLoading(false);
        setIsRevalidating(false);
        return cached.data;
      }

      if (cached) {
        // We have stale cached data: show it immediately, revalidate silently
        setData(cached.data);
        setSettledKey(key);
        setIsLoading(false);
        setIsRevalidating(true);
      } else {
        // No cache: show loading skeleton
        setIsLoading(true);
        setIsRevalidating(false);
      }

      try {
        const fresh = await dataCache.fetchWithCache(
          key,
          () => fetcherRef.current(),
          { ttlMs, persist, forceRefresh, signal, timeoutMs }
        );
        if (signal?.aborted) return cached ? cached.data : null;
        setData(fresh);
        setError(null);
        setSettledKey(key);
        return fresh;
      } catch (err) {
        // Perf F6: an aborted run is not an error — never surface it and
        // never paint from a cancelled generation.
        if ((err instanceof DOMException && err.name === 'AbortError') || signal?.aborted) {
          return cached ? cached.data : null;
        }
        setSettledKey(key);
        setError(err instanceof Error ? err : new Error(asBackendError(err).detail || String(err)));
        // If we have cached data, preserve it on error
        if (cached) {
          setData(cached.data);
        }
        return cached ? cached.data : null;
      } finally {
        // A superseded run (key changed, StrictMode double effect) must not
        // clear the loading flag of the run that replaced it: that is what
        // made pages show "not available" while the real fetch was still
        // in flight.
        if (!signal?.aborted) {
          setIsLoading(false);
          setIsRevalidating(false);
        }
      }
    },
    [key, enabled, ttlMs, persist, timeoutMs]
  );

  useEffect(() => {
    if (!key || !enabled) {
      if (!key) {
        setData(null);
        setSettledKey(null);
        setIsLoading(false);
        setIsRevalidating(false);
      }
      return;
    }

    // When key changes, check cache synchronously
    const cached = dataCache.getEntry<T>(key);
    // Supersede any previous run before starting the next (StrictMode-safe).
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    if (cached) {
      setData(cached.data);
      setSettledKey(key);
      setIsLoading(false);
      if (cached.isStale) {
        setIsRevalidating(true);
        loadData(true, controller.signal);
      } else {
        setIsRevalidating(false);
      }
    } else {
      setData(null);
      setIsLoading(true);
      loadData(false, controller.signal);
    }
    return () => controller.abort();
  }, [key, enabled, loadData]);

  const refresh = useCallback(() => loadData(true), [loadData]);

  // Render-time view for the CURRENT key: never hand out the previous
  // key's data/error, and report loading until this key's first run settles.
  const isCurrent = settledKey === (key ?? null);
  const pendingForKey = Boolean(key && enabled && !isCurrent);
  const currentData = isCurrent
    ? data
    : key
      ? (dataCache.getEntry<T>(key)?.data ?? null)
      : null;

  return {
    data: currentData,
    isLoading: (isLoading || pendingForKey) && currentData === null,
    isRevalidating,
    error: isCurrent ? error : null,
    refresh,
    setData,
  };
}
