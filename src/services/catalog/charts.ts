/** Sadda catalog charts — split out of services/catalogService.ts. */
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
import { CACHE_TTL } from '../../utils/dataCache';
import { persistedQueryOptions, queryClient } from '../queryClient';
import { lfmFetchRaw } from '../lastfmClient';

const log = createLogger('Catalog');

import { fetchDeezerApiSafe, DeezerApiTrack } from './core';
import { CatalogChartData } from '../catalogService';

/**
 * Fetch Global Top Charts (Artists, Albums, Tracks, Tags)
 */
export function getCatalogTopCharts(country?: string): Promise<CatalogChartData> {
  return queryClient.fetchQuery(catalogChartsQuery(country));
}

export function catalogChartsQuery(country?: string) {
  const cCode = (country && country.trim().toUpperCase()) || 'ZZ';
  // v3: "ZZ" now means true Global ("" to YouTube); v2_ZZ keys hold wrong-region data.
  return persistedQueryOptions<CatalogChartData>(
    ['catalog', 'charts', cCode], `catalog_top_charts_v3_${cCode}`,
    async () => {
      // 1. If in Tauri desktop environment, fetch official trending charts via native Rust
      if (isTauriEnvironment()) {
        try {
          const exploreData = await TauriBackendService.fetchExploreCharts(cCode);
          if (exploreData && (exploreData.topTracks.length > 0 || exploreData.topAlbums.length > 0)) {
            log.info('Loaded official explore charts via Tauri YouTube Music', {
              tracks: exploreData.topTracks.length,
              albums: exploreData.topAlbums.length,
              artists: exploreData.topArtists.length,
            });
            return {
              topArtists: exploreData.topArtists.map((a) => ({
                name: a.name || '',
                listeners: a.listeners || '1,500,000',
                image: a.image,
              })),
              topTracks: exploreData.topTracks.map((t) => ({
                name: t.t,
                artist: t.a,
                playcount: 'Top Trending',
                image: t.coverUrl || '',
                previewUrl: '',
              })),
              topAlbums: exploreData.topAlbums.map((alb) => ({
                name: alb.name,
                artist: alb.artist,
                image: alb.coverUrl,
              })),
              topTags: [
                { name: 'Pop', count: '2.5M' },
                { name: 'Hip-Hop', count: '2.1M' },
                { name: 'Indie Rock', count: '1.4M' },
                { name: 'Electronic', count: '980K' },
                { name: 'Ambient', count: '750K' },
                { name: 'Synthwave', count: '620K' },
              ],
            };
          }
        } catch (err) {
          log.warn('Tauri fetchExploreCharts error, falling back to multi-source', err);
        }
      }

      const topArtists: Array<{ name: string; listeners: string; image: string }> = [];
      const topTracks: Array<{ name: string; artist: string; playcount: string; image: string; previewUrl?: string }> = [];
      const topAlbums: Array<{ name: string; artist: string; image: string }> = [];
      const topTags = [
        { name: 'Indie Rock', count: '1.4M' },
        { name: 'Alternative', count: '1.2M' },
        { name: 'Electronic', count: '980K' },
        { name: 'Ambient', count: '750K' },
        { name: 'Synthwave', count: '620K' },
        { name: 'Post-Punk', count: '540K' }
      ];

      // Standalone/web fallback: Deezer exposes only a global chart
      // (/chart/0) — per-country charts require the Tauri InnerTube path
      // above, where "ZZ" is normalized to a true Global request.
      try {
        const data = await fetchDeezerApiSafe('/chart/0/tracks?limit=10');
        if (data?.data && Array.isArray(data.data)) {
          data.data.forEach((t: DeezerApiTrack) => {
            topTracks.push({
              name: t.title || '',
              artist: t.artist?.name || 'Artist',
              playcount: (t.rank || 50000).toLocaleString(),
              image: t.album?.cover_xl || t.album?.cover_medium || '',
              previewUrl: t.preview || ''
            });
          });
        }
      } catch (e) { }

      try {
        const data = await fetchDeezerApiSafe('/chart/0/artists?limit=8');
        if (data?.data && Array.isArray(data.data)) {
          data.data.forEach((a: DeezerApiTrack) => {
            topArtists.push({
              name: a.name || '',
              listeners: (a.nb_fan || 120000).toLocaleString(),
              image: a.picture_xl || a.picture_big || a.picture_medium || ''
            });
          });
        }
      } catch (e) { }

      try {
        const data = await fetchDeezerApiSafe('/chart/0/albums?limit=8');
        if (data?.data && Array.isArray(data.data)) {
          data.data.forEach((alb: DeezerApiTrack) => {
            topAlbums.push({
              name: alb.title || '',
              artist: alb.artist?.name || 'Artist',
              image: alb.cover_xl || alb.cover_big || alb.cover_medium || ''
            });
          });
        }
      } catch (e) { }

      return { topArtists, topTracks, topAlbums, topTags };
    },
    { staleTime: CACHE_TTL.CHARTS }
  );
}
