import { describe, expect, it, mock } from 'bun:test';

mock.module('../services/ytMusicService', () => ({
  YTMusicService: {
    resolveArtist: mock(async (name: string) =>
      name === 'The Cure' ? { artistId: 'UCxDZs_ltFFvn0FDHT6kmoXA', name } : null,
    ),
  },
}));

import { extractYtChannelId, getAlbumShareUrl, getArtistShareUrl } from './shareLinks';

describe('shareLinks', () => {
  it('extracts channel ids from stored prefixes', () => {
    expect(extractYtChannelId('yt_UCxDZs_ltFFvn0FDHT6kmoXA')).toBe('UCxDZs_ltFFvn0FDHT6kmoXA');
    expect(extractYtChannelId('The Cure')).toBeNull();
  });

  it('resolves a name to the YT Music channel page', async () => {
    await expect(getArtistShareUrl({ name: 'The Cure' })).resolves.toBe(
      'https://music.youtube.com/channel/UCxDZs_ltFFvn0FDHT6kmoXA',
    );
  });

  it('falls back to search only when resolution fails', async () => {
    await expect(getArtistShareUrl({ name: 'Nobody Here' })).resolves.toBe(
      'https://music.youtube.com/search?q=Nobody%20Here',
    );
  });

  it('uses SoundCloud profile urls, never numeric ids as permalinks', async () => {
    await expect(
      getArtistShareUrl({ name: 'x', isSoundCloud: true, id: 'https://soundcloud.com/fairouz' }),
    ).resolves.toBe('https://soundcloud.com/fairouz');
    await expect(getArtistShareUrl({ name: 'selin', id: 'sc_user_12345' })).resolves.toBe(
      'https://soundcloud.com/selin',
    );
  });

  it('links albums by browse id', () => {
    expect(getAlbumShareUrl({ id: 'MPREb_abc123', artist: 'a', name: 'b' })).toBe(
      'https://music.youtube.com/browse/MPREb_abc123',
    );
  });
});
