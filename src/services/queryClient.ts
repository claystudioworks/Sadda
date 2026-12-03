import { QueryCache, QueryClient, queryOptions, type QueryKey } from '@tanstack/react-query';
import { withTimeout } from '../utils/asyncTimeout';
import { asBackendError } from '../utils/backend/errors';
import { dataCache } from '../utils/dataCache';

const MINUTE = 60_000;

interface AppQueryMeta extends Record<string, unknown> {
  snapshotKey?: string;
  snapshotTtl?: number;
  shouldPersist?: (data: unknown) => boolean;
}

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: AppQueryMeta;
  }
}

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5 * MINUTE,
        gcTime: 15 * MINUTE,
        // Provider fallbacks already fan out. Keep the desktop's explicit Retry
        // behavior instead of repeating an entire request on failure or focus.
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        networkMode: 'always', // local Tauri APIs also work offline
      },
      mutations: { networkMode: 'always' },
    },
    queryCache: new QueryCache({
      onSuccess(data, query) {
        const meta = query.meta;
        if (query.queryKey[0] !== 'account' && meta?.snapshotKey && (!meta.shouldPersist || meta.shouldPersist(data))) {
          dataCache.set(meta.snapshotKey, data, meta.snapshotTtl);
        }
      },
    }),
  });
}

export const queryClient = createAppQueryClient();

export function accountQueryKey(account: string, ...segments: QueryKey) {
  return ['account', account, ...segments] as const;
}

let transientId = 0;

/** A one-off read (e.g. a submitted share URL) with no sensitive input in its key. */
export function fetchTransientQuery<T>(scope: QueryKey, load: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return queryClient.fetchQuery({
    queryKey: [...scope, 'transient', ++transientId],
    queryFn: ({ signal }) => load(signal),
    staleTime: 0,
    gcTime: 0,
  });
}

/** An opt-in disk snapshot for public data, not a second freshness check. */
export function persistedQueryOptions<T>(
  queryKey: QueryKey,
  snapshotKey: string,
  load: (signal: AbortSignal) => Promise<T>,
  options: { staleTime: number; timeoutMs?: number; isComplete?: (data: T) => boolean; restore?: (data: T) => T },
) {
  const { staleTime, timeoutMs, isComplete, restore } = options;
  const readSnapshot = () => {
    if (queryKey[0] === 'account') return null;
    const entry = dataCache.getEntry<T>(snapshotKey);
    return entry && (!isComplete || isComplete(entry.data)) ? entry : null;
  };
  return queryOptions({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        const request = load(signal);
        return await (timeoutMs ? withTimeout(request, timeoutMs, snapshotKey) : request);
      } catch (error) {
        if (error instanceof Error) throw error;
        const backendError = asBackendError(error);
        throw Object.assign(new Error(backendError.detail || 'Request failed'), backendError);
      }
    },
    staleTime: ({ state }) => isComplete && state.data !== undefined && !isComplete(state.data) ? 0 : staleTime,
    initialData: () => {
      const saved = readSnapshot();
      return saved ? (restore ? restore(saved.data) : saved.data) : undefined;
    },
    initialDataUpdatedAt: () => readSnapshot()?.timestamp,
    meta: {
      snapshotKey, snapshotTtl: staleTime,
      shouldPersist: isComplete ? (data: unknown) => isComplete(data as T) : undefined,
    },
  });
}