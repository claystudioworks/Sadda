import { describe, expect, it, vi, beforeEach } from 'vitest';
import { dataCache } from './dataCache';

// Guards for perf F6: abort semantics of the shared in-flight cache.
function isAbort(e: unknown): boolean {
  return e instanceof DOMException ? e.name === 'AbortError' : (e as Error)?.name === 'AbortError';
}

function controllable() {
  let resolve!: (v: string) => void;
  let reject!: (e: unknown) => void;
  const seen: AbortSignal[] = [];
  // Like a real fetch: honors the passed signal by rejecting on abort.
  const fetcher = vi.fn((signal: AbortSignal) => {
    seen.push(signal);
    return new Promise<string>((res, rej) => {
      resolve = res;
      reject = rej;
      signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  });
  // Closures (not captured values): assigned when the fetcher runs.
  return { fetcher, seen, done: (v: string) => resolve(v), fail: (e: unknown) => reject(e) };
}

beforeEach(() => {
  dataCache.invalidate('f6_');
});

describe('dataCache abort (F6)', () => {
  it('passes an AbortSignal to the fetcher', async () => {
    const c = controllable();
    const p = dataCache.fetchWithCache('f6_sig', c.fetcher, { persist: false });
    c.done('v');
    await expect(p).resolves.toBe('v');
    expect(c.seen).toHaveLength(1);
    expect(c.seen[0]).toBeInstanceOf(AbortSignal);
  });

  it('aborting the sole caller rejects with AbortError and aborts underlying', async () => {
    const c = controllable();
    const controller = new AbortController();
    const p = dataCache.fetchWithCache('f6_solo', c.fetcher, { persist: false, signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toSatisfy(isAbort);
    expect(c.seen[0].aborted).toBe(true);
  });

  it('one abort among two callers does not kill the shared fetch', async () => {
    const c = controllable();
    const c1 = new AbortController();
    const p1 = dataCache.fetchWithCache('f6_shared', c.fetcher, { persist: false, signal: c1.signal });
    const p2 = dataCache.fetchWithCache('f6_shared', c.fetcher, { persist: false });
    expect(c.fetcher).toHaveBeenCalledTimes(1);
    c1.abort();
    await expect(p1).rejects.toSatisfy(isAbort);
    expect(c.seen[0].aborted).toBe(false);
    c.done('shared');
    await expect(p2).resolves.toBe('shared');
  });

  it('invalidate aborts underlying and rejects the awaiting caller (no stale paint)', async () => {
    const c = controllable();
    const p = dataCache.fetchWithCache('f6_inv', c.fetcher, { persist: false });
    // Silence the rejection after asserting — the orphaned generation must throw.
    const assertion = expect(p).rejects.toSatisfy(isAbort);
    dataCache.invalidate('f6_inv');
    await assertion;
    expect(c.seen[0].aborted).toBe(true);
  });

  it('non-abort network failure still falls back to stale cache', async () => {
    dataCache.set('f6_stale', 'old', 10_000, false);
    // Force stale by waiting out the tiny TTL via forceRefresh + failing fetch.
    const failing = vi.fn(async () => {
      throw new Error('down');
    });
    const v = await dataCache.fetchWithCache('f6_stale', failing, { persist: false, forceRefresh: true });
    expect(v).toBe('old');
  });
});
