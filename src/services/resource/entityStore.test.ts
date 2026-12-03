import { describe, expect, it, beforeEach } from 'bun:test';
import { upsertTrack, getTrack, entityStats, resetEntityStoreForTests } from './entityStore';

describe('entityStore', () => {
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
