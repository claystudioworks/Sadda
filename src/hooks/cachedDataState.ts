interface CachedDataSnapshot<T> {
  settledKey: string | null;
  data: T | null;
  isLoading: boolean;
  error: Error | null;
}

/** A newly selected key has no claim on the previous key's data or error. */
export function cachedDataView<T>(
  key: string | null | undefined,
  enabled: boolean,
  snapshot: CachedDataSnapshot<T>,
  cachedData: () => T | null,
) {
  const isCurrent = snapshot.settledKey === (key ?? null);
  const pendingForKey = Boolean(key && enabled && !isCurrent);
  const data = isCurrent ? snapshot.data : key ? cachedData() : null;
  return {
    data,
    isLoading: (snapshot.isLoading || pendingForKey) && data === null,
    error: isCurrent ? snapshot.error : null,
  };
}

/** An aborted run must not publish data, errors, or a finished loading flag. */
export async function runCachedDataRequest<T>(options: {
  request(): Promise<T>;
  signal?: AbortSignal;
  fallback: T | null;
  onSuccess(data: T): void;
  onError(error: unknown): void;
  onFinish(): void;
}): Promise<T | null> {
  const { request, signal, fallback, onSuccess, onError, onFinish } = options;
  try {
    if (signal?.aborted) return fallback;
    const data = await request();
    if (signal?.aborted) return fallback;
    onSuccess(data);
    return data;
  } catch (error) {
    if (!signal?.aborted && !(error instanceof DOMException && error.name === 'AbortError')) onError(error);
    return fallback;
  } finally {
    if (!signal?.aborted) onFinish();
  }
}
