import { platformTrackId } from '../utils/trackIds';
import { cleanAlbumName } from '../utils/albumName';
import { Track, ArtistAlbumItem } from '../types';
import type { DeezerApiTrack } from './catalog/core';
import { createLogger } from '../utils/logger';
import { TauriBackendService, isTauriEnvironment } from '../utils/tauriBackend';
import { CACHE_TTL } from '../utils/dataCache';
import { persistedQueryOptions, queryClient } from './queryClient';

const log = createLogger('YTMusicService');

interface HomeCard {
  kind: string; // 'album' | 'song' | 'artist' | 'playlist'
  id: string;
  name: string;
  artist: string;
  t: string;
  a: string;
  d: string;
  durationSec?: number | null;
  coverUrl: string;
}

export interface YTMPlaylistItem {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
}

class YTMusicServiceManager {
  /**
   * Fetch New Releases (Albums & Singles) for the "New" Page.
   *
   * Tauri first: the Rust backend now serves this from the `ytmusic-rs` crate
   * (which replaced the npm `ytmusic-api` package). Falls back to Deezer charts.
   */
  getNewReleases() {
    return queryClient.fetchQuery(this.newReleasesQuery());
  }

  newReleasesQuery() {
    return persistedQueryOptions<{
    featured: Array<{ title: string; subtitle: string; coverUrl: string; artist: string; id: string }>;
    albums: ArtistAlbumItem[];
    singles: Track[];
    playlists: YTMPlaylistItem[];
    }>(
      ['catalog', 'new-releases'], 'ytmusic_new_releases_v2',
      async () => {
        // 1. Primary: Rust ytmusic home sections via Tauri
        // Sonora-port: paged country-aware home first (mixes included),
        // fallback to legacy home.
        if (isTauriEnvironment()) {
          try {
            const sections = await TauriBackendService.fetchYTMusicHomePaged();
            if (sections && sections.length > 0) {
              const mapped = this.mapHomeSections(sections);
              if (mapped.albums.length > 0 || mapped.singles.length > 0 || mapped.playlists.length > 0) {
                return mapped;
              }
            }
          } catch (err) {
            log.warn('fetch_ytmusic_home_paged failed, trying legacy home:', err);
          }
          try {
            const sections = await TauriBackendService.fetchYTMusicHome();
            if (sections && sections.length > 0) {
              const mapped = this.mapHomeSections(sections);
              if (mapped.albums.length > 0 || mapped.singles.length > 0 || mapped.playlists.length > 0) {
                return mapped;
              }
            }
          } catch (err) {
            log.warn('fetch_ytmusic_home failed, using fallback:', err);
          }
        }

        // 2. Fallback via Deezer charts
        try {
          const data = await TauriBackendService.fetchDeezerApi('/chart/0/albums?limit=20');
          if (data) {
            const albums: ArtistAlbumItem[] = (data?.data || []).map((a: DeezerApiTrack) => ({
              id: `dz_alb_${a.id}`,
              name: a.title || '',
              artist: a.artist?.name || 'Artist',
              coverUrl: a.cover_xl || a.cover_big || a.cover_medium || '',
              releaseYear: a.release_date ? a.release_date.slice(0, 4) : undefined,
              type: 'Album',
            }));

            const tData = await TauriBackendService.fetchDeezerApi('/chart/0/tracks?limit=25');
            let singles: Track[] = [];
            if (tData) {
              singles = (tData?.data || []).map((t: DeezerApiTrack) => ({
                id: platformTrackId('dz', t.id),
                t: t.title || '',
                a: t.artist?.name || 'Artist',
                album: cleanAlbumName(t.album?.title),
                coverUrl: t.album?.cover_xl || t.album?.cover_big,
                d: typeof t.duration === 'number' ? `${Math.floor(t.duration / 60)}:${(t.duration % 60).toString().padStart(2, '0')}` : '--:--',
                durationSec: t.duration,
                audioUrl: undefined,
              }));
            }

            const featured = albums.slice(0, 4).map((alb) => ({
              title: alb.name,
              subtitle: `New Release · ${alb.artist}`,
              coverUrl: alb.coverUrl,
              artist: alb.artist,
              id: alb.id,
            }));

            return { featured, albums, singles, playlists: [] };
          }
        } catch (err) {
          log.warn('Fallback chart fetch failed:', err);
        }

        return { featured: [], albums: [], singles: [], playlists: [] };
      },
      { staleTime: CACHE_TTL.NEW_RELEASES }
    );
  }

  /**
   * Convert the Rust home sections into the New Releases page shapes.
   */
  private mapHomeSections(sections: Array<{ title: string; items: HomeCard[] }>): {
    featured: Array<{ title: string; subtitle: string; coverUrl: string; artist: string; id: string }>;
    albums: ArtistAlbumItem[];
    singles: Track[];
    playlists: YTMPlaylistItem[];
  } {
    const albums: ArtistAlbumItem[] = [];
    const singles: Track[] = [];
    const playlists: YTMPlaylistItem[] = [];
    const seenPlaylistIds = new Set<string>();

    const pushPlaylist = (item: HomeCard) => {
      if (!item.id || seenPlaylistIds.has(item.id)) return;
      seenPlaylistIds.add(item.id);
      playlists.push({
        id: item.id,
        name: item.name || item.t || 'Playlist',
        artist: item.artist || item.a || '',
        coverUrl: item.coverUrl || '',
      });
    };

    for (const sec of sections) {
      for (const item of sec.items || []) {
        // YTM playlist cards (e.g. "Mellow Pop Classics") must NEVER become
        // songs/albums. The backend sometimes mislabels resultType-less rows
        // as "song": a song always carries a yt_ video id, so anything else
        // with a browse/playlist id is a playlist.
        if (item.kind === 'playlist' || (item.kind === 'song' && item.id && !item.id.startsWith('yt_'))) {
          pushPlaylist(item);
          continue;
        }
        if (item.kind === 'album' && item.id) {
          albums.push({
            id: item.id,
            name: item.name || item.t || 'New Release',
            artist: item.artist || 'Artist',
            coverUrl: item.coverUrl || '',
            releaseYear: undefined,
            type: 'Album',
          });
        } else if (item.kind === 'song' && item.id) {
          singles.push({
            id: item.id,
            t: item.t || item.name || 'Track',
            a: item.a || item.artist || 'Artist',
            album: 'Single',
            coverUrl: item.coverUrl || '',
            d: item.d || '--:--',
            durationSec: item.durationSec ?? undefined,
            audioUrl: undefined,
          });
        }
      }
    }

    const featured = albums.slice(0, 4).map((alb) => ({
      title: alb.name,
      subtitle: `New Album by ${alb.artist}`,
      coverUrl: alb.coverUrl,
      artist: alb.artist,
      id: alb.id,
    }));

    return { featured, albums, singles, playlists };
  }

  /**
   * Resolve an artist by name or ID, fetching their verified YouTube Music profile & avatar.
   *
   * Tauri first: the Rust backend (ytmusic-rs crate) searches the artist, then fetches
   * the artist page — mirroring the previous `searchArtists` + `getArtist` flow.
   */
  async resolveArtist(artistNameOrId: string): Promise<{
    artistId: string;
    name: string;
    avatarUrl?: string;
    subscribers?: string;
    description?: string;
  } | null> {
    const raw = (artistNameOrId || '').trim();
    if (!raw) return null;

    const key = /^UC[\w-]{20,}$/.test(raw) ? raw : raw.toLowerCase();
    return queryClient.fetchQuery(persistedQueryOptions(
      ['youtube', 'artist-identity', key], `ytmusic_artist_resolve_${key}`,
      async () => {
        // 1. Primary: Rust crate quick artist resolve (search + artist page)
        if (isTauriEnvironment()) {
          try {
            const data = await TauriBackendService.resolveYTMusicArtist(raw);
            if (data && data.artistId && data.name) {
              return {
                artistId: data.artistId,
                name: data.name,
                avatarUrl: data.avatarUrl || undefined,
                subscribers: data.subscribers || undefined,
                description: data.description || undefined,
              };
            }
          } catch (e) {
            log.warn('resolve_ytmusic_artist_quick error:', e);
          }
        }

        // 2. Fallback: full Rust artist page
        if (isTauriEnvironment()) {
          try {
            const data = await TauriBackendService.fetchArtistPage(raw);
            if (data) {
              return {
                artistId: data.id || `yt_art_${raw}`,
                name: data.name || raw,
                avatarUrl: data.avatarImage || data.headerImage,
                subscribers: data.monthlyListeners,
                description: data.bio,
              };
            }
          } catch (e) {
            log.warn('Native Rust artist resolve fallback error:', e);
          }
        }

        return null;
      },
      { staleTime: CACHE_TTL.CATALOG_METADATA, isComplete: (artist) => !!artist }
    ));
  }
}

export const YTMusicService = new YTMusicServiceManager();