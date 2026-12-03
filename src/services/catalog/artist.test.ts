import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { ArtistPageData } from '../../types';
import { dataCache } from '../../utils/dataCache';
import { queryClient } from '../queryClient';
import { emptyArtistPage } from './artist/pageData';

let desktop = false;
const backend = await import('../../utils/tauriBackend');
mock.module('../../utils/tauriBackend', () => ({ ...backend, isTauriEnvironment: () => desktop }));

const apple = mock(async (): Promise<ArtistPageData | null> => null);
const spotify = mock(async (): Promise<ArtistPageData | null> => null);
const youtube = mock(async (): Promise<ArtistPageData | null> => null);
const fallback = mock(async (name: string) => emptyArtistPage(name));
mock.module('./artist/nativePages', () => ({
  fetchAppleArtistPage: apple, fetchSpotifyArtistPage: spotify, fetchYouTubeArtistPage: youtube,
}));
mock.module('./artist/fallbackPage', () => ({ fetchFallbackArtistPage: fallback }));

const { SoundCloudService } = await import('../soundcloudService');
const { fetchFullArtistPageData } = await import('./artist');
const pageWithTrack = (name: string): ArtistPageData => ({
  ...emptyArtistPage(name), popularTracks: [{ t: 'Song', a: name, d: '3:00' }],
});

beforeEach(() => {
  desktop = true;
  queryClient.clear();
  dataCache.invalidate('sadda_full_artist_page_v2_');
  for (const fn of [apple, spotify, youtube, fallback]) fn.mockClear();
});

describe('artist page provider routing', () => {
  it('uses the exact YouTube channel instead of a Spotify name lookup and caches the page', async () => {
    const channel = 'UC0123456789012345678901';
    const target = { name: 'Björk', id: `yt_art_${channel}` };
    const page = pageWithTrack(target.name);
    youtube.mockResolvedValueOnce(page);

    expect(await fetchFullArtistPageData(target)).toBe(page);
    expect(await fetchFullArtistPageData(target)).toBe(page);
    expect(youtube).toHaveBeenCalledTimes(1);
    expect(youtube).toHaveBeenCalledWith(target.name, channel, '');
    expect(spotify).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('falls back after desktop providers fail and skips them in the browser', async () => {
    spotify.mockRejectedValueOnce(new Error('Unavailable'));
    expect(await fetchFullArtistPageData('Portishead')).toMatchObject({ name: 'Portishead' });
    expect(spotify).toHaveBeenCalledTimes(1);
    expect(youtube).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledWith('Portishead', '');

    desktop = false;
    await fetchFullArtistPageData('Radiohead');
    expect(fallback).toHaveBeenLastCalledWith('Radiohead', '');
    expect(spotify).toHaveBeenCalledTimes(1);
    expect(youtube).toHaveBeenCalledTimes(1);
  });

  it('keeps explicit SoundCloud creator lookups on SoundCloud', async () => {
    const page = { ...pageWithTrack('Creator'), isSoundCloudUser: true };
    const profile = spyOn(SoundCloudService, 'getFullUserPage').mockResolvedValueOnce(page);
    try {
      expect(await fetchFullArtistPageData({ source: 'soundcloud', name: 'Creator', id: 'sc:creator' })).toBe(page);
      expect(profile).toHaveBeenCalledWith('sc:creator');
      expect(spotify).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      profile.mockRestore();
    }
  });
});
