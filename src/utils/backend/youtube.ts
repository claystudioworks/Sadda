/** YouTube / YouTube Music / podcasts — split out of utils/tauriBackend.ts. */
import {
  Track,
  ResolvedTrack,
  ArtistPageData,
  AlbumPageData,
  ExploreChartsData,
  PodcastShow,
  PodcastEpisode,
  PodcastsHomeData,
  RawTrackInput,
  CanonicalTrackEntity,
  UnifiedSearchSectionedResponse,
  FuzzyCorrection,
  SearchArtist,
  SearchAlbum,
} from '../../types';
import { LyricsResult } from '../../services/metadata/lyrics';
import { ITunesMetadataPlugin } from '../../services/metadata/itunes';
import { LyricsPlugin } from '../../services/metadata/lyrics';
import { AudioResolverService } from '../../services/audio/audioResolver';
import { AudioCacheService } from '../../services/audioCache';
import { isAudioPreviewUrl } from '../trackSource';
import { localFileToPlayableUrl } from '../localFile';
import { createLogger } from '../logger';
import { TauriBackendService, isTauriEnvironment } from '../tauriBackend';
import { withTimeout } from '../asyncTimeout';

/** Budget for a single playlist resolution (Rust work is uninterruptible). */
const PLAYLIST_RESOLVE_TIMEOUT_MS = 20_000;
/** Budget for a single InnerTube album page fetch. */
const ALBUM_PAGE_TIMEOUT_MS = 20_000;

const log = createLogger('TauriBackend');

export async function resolveYouTubePlaylist(url: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      log.debug('resolveYouTubePlaylist: Tauri path', url);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await withTimeout(
          invoke<Track[]>('resolve_youtube_playlist', { url }),
          PLAYLIST_RESOLVE_TIMEOUT_MS,
          'resolve_youtube_playlist'
        );
      } catch (err) {
        log.warn('Tauri resolve_youtube_playlist error:', err);
      }
    }
    log.debug('resolveYouTubePlaylist: web fallback (empty)', url);
    return [];
  }

export async function fetchArtistPage(artist: string): Promise<ArtistPageData | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<ArtistPageData>('fetch_ytmusic_artist_page', { artist });
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_artist_page error:', err);
      }
    }
    return null;
  }

export async function fetchAlbumPage(
    browseId: string,
    artist?: string,
    album?: string
  ): Promise<AlbumPageData | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await withTimeout(
          invoke<AlbumPageData>('fetch_ytmusic_album_page', {
            browseId,
            artist: artist || null,
            album: album || null,
          }),
          ALBUM_PAGE_TIMEOUT_MS,
          'fetch_ytmusic_album_page'
        );
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_album_page error:', err);
      }
    }
    return null;
  }

export async function fetchExploreCharts(country?: string): Promise<ExploreChartsData | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<ExploreChartsData>('fetch_ytmusic_explore_charts', { country: country || null });
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_explore_charts error:', err);
      }
    }
    return null;
  }

export async function fetchYTMusicHome(): Promise<Array<{
    title: string;
    items: Array<{
      kind: string;
      id: string;
      name: string;
      artist: string;
      t: string;
      a: string;
      d: string;
      durationSec?: number | null;
      coverUrl: string;
    }>;
  }> | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Array<{
          title: string;
          items: Array<{
            kind: string;
            id: string;
            name: string;
            artist: string;
            t: string;
            a: string;
            d: string;
            durationSec?: number | null;
            coverUrl: string;
          }>;
        }>>('fetch_ytmusic_home');
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_home error:', err);
      }
    }
    return null;
  }

export async function fetchYTMusicHomePaged(): Promise<Awaited<ReturnType<typeof TauriBackendService.fetchYTMusicHome>>> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const paged = await invoke<Awaited<ReturnType<typeof TauriBackendService.fetchYTMusicHome>>>('fetch_ytmusic_home_paged');
        if (Array.isArray(paged) && paged.length > 0) return paged;
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_home_paged error, falling back:', err);
      }
    }
    return TauriBackendService.fetchYTMusicHome();
  }

export async function fetchYTMusicGenres(): Promise<Array<{ id: string; name: string }> | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Array<{ id: string; name: string }>>('fetch_ytmusic_genres');
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_genres error:', err);
      }
    }
    return null;
  }

export async function fetchYTMusicGenrePage(params: string): Promise<Awaited<ReturnType<typeof TauriBackendService.fetchYTMusicHome>>> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Awaited<ReturnType<typeof TauriBackendService.fetchYTMusicHome>>>('fetch_ytmusic_genre_page', { params });
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_genre_page error:', err);
      }
    }
    return null;
  }

export async function getYTMusicRegion(): Promise<{ hl: string; gl: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ hl: string; gl: string }>('get_ytmusic_region');
      } catch { return null; }
    }
    return null;
  }

export async function setYTMusicRegion(hl: string, gl: string): Promise<{ hl: string; gl: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ hl: string; gl: string }>('set_ytmusic_region', { hl, gl });
      } catch { return null; }
    }
    return null;
  }

export async function clearYTMusicRegion(): Promise<{ hl: string; gl: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ hl: string; gl: string }>('clear_ytmusic_region');
      } catch { return null; }
    }
    return null;
  }

export async function fetchTrackRadio(videoId: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const tracks = await invoke<Track[]>('fetch_ytmusic_radio', { videoId });
        if (Array.isArray(tracks) && tracks.length > 0) {
          return tracks;
        }
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_radio error:', err);
      }
    }
    return [];
  }

export async function fetchPodcastsHome(): Promise<PodcastsHomeData | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<PodcastsHomeData>('fetch_ytmusic_podcasts_home');
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_podcasts_home error:', err);
      }
    }
    return null;
  }

export async function fetchPodcastShow(browseId: string): Promise<PodcastShow | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<PodcastShow>('fetch_ytmusic_podcast_show', { browseId });
      } catch (err) {
        log.warn('Tauri fetch_ytmusic_podcast_show error:', err);
      }
    }
    return null;
  }

export async function resolveYTMusicArtist(name: string): Promise<{
    artistId: string;
    name: string;
    avatarUrl?: string | null;
    subscribers?: string | null;
    description?: string | null;
  } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{
          artistId: string;
          name: string;
          avatarUrl?: string | null;
          subscribers?: string | null;
          description?: string | null;
        } | null>('resolve_ytmusic_artist_quick', { name });
      } catch (err) {
        log.warn('Tauri resolve_ytmusic_artist_quick error:', err);
      }
    }
    return null;
  }
