import { afterEach, describe, expect, it } from 'bun:test';
import { timers } from '../testSupport/fakeTimers';
import { DataCacheEngine } from './dataCache';
import { TimeoutError } from './asyncTimeout';

describe('fetchWithCache timeoutMs', () => {
  afterEach(() => {
    timers.useRealTimers();
  });

  it('evicts the stuck entry so a retry starts fresh', async () => {
    timers.useFakeTimers();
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

    const first = stuck().catch((error: unknown) => error);
    await timers.advanceTimersByTimeAsync(1100);
    expect(await first).toBeInstanceOf(TimeoutError);
    expect(calls).toBe(1);

    // The stuck entry was evicted: a second call launches a NEW fetch.
    const second = stuck().catch(() => 'timed-out');
    await timers.advanceTimersByTimeAsync(1100);
    expect(await second).toBe('timed-out');
    expect(calls).toBe(2);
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
