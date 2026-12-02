/** Deezer & generic HTTP proxy — split out of utils/tauriBackend.ts. */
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

export async function fetchDeezerApi<T = any>(endpoint: string): Promise<T | null> {
    // R2 hardening: relative Deezer endpoints only (mirrors the Rust guard).
    // All legit callers pass paths like `/search/...` or `/chart/...`.
    const ep = (endpoint || '').trim();
    const lower = ep.toLowerCase();
    if (!ep || ep.length > 500 || lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('//') || ep.includes('@') || ep.includes('..')) {
      // Console hygiene: say WHY it was refused — an absolute URL here means
      // a caller is leaking an untrusted/external URL into the proxy path.
      const reason = !ep ? 'empty' : ep.length > 500 ? 'too-long' : lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('//') ? 'absolute-url' : ep.includes('@') ? 'contains-@' : 'contains-dotdot';
      log.warn('Refused non-relative deezer endpoint', { reason, endpoint });
      return null;
    }
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<T>('fetch_deezer_api', { endpoint: ep });
      } catch (err) {
        log.warn('Tauri fetch_deezer_api error:', err);
      }
    } else {
      try {
        const url = `https://api.deezer.com/${ep.replace(/^\//, '')}`;
        const res = await fetch(url);
        if (res.ok) return await res.json();
      } catch (err) {
        log.warn('Web fetch_deezer_api fallback error:', err);
      }
    }
    return null;
  }

export async function proxyHttpJson<T = any>(_url: string): Promise<T | null> {
    // R2: removed — `proxy_http_json` was an open HTTP proxy with zero
    // call sites. Kept as a deprecated stub so existing imports keep
    // compiling; always resolves null (same as a failed fetch).
    log.warn('proxyHttpJson is removed (R2); returning null without network call');
    return null;
  }

  // Kept for grep visibility: the Tauri command `proxy_http_json` no longer exists.
