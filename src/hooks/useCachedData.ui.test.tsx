import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { useCachedData } from './useCachedData';
import { dataCache } from '../utils/dataCache';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;

describe('useCachedData loading state', () => {
  beforeEach(() => {
    dataCache.invalidate?.('ucd_a');
    dataCache.invalidate?.('ucd_b');
    try { localStorage.clear(); } catch { /* jsdom */ }
  });

  it('stays loading under StrictMode until the real fetch settles (no empty-state flash)', async () => {
    const d = deferred<{ v: number }>();
    const seen: Array<{ loading: boolean; data: unknown }> = [];
    const { result } = renderHook(
      () => {
        const r = useCachedData(`ucd_strict_${Math.floor(Date.now() / 1e9)}`, () => d.promise, { persist: false });
        seen.push({ loading: r.isLoading, data: r.data });
        return r;
      },
      { wrapper: strict }
    );
    // Let the aborted StrictMode run settle.
    await act(async () => { await Promise.resolve(); });
    expect(result.current.isLoading).toBe(true);
    expect(seen.some((s) => !s.loading && s.data === null)).toBe(false);

    await act(async () => { d.resolve({ v: 1 }); await d.promise; });
    await waitFor(() => expect(result.current.data).toEqual({ v: 1 }));
    expect(result.current.isLoading).toBe(false);
  });

  it('never reports "settled with no data" between a key change and the new response', async () => {
    const a = deferred<{ v: string }>();
    const b = deferred<{ v: string }>();
    const fetchers: Record<string, Promise<{ v: string }>> = { ucd_a: a.promise, ucd_b: b.promise };
    const seen: Array<{ key: string; loading: boolean; data: unknown }> = [];
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) => {
        const r = useCachedData(k, () => fetchers[k], { persist: false });
        seen.push({ key: k, loading: r.isLoading, data: r.data });
        return r;
      },
      { initialProps: { k: 'ucd_a' } }
    );
    await act(async () => { a.resolve({ v: 'A' }); await a.promise; });
    await waitFor(() => expect(result.current.data).toEqual({ v: 'A' }));

    rerender({ k: 'ucd_b' });
    // First render for the new key: old album data must not leak through.
    const firstB = seen.find((s) => s.key === 'ucd_b');
    expect(firstB).toMatchObject({ loading: true, data: null });

    await act(async () => { b.resolve({ v: 'B' }); await b.promise; });
    await waitFor(() => expect(result.current.data).toEqual({ v: 'B' }));
    expect(seen.filter((s) => s.key === 'ucd_b').some((s) => !s.loading && s.data === null)).toBe(false);
  });
});
