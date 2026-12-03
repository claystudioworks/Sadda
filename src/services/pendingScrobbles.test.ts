import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  MAX_AGE_SEC,
  MAX_ENTRIES,
  backoffMs,
  enqueuePendingScrobble,
  flushPendingScrobbles,
  getPendingScrobbles,
  pendingScrobbleCount,
  resetPendingScrobblesForTests,
  type PendingScrobble,
} from './pendingScrobbles';

const track = { title: 'T', artist: 'A', album: 'Al', durationMs: 200_000 };
const NOW = 1_800_000_000_000; // fixed epoch ms
const nowSec = NOW / 1000;

// Node test env: in-memory localStorage (same approach as lruCache.quota.test.ts).
beforeEach(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  } as Storage;
});
afterEach(() => {
  resetPendingScrobblesForTests();
  delete (globalThis as { localStorage?: Storage }).localStorage;
});

describe('backoffMs', () => {
  it('doubles from 30 s and caps at 1 h', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(50)).toBe(3_600_000);
  });
});

describe('enqueuePendingScrobble', () => {
  it('stores entries oldest first and ignores duplicates', () => {
    enqueuePendingScrobble('lastfm', track, nowSec - 10, NOW);
    enqueuePendingScrobble('lastfm', track, nowSec - 100, NOW);
    enqueuePendingScrobble('lastfm', track, nowSec - 10, NOW);
    const entries = getPendingScrobbles();
    expect(entries).toHaveLength(2);
    expect(entries[0].timestamp).toBe(nowSec - 100);
    expect(entries[0].nextAttemptAt).toBe(NOW + 30_000);
  });

  it('keeps the same play for different services', () => {
    enqueuePendingScrobble('lastfm', track, nowSec, NOW);
    enqueuePendingScrobble('maloja', track, nowSec, NOW);
    expect(pendingScrobbleCount()).toBe(2);
  });

  it('drops the oldest entries past the cap', () => {
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
      enqueuePendingScrobble('lastfm', { ...track, title: `T${i}` }, nowSec - (MAX_ENTRIES + 5 - i), NOW);
    }
    const entries = getPendingScrobbles();
    expect(entries).toHaveLength(MAX_ENTRIES);
    expect(entries[0].track.title).toBe('T5');
  });
});

describe('flushPendingScrobbles', () => {
  it('waits for backoff unless forced', async () => {
    enqueuePendingScrobble('lastfm', track, nowSec, NOW);
    const send = mock(async () => 'ok' as const);
    let r = await flushPendingScrobbles(send, { nowMs: NOW + 1000 });
    expect(send).not.toHaveBeenCalled();
    expect(r.remaining).toBe(1);
    r = await flushPendingScrobbles(send, { nowMs: NOW + 1000, force: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ sent: 1, dropped: 0, remaining: 0 });
  });

  it('drops permanent rejections and expired entries', async () => {
    enqueuePendingScrobble('lastfm', { ...track, title: 'rejected' }, nowSec, NOW);
    enqueuePendingScrobble('lastfm', { ...track, title: 'old' }, nowSec - MAX_AGE_SEC - 60, NOW);
    const send = mock(async () => 'drop' as const);
    const r = await flushPendingScrobbles(send, { nowMs: NOW, force: true });
    expect(send).toHaveBeenCalledTimes(1); // the expired one is pruned unsent
    expect(r).toEqual({ sent: 0, dropped: 2, remaining: 0 });
  });

  it('backs off a failing service and skips its other entries this round', async () => {
    enqueuePendingScrobble('lastfm', { ...track, title: 'a' }, nowSec - 30, NOW);
    enqueuePendingScrobble('lastfm', { ...track, title: 'b' }, nowSec - 20, NOW);
    enqueuePendingScrobble('maloja', { ...track, title: 'c' }, nowSec - 10, NOW);
    const send = mock(async (e: PendingScrobble) => (e.service === 'lastfm' ? 'retry' : 'ok') as 'retry' | 'ok');
    const r = await flushPendingScrobbles(send, { nowMs: NOW, force: true });
    expect(send.mock.calls.map(([e]) => e.track.title)).toEqual(['a', 'c']);
    expect(r).toEqual({ sent: 1, dropped: 0, remaining: 2 });
    const a = getPendingScrobbles().find((e) => e.track.title === 'a')!;
    expect(a.attempts).toBe(2);
    expect(a.nextAttemptAt).toBe(NOW + 60_000);
  });

  it('treats a throwing sender as a transient failure', async () => {
    enqueuePendingScrobble('listenbrainz', track, nowSec, NOW);
    const r = await flushPendingScrobbles(async () => { throw new Error('boom'); }, { nowMs: NOW, force: true });
    expect(r.remaining).toBe(1);
  });

  it('keeps entries enqueued while a flush is running', async () => {
    enqueuePendingScrobble('lastfm', { ...track, title: 'first' }, nowSec - 5, NOW);
    const r = await flushPendingScrobbles(async () => {
      enqueuePendingScrobble('lastfm', { ...track, title: 'during' }, nowSec, NOW);
      return 'ok';
    }, { nowMs: NOW, force: true });
    expect(r.sent).toBe(1);
    expect(getPendingScrobbles().map((e) => e.track.title)).toEqual(['during']);
  });
});
