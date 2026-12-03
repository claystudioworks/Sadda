import { afterEach, describe, expect, it, mock } from 'bun:test';
import { queryClient } from '../queryClient';
import { LOCAL, type LyricsHit } from './types';
import { readLyricsProvider } from './providerQuery';

const track = { title: 'Query test song', artist: 'Query test artist', duration: 180 };
const hit: LyricsHit = {
  title: track.title, artist: track.artist, source: 'Test', trust: 1,
  lyrics: { kind: 'plain', text: 'Original sheet' }, instrumental: false, writers: [],
};

afterEach(() => queryClient.removeQueries({ predicate: query => query.queryKey[2] === 'lyrics' && query.queryKey[3] === 'provider' }));

describe('lyrics provider queries', () => {
  it('shares a provider read between concurrent callers without sharing mutable sheets', async () => {
    const search = mock(async () => [hit]);
    const provider = { name: 'Test', search };
    const [first, second] = await Promise.all([readLyricsProvider(provider, track), readLyricsProvider(provider, track)]);
    first[0].lyrics = { kind: 'plain', text: 'Retimed by the consumer' };
    expect(search).toHaveBeenCalledTimes(1);
    expect(second[0].lyrics).toEqual({ kind: 'plain', text: 'Original sheet' });
    expect(await readLyricsProvider(provider, track)).toEqual(second);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('re-reads local lyrics and retries empty remote results', async () => {
    const local = { name: LOCAL, search: mock(async () => [hit]) };
    const remote = { name: 'Test', search: mock(async () => [] as LyricsHit[]) };
    await readLyricsProvider(local, track);
    await readLyricsProvider(local, track);
    await readLyricsProvider(remote, track);
    remote.search.mockResolvedValueOnce([hit]);
    expect(await readLyricsProvider(remote, track)).toEqual([hit]);
    expect(local.search).toHaveBeenCalledTimes(2);
    expect(remote.search).toHaveBeenCalledTimes(2);
  });
});
