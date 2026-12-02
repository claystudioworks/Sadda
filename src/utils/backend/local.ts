/** Local files & Subsonic — split out of utils/tauriBackend.ts. */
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

export async function scanLocalMusicFolder(folderPath: string): Promise<Track[]> {
    log.info('scanLocalMusicFolder:', folderPath);
    if (isTauriEnvironment()) {
      log.debug('scanLocalMusicFolder: Tauri path');
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const tracks = await invoke<Track[]>('scan_local_music_folder', { folderPath });
        log.info('scanLocalMusicFolder: found tracks', tracks.length);
        return tracks;
      } catch (err) {
        log.warn('Tauri scan_local_music_folder error:', err);
      }
    }
    log.debug('scanLocalMusicFolder: web fallback (empty)');
    return [];
  }

export async function pickMusicFolder(): Promise<string | null> {
    if (isTauriEnvironment()) {
      log.debug('pickMusicFolder: Tauri path');
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({
          directory: true,
          multiple: false,
          title: 'Select Music Directory',
        });
        if (typeof selected === 'string') return selected;
      } catch (err) {
        log.warn('Tauri pickMusicFolder error:', err);
      }
    }
    log.debug('pickMusicFolder: web fallback (null)');
    return null;
  }

export async function getStartupAudioFiles(): Promise<string[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string[]>('get_startup_audio_files');
      } catch { return []; }
    }
    return [];
  }

export async function subsonicTest(server: string, user: string, pass: string): Promise<boolean> {
    if (!isTauriEnvironment()) return false;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<boolean>('subsonic_test', { server, user, pass });
    } catch { return false; }
  }

export async function subsonicArtists(): Promise<SearchArtist[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<SearchArtist[]>('subsonic_artists');
    } catch { return []; }
  }

export async function subsonicArtistAlbums(artistId: string): Promise<SearchAlbum[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<SearchAlbum[]>('subsonic_artist_albums', { artistId });
    } catch { return []; }
  }

export async function subsonicAlbumTracks(albumId: string): Promise<Track[]> {
    if (!isTauriEnvironment()) return [];
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<Track[]>('subsonic_album_tracks', { albumId });
    } catch { return []; }
  }
