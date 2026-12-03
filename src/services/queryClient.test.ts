import { afterEach, describe, expect, it, mock } from 'bun:test';
import { QueryObserver } from '@tanstack/react-query';
import { accountQueryKey, createAppQueryClient, fetchTransientQuery, persistedQueryOptions, queryClient } from './queryClient';
import { dataCache } from '../utils/dataCache';

const client = createAppQueryClient();
const snapshotPrefix = 'tanstack_test_';

afterEach(() => {
  client.clear();
  dataCache.invalidate(snapshotPrefix);
});

describe('app query client', () => {
  it('shares an in-flight read between a view and an imperative caller', async () => {
    let resolve!: (value: string) => void;
    const load = mock(() => new Promise<string>(done => { resolve = done; }));
    const options = { queryKey: ['catalog', 'artist', 'artist-1'], queryFn: load };
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult().isLoading).toBe(true);
      const promise = client.fetchQuery(options);
      expect(load).toHaveBeenCalledTimes(1);
      resolve('artist page');
      await expect(promise).resolves.toBe('artist page');
      expect(observer.getCurrentResult().data).toBe('artist page');
    } finally { unsubscribe(); }
  });

  it('isolates one-off reads and does not retain their input or result', async () => {
    const scope = accountQueryKey('transient-test', 'playlist-import');
    const secret = 'https://example.test/playlist?private=secret';
    const load = mock(async () => secret);
    const first = fetchTransientQuery(scope, load);
    const second = fetchTransientQuery(scope, load);
    const queries = queryClient.getQueryCache().findAll({ queryKey: scope });
    expect(queries).toHaveLength(2);
    expect(queries.every(query => !JSON.stringify(query.queryKey).includes(secret))).toBe(true);
    expect(await Promise.all([first, second])).toEqual([secret, secret]);
    expect(load).toHaveBeenCalledTimes(2);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(queryClient.getQueryCache().findAll({ queryKey: scope })).toHaveLength(0);
  });

  it('aborts transient reads when their account is removed', async () => {
    const scope = accountQueryKey('transient-account-test', 'library');
    let signal: AbortSignal | undefined;
    const first = fetchTransientQuery(scope, abortSignal => {
      signal = abortSignal;
      return new Promise<string>(() => {});
    });
    const settled = first.catch(error => error);
    queryClient.removeQueries({ queryKey: accountQueryKey('transient-account-test') });
    expect(await settled).toMatchObject({ name: 'Error' });
    expect(signal?.aborted).toBe(true);
    expect(queryClient.getQueryCache().findAll({ queryKey: scope })).toHaveLength(0);
  });

  it('uses the original snapshot timestamp and keeps data visible during a refresh', async () => {
    const snapshotKey = snapshotPrefix + 'charts';
    dataCache.set(snapshotKey, 'last known charts');
    const previous = dataCache.getEntry<string>(snapshotKey)!;
    let resolve!: (value: string) => void;
    const options = persistedQueryOptions(['catalog', 'charts', 'ZZ'], snapshotKey,
      () => new Promise<string>(done => { resolve = done; }), { staleTime: 0 });
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(observer.getCurrentResult()).toMatchObject({
        data: previous.data, dataUpdatedAt: previous.timestamp, isLoading: false, isFetching: true,
      });
      resolve('updated charts');
      await client.fetchQuery(options);
      expect(dataCache.get(snapshotKey)).toBe('updated charts');
    } finally { unsubscribe(); }
  });

  it('does not display or persist a late response from a superseded key', async () => {
    let resolveOld!: (value: string) => void;
    const oldSnapshot = snapshotPrefix + 'old-artist';
    const old = persistedQueryOptions(['catalog', 'artist', 'old'], oldSnapshot,
      () => new Promise<string>(resolve => { resolveOld = resolve; }), { staleTime: 60_000 });
    const next = persistedQueryOptions(['catalog', 'artist', 'new'], snapshotPrefix + 'new-artist',
      async () => 'current artist', { staleTime: 60_000 });
    const observer = new QueryObserver(client, old);
    const unsubscribe = observer.subscribe(() => {});
    try {
      observer.setOptions(next);
      await client.fetchQuery(next);
      resolveOld('old artist');
      await Promise.resolve();
      expect(observer.getCurrentResult().data).toBe('current artist');
      expect(dataCache.get(oldSnapshot)).toBeNull();
    } finally { unsubscribe(); }
  });

  it('does not persist results from a timed-out request and can retry', async () => {
    const snapshotKey = snapshotPrefix + 'album';
    let first!: (value: string) => void;
    const load = mock(() => new Promise<string>(done => { first = done; }));
    const options = persistedQueryOptions(['catalog', 'album', 'id'], snapshotKey, load,
      { staleTime: 60_000, timeoutMs: 10 });
    await expect(client.fetchQuery(options)).rejects.toThrow('timed out');
    const finishOldFetch = first;
    load.mockResolvedValueOnce('fresh');
    await expect(client.fetchQuery(options)).resolves.toBe('fresh');
    finishOldFetch('too late');
    await Promise.resolve();
    expect(dataCache.get(snapshotKey)).toBe('fresh');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('invalidates active reads after a write without invalidating unrelated queries', async () => {
    const queryKey = ['settings', 'image-cache-size'];
    const read = mock(async () => 10);
    const options = { queryKey, queryFn: read };
    await client.fetchQuery(options);
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      client.setQueryData(['settings', 'app-version'], '1');
      read.mockResolvedValueOnce(0);
      await client.invalidateQueries({ queryKey });
      expect(observer.getCurrentResult().data).toBe(0);
      expect(read).toHaveBeenCalledTimes(2);
      expect(client.getQueryState(['settings', 'app-version'])?.isInvalidated).toBe(false);
    } finally { unsubscribe(); }
  });

  it('does not hydrate or persist an account-scoped result even if given a snapshot key', async () => {
    const snapshotKey = snapshotPrefix + 'private';
    dataCache.set(snapshotKey, 'older data');
    const load = mock(async () => 'current private data');
    const options = persistedQueryOptions(accountQueryKey('old', 'track'), snapshotKey, load, { staleTime: 60_000 });
    await expect(client.fetchQuery(options)).resolves.toBe('current private data');
    expect(load).toHaveBeenCalledTimes(1);
    expect(dataCache.get(snapshotKey)).toBe('older data');
  });

  it('does not treat incomplete public responses as fresh or replace a usable snapshot with them', async () => {
    const snapshotKey = snapshotPrefix + 'partial';
    dataCache.set(snapshotKey, { tracks: ['older'] });
    const load = mock(async () => ({ tracks: [] as string[] }));
    const options = persistedQueryOptions(['catalog', 'album', 'partial'], snapshotKey, load,
      { staleTime: 60_000, isComplete: page => page.tracks.length > 0 });
    await client.fetchQuery({ ...options, staleTime: 0 });
    expect(dataCache.get(snapshotKey)).toEqual({ tracks: ['older'] });
    load.mockResolvedValueOnce({ tracks: ['complete'] });
    await expect(client.fetchQuery(options)).resolves.toEqual({ tracks: ['complete'] });
    expect(dataCache.get(snapshotKey)).toEqual({ tracks: ['complete'] });
  });

  it('evicts the previous account without affecting public or other account queries', () => {
    const old = accountQueryKey('old', 'spotify', 'home');
    const next = accountQueryKey('next', 'spotify', 'home');
    const charts = ['catalog', 'charts'];
    client.setQueryData(old, 'old feed');
    client.setQueryData(next, 'next feed');
    client.setQueryData(charts, 'charts');
    client.removeQueries({ queryKey: accountQueryKey('old') });
    expect(client.getQueryData(old)).toBeUndefined();
    expect(client.getQueryData(next)).toBe('next feed');
    expect(client.getQueryData(charts)).toBe('charts');
  });
});
