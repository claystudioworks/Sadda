import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataCacheEngine } from './dataCache';
import { TimeoutError } from './asyncTimeout';

describe('fetchWithCache timeoutMs', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('evicts the stuck entry so a retry starts fresh', async () => {
    vi.useFakeTimers();
    const cache = new DataCacheEngine();
    let calls = 0;
    const stuck = () =>
      cache.fetchWithCache(
        'album_stuck',
        () => {
          calls += 1;
          return new Promise<string>(() => {});
        },
        { ttlMs: 60_000, persist: false, timeoutMs: 1000 },
      );

    const first = stuck();
    const assertion = expect(first).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(1100);
    await assertion;
    expect(calls).toBe(1);

    // The stuck entry was evicted: a second call launches a NEW fetch.
    const second = stuck().catch(() => 'timed-out');
    const secondAssertion = expect(second).resolves.toBe('timed-out');
    await vi.advanceTimersByTimeAsync(1100);
    await secondAssertion;
    expect(calls).toBe(2);
    vi.useRealTimers();
  });

  it('returns normally when the fetch beats the budget', async () => {
    const cache = new DataCacheEngine();
    const value = await cache.fetchWithCache('album_ok', () => Promise.resolve('fine'), {
      ttlMs: 60_000,
      persist: false,
      timeoutMs: 5000,
    });
    expect(value).toBe('fine');
  });
});
