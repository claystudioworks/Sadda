/** Unified search & correction — split out of utils/tauriBackend.ts. */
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

import { normalizeFuzzyCorrection, normalizeSectionedResponse } from './searchContract';

const log = createLogger('TauriBackend');

export async function searchTracks(query: string): Promise<Track[]> {
    if (isTauriEnvironment()) {
      log.debug('searchTracks: Tauri path', { query });
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        // Intercept YouTube and YouTube Music URLs
        if (query.includes('youtube.com') || query.includes('youtu.be')) {
          const ytTracks = await invoke<Track[]>('resolve_youtube_url', { query }).catch(() => null);
          if (ytTracks && ytTracks.length > 0) return ytTracks;
        }

        return await invoke<Track[]>('search_tracks', { query });
      } catch (err) {
        log.warn('Tauri search_tracks failed, falling back to Web API:', err);
      }
    }
    log.debug('searchTracks: web fallback', { query });
    return await ITunesMetadataPlugin.searchTracks(query);
  }

export async function searchUnified(
    query: string,
    history?: string[]
  ): Promise<UnifiedSearchSectionedResponse | null> {
    if (!isTauriEnvironment()) return null;
    log.debug('searchUnified: Tauri path', { query });
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<Record<string, unknown>>('search_unified', {
        query,
        history: history || null,
      });
      return normalizeSectionedResponse(raw);
    } catch (err) {
      log.warn('search_unified failed:', err);
      return null;
    }
  }

export async function fuzzyCorrectQuery(
    query: string,
    history?: string[]
  ): Promise<FuzzyCorrection | null> {
    if (!isTauriEnvironment()) return null;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<Record<string, unknown> | null>('fuzzy_correct_query', {
        query,
        history: history || null,
      });
      return normalizeFuzzyCorrection(raw);
    } catch (err) {
      log.warn('fuzzy_correct_query failed:', err);
      return null;
    }
  }

export async function rankAndSectionSearchResults(
    query: string,
    rawTracks: RawTrackInput[],
    artists: SearchArtist[],
    albums: SearchAlbum[],
    playlist?: unknown,
    history?: string[]
  ): Promise<UnifiedSearchSectionedResponse | null> {
    if (!isTauriEnvironment()) return null;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<UnifiedSearchSectionedResponse>('rank_and_section_search_results', {
        query,
        rawTracks,
        artists,
        albums,
        playlist: playlist || null,
        history: history || null,
      });
    } catch (err) {
      log.warn('rank_and_section_search_results failed:', err);
      return null;
    }
  }

export async function searchYouTubeMusicWeb(query: string, limit = 20): Promise<Track[]> {
    if (!isTauriEnvironment()) return [];
    log.debug('searchYouTubeMusicWeb: Tauri path', { query });
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const tracks = await invoke<Track[]>('search_youtube_music_web', { query });
      return (tracks || []).slice(0, limit);
    } catch (err) {
      log.warn('search_youtube_music_web failed:', err);
      return [];
    }
  }

export async function searchSpotify(query: string, searchType?: string): Promise<any> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('search_spotify', {
          query,
          searchType: searchType || null,
        });
      } catch (err) {
        log.warn('Tauri search_spotify error:', err);
      }
    }
    return { tracks: [], albums: [], artists: [], playlists: [] };
  }
