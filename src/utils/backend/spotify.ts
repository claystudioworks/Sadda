/** Spotify (Web API, PKCE, Sonora bridge) — split out of utils/tauriBackend.ts. */
import {
  Track,
  SpotifyContributor,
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

export async function spotifySonoraSetTrackSaved(trackId: string, saved: boolean): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('spotify_sonora_set_track_saved', { trackId, saved });
      } catch (err) {
        log.warn('Tauri spotify_sonora_set_track_saved error:', err);
      }
    }
  }

export async function spotifySonoraTrackRadio(trackId: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('spotify_sonora_track_radio', { trackId });
      } catch (err) {
        log.warn('Tauri spotify_sonora_track_radio error:', err);
        return [];
      }
    }
    return [];
  }

export async function fetchSpotifyPlaylist(playlistId: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      log.debug('fetchSpotifyPlaylist: Tauri path', playlistId);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('fetch_spotify_playlist', {
          playlistId,
        });
      } catch (err) {
        log.warn('Tauri fetch_spotify_playlist failed:', err);
      }
    }
    log.debug('fetchSpotifyPlaylist: web fallback (empty)', playlistId);
    return [];
  }

export async function fetchSpotifyPlaylistDetails(playlistId: string): Promise<{ title: string; description?: string; coverUrl?: string; tracks: Track[] } | null> {
    if (isTauriEnvironment()) {
      log.debug('fetchSpotifyPlaylistDetails: Tauri path', playlistId);
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ title: string; description?: string; coverUrl?: string; tracks: Track[] }>('fetch_spotify_playlist_details', {
          playlistId,
        });
      } catch (err) {
        log.warn('Tauri fetch_spotify_playlist_details failed:', err);
      }
    }
    return null;
  }

export async function fetchSpotifyUserLibrary(tokenOrCookie: string): Promise<{
    profile?: { id: string; displayName?: string; avatarUrl?: string; followers?: number };
    likes: Track[];
    playlists: Array<{ title: string; description?: string; coverUrl?: string; tracks: Track[] }>;
    savedAlbums?: Array<{ title: string; description?: string; coverUrl?: string; tracks: Track[] }>;
  } | null> {
    if (isTauriEnvironment()) {
      log.debug('fetchSpotifyUserLibrary: Tauri path');
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('fetch_spotify_user_library', {
          tokenOrCookie,
        });
      } catch (err) {
        log.warn('Tauri fetch_spotify_user_library failed:', err);
      }
    }
    return null;
  }

export async function exchangeSpotifyPkceCode(
    clientId: string,
    code: string,
    codeVerifier: string,
    redirectUri: string
  ): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('exchange_spotify_pkce_code', {
          clientId,
          code,
          codeVerifier,
          redirectUri,
        });
      } catch (err) {
        log.warn('Tauri exchange_spotify_pkce_code failed:', err);
      }
    }
    return null;
  }

export async function startSpotifyPkceAuth(): Promise<{
    mode: 'premium' | 'library';
    playbackError?: string | null;
    profile?: { id: string; displayName?: string; avatarUrl?: string; followers?: number; product?: string };
    likes: Track[];
    playlists: Array<{ title: string; description?: string; coverUrl?: string; tracks: Track[] }>;
    savedAlbums?: Array<{ title: string; description?: string; coverUrl?: string; tracks: Track[] }>;
  } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('start_spotify_pkce_auth');
      } catch (err) {
        log.warn('Tauri start_spotify_pkce_auth failed:', err);
        throw err;
      }
    }
    return null;
  }

export async function spotifySonoraStatus(): Promise<{ connected: boolean; mode: string; username?: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('spotify_sonora_status');
      } catch (err) {
        log.warn('Tauri spotify_sonora_status error:', err);
        return null;
      }
    }
    return null;
  }

export async function spotifySonoraRestore(): Promise<boolean> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<boolean>('spotify_sonora_restore');
      } catch (err) {
        log.warn('Tauri spotify_sonora_restore error:', err);
        return false;
      }
    }
    return false;
  }

export async function spotifySonoraLogin(): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('spotify_sonora_login');
      } catch (err) {
        log.warn('Tauri spotify_sonora_login error:', err);
        throw err;
      }
    }
    return null;
  }

export async function spotifySonoraLogout(): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('spotify_sonora_logout');
      } catch (err) {
        log.warn('Tauri spotify_sonora_logout error:', err);
      }
    }
  }

export async function spotifySonoraSearch(query: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('spotify_sonora_search', { query });
      } catch (err) {
        log.warn('Tauri spotify_sonora_search error:', err);
        return [];
      }
    }
    return [];
  }

export async function spotifySonoraSavedTracks(): Promise<Track[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track[]>('spotify_sonora_saved_tracks');
      } catch (err) {
        log.warn('Tauri spotify_sonora_saved_tracks error:', err);
        return [];
      }
    }
    return [];
  }

/** Spotify token-refresh result (token fields vary by grant path). */
export interface SpotifyTokenRefreshResult {
  ok?: boolean;
  kind?: string;
  token?: string;
  error?: string;
  access_token?: string;
  accessToken?: string;
  refresh_token?: string;
  refreshToken?: string;
  expires_in?: number | string;
}

export interface SpotifyHomeItem {
  kind: 'playlist' | 'album' | 'artist' | 'page';
  id: string;
  title: string;
  subtitle: string;
  coverUrl?: string | null;
}

export interface SpotifyHomeSection {
  title: string;
  items: SpotifyHomeItem[];
}

export interface SpotifyHomeFeed {
  recent: SpotifyHomeItem[];
  sections: SpotifyHomeSection[];
}

export async function spotifySonoraHome(): Promise<SpotifyHomeFeed> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<SpotifyHomeFeed>('spotify_sonora_home');
}

export async function spotifySonoraHomePage(pageId: string): Promise<SpotifyHomeSection[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<SpotifyHomeSection[]>('spotify_sonora_home_page', { pageId });
}

export async function spotifySonoraPlaylistTracks(playlistId: string): Promise<Track[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<Track[]>('spotify_sonora_playlist_tracks', { playlistId });
}

export interface SpotifyPublicPlaylist {
  id: string;
  title: string;
  coverUrl?: string | null;
}

export interface SpotifyUserProfile extends SpotifyContributor {
  followers: number | null;
  following: number | null;
  playlists: SpotifyPublicPlaylist[];
}

export async function spotifySonoraUserProfile(userId: string): Promise<SpotifyUserProfile> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<SpotifyUserProfile>('spotify_sonora_user_profile', { userId });
}

export async function spotifySonoraPlaylistDetail(playlistId: string): Promise<{
  title: string;
  coverUrl?: string | null;
  tracks: Track[];
}> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('spotify_sonora_playlist_detail', { playlistId });
}

export async function spotifySonoraAlbumTracks(albumId: string): Promise<Track[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<Track[]>('spotify_sonora_album_tracks', { albumId });
}

/** Native Premium audio. A failed start lets the caller use the normal source ladder. */
export async function spotifyNativePlay(trackId: string, volume: number): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('spotify_native_play', { trackId, volume });
}

export async function spotifyNativeControl(action: 'pause' | 'resume' | 'stop' | 'seek' | 'volume', value?: number): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('spotify_native_control', {
    action,
    position: action === 'seek' ? value ?? 0 : null,
    volume: action === 'volume' ? value ?? 0 : null,
  });
}

export async function refreshSpotifyToken(clientId: string, refreshToken: string): Promise<SpotifyTokenRefreshResult | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<SpotifyTokenRefreshResult>('refresh_spotify_token', {
          clientId,
          refreshToken,
        });
      } catch (err) {
        log.warn('Tauri refresh_spotify_token failed:', err);
      }
    }
    return null;
  }

export async function getSpotifyWebToken(): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string | null>('get_spotify_web_token');
      } catch (err) {
        log.warn('Tauri get_spotify_web_token error:', err);
      }
    }
    return null;
  }

export async function getSpotifyAccessToken(): Promise<{ ok: boolean; kind: string; token?: string; error?: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ ok: boolean; kind: string; token?: string; error?: string }>('get_spotify_access_token');
      } catch (err) {
        log.warn('Tauri get_spotify_access_token error:', err);
      }
    }
    return null;
  }

export async function getSpotifyPlaybackStatus(): Promise<{ available: boolean; mode: string; reason: string; needs_premium: boolean } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ available: boolean; mode: string; reason: string; needs_premium: boolean }>('get_spotify_playback_status');
      } catch { return null; }
    }
    return null;
  }

export async function fetchSpotifyArtist(artistId: string): Promise<ArtistPageData | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<ArtistPageData>('fetch_spotify_artist', { artistId });
      } catch (err) {
        log.warn('Tauri fetch_spotify_artist error:', err);
      }
    }
    return null;
  }
