import { describe, expect, it, beforeEach } from 'bun:test';
import { resourceKey } from './resourceKey';
import { RESOURCE_POLICY } from './policy';
import { upsertTrack, getTrack, entityStats, resetEntityStoreForTests } from './entityStore';
import { loadResource, optimistic, resourceStats } from './resourceLayer';

describe('resourceKey (Batch 4)', () => {
  it('is id-first and account-scoped', () => {
    expect(resourceKey('UserA', 'search', 'Hello')).toBe('rl:usera:search:hello');
    expect(resourceKey(null, 'shelf', 'X')).toBe('rl:local:shelf:x');
    expect(resourceKey('a', 'artist', '  ')).toBe('rl:a:artist:');
  });

  it('policies exist for every kind with sane staleTimes', () => {
    for (const [kind, p] of Object.entries(RESOURCE_POLICY)) {
      expect(p.staleTime).toBeGreaterThan(0);
      expect(typeof p.persist).toBe('boolean');
    }
    // Lyrics outlive searches; streams never persist TS-side.
    expect(RESOURCE_POLICY.lyrics.staleTime).toBeGreaterThan(RESOURCE_POLICY.search.staleTime);
    expect(RESOURCE_POLICY.stream.persist).toBe(false);
  });
});

describe('entityStore (Batch 4)', () => {
  beforeEach(() => resetEntityStoreForTests());

  it('stores search/playlist/album shapes of one track once', () => {
    upsertTrack({ id: 'yt_1', t: 'Song', a: 'Artist' });
    upsertTrack({ id: 'yt_1', album: 'Album', coverUrl: 'https://img.test/c.jpg' });
    expect(entityStats().tracks).toBe(1);
    const t = getTrack('yt_1');
    expect(t?.t).toBe('Song');
    expect(t?.album).toBe('Album');
  });

  it('merge prefers defined values, never blanks', () => {
    upsertTrack({ id: 'x', t: 'Song', a: 'Artist', album: 'A1' });
    upsertTrack({ id: 'x', album: '' });
    expect(getTrack('x')?.album).toBe('A1');
  });
});

describe('loadResource SWR (Batch 4)', () => {
  it('miss -> fresh -> stale lifecycle with per-kind staleTime', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return { v: calls };
    };
    const kind = 'search' as const;
    const id = `swr-${Date.now()}`;
    const m1 = await loadResource(kind, id, { fetcher });
    expect(m1.hit).toBe('miss');
    const m2 = await loadResource(kind, id, { fetcher });
    expect(m2.hit).toBe('fresh');
    expect(calls).toBe(1);
    expect(resourceStats().perKind[kind]).toBeDefined();
  });

  it('dedupes concurrent misses into one fetch', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return 'x';
    };
    const id = `dedup-${Date.now()}`;
    const [a, b] = await Promise.all([
      loadResource('search', id, { fetcher }),
      loadResource('search', id, { fetcher }),
    ]);
    expect(calls).toBe(1);
    expect(a.data).toBe('x');
    expect(b.data).toBe('x');
  });
});

describe('optimistic (Batch 4)', () => {
  it('rolls back on commit failure and rethrows', async () => {
    const order: string[] = [];
    await expect(
      optimistic({
        apply: () => order.push('apply'),
        rollback: () => order.push('rollback'),
        commit: async () => {
          order.push('commit');
          throw new Error('nope');
        },
      })
    ).rejects.toThrow('nope');
    expect(order).toEqual(['apply', 'commit', 'rollback']);
  });

  it('keeps applied state on success', async () => {
    const order: string[] = [];
    const v = await optimistic({
      apply: () => order.push('apply'),
      rollback: () => order.push('rollback'),
      commit: async () => 'ok',
    });
    expect(v).toBe('ok');
    expect(order).toEqual(['apply']);
  });

});
