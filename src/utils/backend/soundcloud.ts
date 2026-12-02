/** SoundCloud — split out of utils/tauriBackend.ts. */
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

const log = createLogger('TauriBackend');

export async function startSoundCloudPkceAuth(): Promise<{
    profile?: { id: string | number; username?: string; full_name?: string; avatar_url?: string };
    likes: Track[];
    reposts?: Track[];
    playlists: Array<{ title: string; description?: string; artwork_url?: string; tracks: Track[] }>;
  } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('start_soundcloud_pkce_auth');
      } catch (err) {
        log.warn('Tauri start_soundcloud_pkce_auth failed:', err);
        throw err;
      }
    }
    return null;
  }

export async function searchSoundCloudTracks(query: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('search_soundcloud_tracks', { query });
      } catch (err) {
        log.warn('Tauri search_soundcloud_tracks error:', err);
      }
    }
    return [];
  }

export async function searchSoundCloudPlaylists(query: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('search_soundcloud_playlists', { query });
      } catch (err) {
        log.warn('Tauri search_soundcloud_playlists error:', err);
      }
    }
    return null;
  }

export async function searchSoundCloudUsers(query: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('search_soundcloud_users', { query });
      } catch (err) {
        log.warn('Tauri search_soundcloud_users error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudStreamUrl(identifier: string): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('get_soundcloud_stream_url', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_stream_url error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudTrackDetails(identifier: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_soundcloud_track_details', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_track_details error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudPlaylist(identifier: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_soundcloud_playlist', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_playlist error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudUserTracks(identifier: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('get_soundcloud_user_tracks', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_user_tracks error:', err);
      }
    }
    return [];
  }

export async function downloadSoundCloudTrack(
    identifier: string,
    destination?: string,
    filename?: string
  ): Promise<string> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('download_soundcloud_track', {
          identifier,
          destination: destination || null,
          filename: filename || null,
        });
      } catch (err) {
        log.error('Tauri download_soundcloud_track error:', err);
        throw err;
      }
    }
    return 'Not supported in browser';
  }

export async function getSoundCloudTrackComments(identifier: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_soundcloud_track_comments', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_track_comments error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudRelatedTracks(identifier: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('get_soundcloud_related_tracks', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_related_tracks error:', err);
      }
    }
    return [];
  }

export async function getSoundCloudUserProfile(identifier: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_soundcloud_user_profile', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_user_profile error:', err);
      }
    }
    return null;
  }

export async function getSoundCloudUserLikes(identifier: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('get_soundcloud_user_likes', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_user_likes error:', err);
      }
    }
    return [];
  }

export async function getSoundCloudFullUserPage(identifier: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_soundcloud_full_user_page', { identifier });
      } catch (err) {
        log.warn('Tauri get_soundcloud_full_user_page error:', err);
      }
    }
    return null;
  }

export async function searchSoundCloudTracksFiltered(query: string, genre?: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('search_soundcloud_tracks_filtered', { query, genre: genre || null });
      } catch (err) {
        log.warn('Tauri search_soundcloud_tracks_filtered error:', err);
      }
    }
    return [];
  }

export async function fetchMySoundCloudLibrary(oauthToken: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('fetch_my_soundcloud_library', { oauthToken });
      } catch (err) {
        log.warn('Tauri fetch_my_soundcloud_library error:', err);
        throw err;
      }
    }
    return null;
  }
