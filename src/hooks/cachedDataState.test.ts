import { describe, expect, it, mock } from 'bun:test';
import { DataCacheEngine } from '../utils/dataCache';
import { cachedDataView, runCachedDataRequest } from './cachedDataState';

const empty = { settledKey: null, data: null, isLoading: false, error: null };

describe('cached data loading transitions', () => {
  it('reports loading and hides previous data and errors before the new key starts', () => {
    const state = { ...empty, settledKey: 'a', data: 'A', error: new Error('previous request') };
    expect(cachedDataView('b', true, state, () => null)).toEqual({ data: null, isLoading: true, error: null });
    expect(cachedDataView('b', true, state, () => 'cached B')).toEqual({ data: 'cached B', isLoading: false, error: null });
    expect(cachedDataView('b', false, state, () => null)).toEqual({ data: null, isLoading: false, error: null });
  });

  it('keeps loading when a superseded request aborts and settles only after its replacement', async () => {
    const cache = new DataCacheEngine();
    const response = Promise.withResolvers<string>();
    let state: { settledKey: string | null; data: string | null; isLoading: boolean; error: Error | null } = { ...empty };
    const started = (key: string, signal?: AbortSignal) => {
      state = { ...state, isLoading: true };
      return runCachedDataRequest({
        request: () => cache.fetchWithCache(key, () => response.promise, { persist: false, signal }),
        signal,
        fallback: null,
        onSuccess(data) { state = { ...state, settledKey: key, data }; },
        onError(error) { state = { ...state, settledKey: key, error: error as Error }; },
        onFinish() { state = { ...state, isLoading: false }; },
      });
    };
    const old = new AbortController();
    const first = started('b', old.signal);
    old.abort();
    const replacement = started('b');
    expect(await first).toBeNull();
    expect(cachedDataView('b', true, state, () => null)).toEqual({ data: null, isLoading: true, error: null });
    response.resolve('B');
    expect(await replacement).toBe('B');
    expect(cachedDataView('b', true, state, () => null)).toEqual({ data: 'B', isLoading: false, error: null });
  });

  it('ignores a late success after cancellation even when the underlying request still resolves', async () => {
    const response = Promise.withResolvers<string>();
    const controller = new AbortController();
    const onSuccess = mock();
    const onError = mock();
    const onFinish = mock();
    const pending = runCachedDataRequest({ request: () => response.promise, signal: controller.signal,
      fallback: 'cached', onSuccess, onError, onFinish });
    controller.abort();
    response.resolve('stale');
    expect(await pending).toBe('cached');
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onFinish).not.toHaveBeenCalled();
  });
});
