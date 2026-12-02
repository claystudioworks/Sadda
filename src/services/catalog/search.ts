/** Sadda catalog search — split out of services/catalogService.ts. */
import { platformTrackId } from '../../utils/trackIds';
import { cleanAlbumName } from '../../utils/albumName';
import {
  Track, ArtistPageData, ArtistAlbumItem, ArtistPlaylistInfo, AlbumPageData, ArtistTarget, AlbumTarget,
} from '../../types';
import { createLogger } from '../../utils/logger';
import { localStorageLru } from '../../lib/lruCache';
import { TauriBackendService, isTauriEnvironment } from '../../utils/tauriBackend';
import { SoundCloudService } from '../soundcloudService';
import { isLegitArtist, isArtistStrictMatch, isLegitArtistAlbum } from '../../utils/artistFilter';
import { normalizeArabicText } from '../../utils/artistResolver';
import { getArtistKey, getAlbumKey } from '../../utils/identity';
import { searchCircuitBreaker } from '../../utils/circuitBreaker';
import { dataCache, CACHE_TTL } from '../../utils/dataCache';
import { lfmFetchRaw } from '../lastfmClient';

const log = createLogger('Catalog');

import { SEARCH_RESULT_LIMIT } from './core';
import { normalizeSearchKey, fetchDeezerApiSafe, extractLastFmImage, DeezerApiTrack } from './core';
import { fetchWithTimeout, resolveHighResArtistImage, resolveHighResAlbumImage, CatalogAlbumItem } from '../catalogService';

/**
 * YouTube Music track search.
 *
 * Routed through the Rust backend (rustypipe) when running inside the Tauri
 * runtime so no InnerTube API key or response parsing lives in the browser.
 * Returns [] when the backend is unavailable.
 */
export async function searchYouTubeMusicWeb(query: string, limit = 20): Promise<Track[]> {
  log.info('YouTube Music web search', { query: query.trim(), limit });
  const tracks = await TauriBackendService.searchYouTubeMusicWeb(query, limit);
  if (tracks.length === 0) {
    log.warn('YouTube Music web search returned 0 items', { query: query.trim() });
  } else {
    log.info('YouTube Music search parsed tracks', { query: query.trim(), count: tracks.length });
  }
  return tracks;
}

/**
 * Search tracks, artists, and albums across Catalog & Live API proxies
 */
export async function searchCatalogMusic(query: string, typeFilter: 'all' | 'tracks' | 'artists' | 'albums' = 'all'): Promise<{
  tracks: Track[];
  artists: Array<{ name: string; image: string; listeners?: string }>;
  albums: CatalogAlbumItem[];
}> {
  if (!query.trim()) return { tracks: [], artists: [], albums: [] };

  log.info('Searching Catalog music', { query: query.trim(), typeFilter });
  log.time('searchCatalogMusic');
  const cleanQuery = query.trim();
  const tracks: Track[] = [];
  const artists: Array<{ name: string; image: string; listeners?: string }> = [];
  const albums: CatalogAlbumItem[] = [];
  const seenArtists = new Set<string>();
  const seenAlbums = new Set<string>();

  const isDummyImage = (img?: string | null): boolean => {
    if (!img) return true;
    const trimmed = img.trim();
    return !trimmed || trimmed.includes('unsplash') || trimmed.includes('placeholder');
  };

  const addArtist = (artist: { name?: string; image?: string; listeners?: string }) => {
    if (!artist.name) return;
    const key = normalizeSearchKey(artist.name);
    const existing = artists.find(a => normalizeSearchKey(a.name) === key);
    if (existing) {
      if (isDummyImage(existing.image) && !isDummyImage(artist.image)) {
        existing.image = artist.image!;
      }
      return;
    }
    seenArtists.add(key);
    artists.push({
      name: artist.name,
      image: artist.image || '',
      listeners: artist.listeners
    });
  };

  const addAlbum = (album: CatalogAlbumItem) => {
    if (!album.name) return;
    const key = `${normalizeSearchKey(album.artist)}_${normalizeSearchKey(album.name)}`;
    const existing = albums.find(a => `${normalizeSearchKey(a.artist)}_${normalizeSearchKey(a.name)}` === key);
    if (existing) {
      if (isDummyImage(existing.coverUrl) && !isDummyImage(album.coverUrl)) {
        existing.coverUrl = album.coverUrl;
      }
      return;
    }
    seenAlbums.add(key);
    albums.push(album);
  };

  const encoded = encodeURIComponent(cleanQuery);

  // Execute all metadata searches concurrently in parallel via Promise.allSettled with Circuit Breaker & Timeout budgeting
  const [
    deezerTracksRes,
    deezerArtistsRes,
    deezerAlbumsRes,
    lfmArtistsRes,
    lfmAlbumsRes,
    itunesAlbumsRes,
    itunesSongsRes,
  ] = await Promise.allSettled([
    // Deezer: browser fetch first, Rust proxy fallback via circuit breaker.
    // Both legs resolve to parsed JSON so downstream `.value.data` handling is uniform.
    searchCircuitBreaker.executeWithFallback(
      'deezer',
      () => fetchWithTimeout(`https://api.deezer.com/search?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`, undefined, 2200).then((r) => { if (!r.ok) throw new Error(`Deezer browser ${r.status}`); return r.json(); }),
      () => fetchDeezerApiSafe(`/search?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`),
      2200
    ),
    searchCircuitBreaker.executeWithFallback(
      'deezer',
      () => fetchWithTimeout(`https://api.deezer.com/search/artist?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`, undefined, 2200).then((r) => { if (!r.ok) throw new Error(`Deezer browser ${r.status}`); return r.json(); }),
      () => fetchDeezerApiSafe(`/search/artist?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`),
      2200
    ),
    searchCircuitBreaker.executeWithFallback(
      'deezer',
      () => fetchWithTimeout(`https://api.deezer.com/search/album?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`, undefined, 2200).then((r) => { if (!r.ok) throw new Error(`Deezer browser ${r.status}`); return r.json(); }),
      () => fetchDeezerApiSafe(`/search/album?q=${encoded}&limit=${SEARCH_RESULT_LIMIT}`),
      2200
    ),
    searchCircuitBreaker.executeWithTimeout(
      () => lfmFetchRaw('artist.search', { artist: encoded, limit: String(SEARCH_RESULT_LIMIT) }, { timeoutMs: 2200 }),
      2200,
      'lastfm:artists'
    ),
    searchCircuitBreaker.executeWithTimeout(
      () => lfmFetchRaw('album.search', { album: encoded, limit: String(SEARCH_RESULT_LIMIT) }, { timeoutMs: 2200 }),
      2200,
      'lastfm:albums'
    ),
    searchCircuitBreaker.executeWithTimeout(
      () => fetchWithTimeout(`https://itunes.apple.com/search?term=${encoded}&entity=album&limit=${SEARCH_RESULT_LIMIT}`, undefined, 2200),
      2200,
      'itunes:albums'
    ),
    searchCircuitBreaker.executeWithTimeout(
      () => fetchWithTimeout(`https://itunes.apple.com/search?term=${encoded}&entity=song&limit=${SEARCH_RESULT_LIMIT}`, undefined, 2200),
      2200,
      'itunes:songs'
    ),
  ]);

  // 1. Process Deezer Tracks
  if (deezerTracksRes.status === 'fulfilled' && deezerTracksRes.value) {
    try {
      const data = deezerTracksRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((item: DeezerApiTrack, idx: number) => {
          const rawDur = Number(item.duration || 0);
          const hasDur = Number.isFinite(rawDur) && rawDur > 0;
          const mins = Math.floor(rawDur / 60);
          const secs = (rawDur % 60).toString().padStart(2, '0');
          const cover = item.album?.cover_xl || item.album?.cover_big || item.album?.cover_medium;
          tracks.push({
            id: platformTrackId('dz', item.id),
            t: item.title || '',
            a: item.artist?.name || 'Unknown Artist',
            album: item.album?.title || 'Single',
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? rawDur : undefined,
            coverUrl: cover,
            audioUrl: undefined,
            lyrics: `[Catalog Metadata]\n${item.title} by ${item.artist?.name}\nAlbum: ${item.album?.title}`
          });
          if (item.artist?.name) {
            addArtist({
              name: item.artist.name,
              image: item.artist.picture_xl || item.artist.picture_big || item.artist.picture_medium || cover || '',
              listeners: undefined
            });
          }
        });
      }
    } catch (e) { }
  }

  // 2. Process iTunes Songs
  if (itunesSongsRes.status === 'fulfilled' && itunesSongsRes.value.ok) {
    try {
      const data = await itunesSongsRes.value.json();
      if (data?.results && Array.isArray(data.results)) {
        data.results.forEach((item: { trackId?: number | string; trackTimeMillis?: number | string; trackName?: string; artistName?: string; artworkUrl100?: string; collectionName?: string; collectionId?: number | string }, idx: number) => {
          const rawMs = Number(item.trackTimeMillis || 0);
          const hasDur = Number.isFinite(rawMs) && rawMs > 0;
          const durationSec = hasDur ? Math.floor(rawMs / 1000) : 0;
          const mins = Math.floor(durationSec / 60);
          const secs = (durationSec % 60).toString().padStart(2, '0');
          const cover = item.artworkUrl100?.replace('100x100bb', '600x600bb');

          tracks.push({
            id: platformTrackId('it', item.trackId),
            t: item.trackName || '',
            a: item.artistName || 'Unknown Artist',
            album: cleanAlbumName(item.collectionName),
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? durationSec : undefined,
            coverUrl: cover,
            audioUrl: undefined,
            lyrics: `[Catalog Metadata]\n${item.trackName} by ${item.artistName}`
          });

          if (item.collectionName && cover) {
            addAlbum({
              id: `it_alb_${item.collectionId || item.trackId}`,
              name: item.collectionName,
              artist: item.artistName || cleanQuery,
              coverUrl: cover,
              trackCount: 1,
              playcount: 'iTunes Album'
            });
          }

          if (item.artistName && cover) {
            addArtist({
              name: item.artistName,
              image: cover,
              listeners: undefined
            });
          }
        });
      }
    } catch (e) { }
  }

  // 3. Process Deezer Artists (Direct High-Res Images)
  if (deezerArtistsRes.status === 'fulfilled' && deezerArtistsRes.value) {
    try {
      const data = deezerArtistsRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((art: DeezerApiTrack) => {
          if (art?.name) {
            addArtist({
              name: art.name,
              image: art.picture_xl || art.picture_big || art.picture_medium || '',
              listeners: (art.nb_fan || 50000).toLocaleString()
            });
          }
        });
      }
    } catch (e) { }
  }

  // 4. Process Last.fm Artists (with extractLastFmImage)
  if (lfmArtistsRes.status === 'fulfilled' && lfmArtistsRes.value) {
    try {
      const data = lfmArtistsRes.value;
      const matched = data?.results?.artistmatches?.artist;
      if (Array.isArray(matched)) {
        matched.forEach((a: { name?: string; artist?: string; image?: Array<{ "#text"?: string; size?: string }>; listeners?: string }) => {
          if (a?.name) {
            const img = extractLastFmImage(a?.image);
            addArtist({
              name: a.name,
              image: img,
              listeners: a.listeners ? Number(a.listeners).toLocaleString() : undefined
            });
          }
        });
      }
    } catch (e) { }
  }

  // 5. Process Deezer Albums (Direct High-Res Covers)
  if (deezerAlbumsRes.status === 'fulfilled' && deezerAlbumsRes.value) {
    try {
      const data = deezerAlbumsRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((alb: DeezerApiTrack) => {
          if (alb?.title) {
            addAlbum({
              id: `alb_${alb.id}`,
              name: alb.title || '',
              artist: alb.artist?.name || cleanQuery,
              coverUrl: alb.cover_xl || alb.cover_big || alb.cover_medium || '',
              trackCount: alb.nb_tracks || 10,
              playcount: undefined
            });
          }
        });
      }
    } catch (e) { }
  }

  // 6. Process iTunes Albums (Direct High-Res Covers)
  if (itunesAlbumsRes.status === 'fulfilled' && itunesAlbumsRes.value.ok) {
    try {
      const data = await itunesAlbumsRes.value.json();
      if (data?.results && Array.isArray(data.results)) {
        data.results.forEach((item: { collectionId?: number | string; collectionName?: string; artistName?: string; artworkUrl100?: string; releaseDate?: string; trackCount?: number }) => {
          if (item?.collectionName) {
            addAlbum({
              id: `it_alb_${item.collectionId}`,
              name: item.collectionName,
              artist: item.artistName || cleanQuery,
              coverUrl: item.artworkUrl100?.replace('100x100bb', '600x600bb') || '',
              trackCount: item.trackCount || 10,
              playcount: 'iTunes Album'
            });
          }
        });
      }
    } catch (e) { }
  }

  // 7. Process Last.fm Albums (with extractLastFmImage)
  if (lfmAlbumsRes.status === 'fulfilled' && lfmAlbumsRes.value) {
    try {
      const data = lfmAlbumsRes.value;
      const matched = data?.results?.albummatches?.album;
      if (Array.isArray(matched)) {
        matched.forEach((a: { name?: string; artist?: string; image?: Array<{ "#text"?: string; size?: string }>; listeners?: string }) => {
          if (a?.name) {
            const img = extractLastFmImage(a?.image);
            addAlbum({
              id: `lfm_alb_${a.artist || cleanQuery}_${a.name}`,
              name: a.name,
              artist: a.artist || cleanQuery,
              coverUrl: img,
              trackCount: 10,
              playcount: 'Top Album'
            });
          }
        });
      }
    } catch (e) { }
  }

  // 8. Cross-reference tracks to fill any missing artist images or album covers
  tracks.forEach((tr) => {
    if (tr.album && tr.coverUrl && !isDummyImage(tr.coverUrl)) {
      addAlbum({
        id: `tr_alb_${normalizeSearchKey(tr.a)}_${normalizeSearchKey(tr.album)}`,
        name: tr.album,
        artist: tr.a,
        coverUrl: tr.coverUrl,
        trackCount: 1,
        playcount: 'Track Album'
      });
    }
    if (tr.a && tr.coverUrl && !isDummyImage(tr.coverUrl)) {
      addArtist({
        name: tr.a,
        image: tr.coverUrl,
        listeners: undefined
      });
    }
  });

  // 9. Fast parallel resolution for top artists/albums still lacking an image via Last.fm info & iTunes
  const topArtistsWithoutImg = artists.filter(a => isDummyImage(a.image)).slice(0, 6);
  const topAlbumsWithoutImg = albums.filter(a => isDummyImage(a.coverUrl)).slice(0, 6);

  if (topArtistsWithoutImg.length > 0 || topAlbumsWithoutImg.length > 0) {
    await Promise.allSettled([
      ...topArtistsWithoutImg.map(async (art) => {
        const img = await resolveHighResArtistImage(art.name);
        if (img) art.image = img;
      }),
      ...topAlbumsWithoutImg.map(async (alb) => {
        const img = await resolveHighResAlbumImage(alb.artist, alb.name);
        if (img) alb.coverUrl = img;
      })
    ]);
  }

  log.timeEnd('searchCatalogMusic');
  log.info('Search complete', { query: cleanQuery, tracks: tracks.length, artists: artists.length, albums: albums.length });
  return { tracks, artists, albums };
}
