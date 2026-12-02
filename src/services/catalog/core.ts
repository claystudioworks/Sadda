/** Sadda catalog core — split out of services/catalogService.ts. */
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

// Configurable Catalog Backend Base URL (e.g. production Vercel URL or custom self-hosted instance)
export const DEFAULT_CATALOG_URL = '';
export const SEARCH_RESULT_LIMIT = 20;


export interface CatalogArtistDetails {
  name: string;
  bio: string;
  tags: string[];
  listeners?: string;
  playcount?: string;
  image: string;
  topTracks: Array<{ name: string; playcount?: string; image: string; previewUrl?: string; duration?: string }>;
  similar: Array<{ name: string; image: string }>;
}

export interface CatalogAlbumItem {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  releaseDate?: string;
  trackCount?: number;
  playcount?: string;
}

export interface CatalogAlbumDetails {
  name: string;
  artist: string;
  coverUrl: string;
  releaseDate?: string;
  playcount?: string;
  summary?: string;
  tracks: Array<{
    name: string;
    artist: string;
    duration?: string;
    previewUrl?: string;
  }>;
}

export interface CatalogChartData {
  topArtists: Array<{ name: string; listeners: string; image: string }>;
  topTracks: Array<{ name: string; artist: string; playcount: string; image: string; previewUrl?: string }>;
  topAlbums: Array<{ name: string; artist: string; image: string }>;
  topTags: Array<{ name: string; count: string }>;
}

/** Minimal Deezer API track/album/artist shape (search/album/track endpoints). */
export interface DeezerApiTrack {
  id?: number | string;
  /** Present on /track/{id} and /album/{id}/tracks, not on /search. */
  isrc?: string;
  title?: string;
  name?: string;
  duration?: string | number;
  rank?: number;
  cover?: string;
  cover_small?: string;
  cover_medium?: string;
  cover_big?: string;
  cover_xl?: string;
  release_date?: string;
  nb_tracks?: number;
  nb_fan?: number;
  record_type?: string;
  picture?: string;
  picture_small?: string;
  picture_medium?: string;
  picture_big?: string;
  picture_xl?: string;
  preview?: string;
  playcount?: string | number;
  artist?: { id?: number | string; name?: string; picture?: string; picture_small?: string; picture_medium?: string; picture_big?: string; picture_xl?: string };
  album?: {
    id?: number | string;
    title?: string;
    cover?: string;
    cover_small?: string;
    cover_medium?: string;
    cover_big?: string;
    cover_xl?: string;
    release_date?: string;
    record_type?: string;
    nb_tracks?: number;
  };
}

/** Last.fm image entry (`#text` URL + size tag). */
export interface LastFmImage {
  '#text'?: string;
  size?: string;
}

export function normalizeSearchKey(value: string | undefined | null): string {
  return (value || '').trim().toLowerCase();
}

/**
 * Fetch Deezer API with automatic native Rust proxy in Tauri (bypassing CORS completely)
 * or Web fetch in browser preview.
 */
export async function fetchDeezerApiSafe<T = any>(endpoint: string): Promise<T | null> {
  return await TauriBackendService.fetchDeezerApi<T>(endpoint);
}

/** Bounded fetch: native fetch has no timeout, and a stalled upstream
 * (Last.fm / Deezer / iTunes) would leave pages spinning forever.
 * Returns null on timeout so allSettled-style fan-outs always settle. */
export function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
  ms = 12000,
  // Perf F6: link an external AbortSignal (e.g. from dataCache/useCachedData)
  // so navigation-away cancels the request instead of wasting the bytes.
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  const link = () => {
    try {
      controller.abort();
    } catch {
      /* noop */
    }
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(id);
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    externalSignal.addEventListener('abort', link, { once: true });
  }
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(id);
    externalSignal?.removeEventListener('abort', link);
  });
}

export function withTimeout<T>(promise: Promise<T>, ms = 12000): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  const wrapped = promise.then(
    (v) => {
      if (timer) clearTimeout(timer);
      return v as T | null;
    },
    (err) => {
      if (timer) clearTimeout(timer);
      throw err;
    }
  );
  // Clear the timer whichever leg wins so a settled race never leaks it.
  return Promise.race([wrapped, timeout])
    .then(
      (v) => {
        if (timer) clearTimeout(timer);
        return v;
      },
      () => {
        if (timer) clearTimeout(timer);
        return null;
      }
    ) as Promise<T | null>;
}

export function getCatalogBaseUrl(): string {
  try {
    const saved = localStorage.getItem('sadda_catalog_backend_url');
    if (saved) return saved.replace(/\/$/, '');
  } catch (e) { log.warn('Reading catalog_backend_url from localStorage failed', e); }
  return DEFAULT_CATALOG_URL;
}

export function setCatalogBaseUrl(url: string): void {
  try {
    localStorage.setItem('sadda_catalog_backend_url', url.trim().replace(/\/$/, ''));
  } catch (e) { log.warn('Writing catalog_backend_url to localStorage failed', e); }
}

export async function checkCatalogBackendHealth(): Promise<{ online: boolean; mode: 'backend' | 'standalone' }> {
  const baseUrl = getCatalogBaseUrl();
  if (!baseUrl) {
    return { online: false, mode: 'standalone' };
  }
  log.info('Checking Catalog backend health', { baseUrl });
  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    clearTimeout(id);
    if (res.ok) { log.info('Catalog backend online via /api/health'); return { online: true, mode: 'backend' }; }
    log.warn('/api/health responded non-ok', { status: res.status });
  } catch (e) { log.warn('/api/health check failed', e); }

  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${baseUrl}/api/lastfm/proxy?method=chart.getTopArtists&limit=1`, { signal: controller.signal });
    clearTimeout(id);
    if (res.ok) { log.info('Catalog backend online via lastfm proxy'); return { online: true, mode: 'backend' }; }
    log.warn('Lastfm proxy responded non-ok', { status: res.status });
  } catch (e) { log.warn('Lastfm proxy check failed', e); }

  log.info('Catalog backend unreachable; using standalone mode');
  return { online: false, mode: 'standalone' };
}

/**
 * Clean HTML tags and boilerplate from text
 */
export function cleanText(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/<[^>]*>/g, '').trim();
  const boilerplate = [
    'read more on last.fm',
    'user-contributed text is available under the creative commons by-sa license',
    'additional terms may apply',
  ];
  for (const phrase of boilerplate) {
    const regex = new RegExp(`\\s*${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.\\s]*`, 'gi');
    text = text.replace(regex, ' ').trim();
  }
  return text;
}

/**
 * Robust normalizer for Last.fm image URLs to prevent SSL failures on legacy Akamai domains
 */
export function normalizeLastFmImageUrl(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim();
  if (
    !trimmed ||
    trimmed.includes('2a96cbd8b46e442fc41c2b86b821562f') ||
    trimmed.includes('b588c9d50d5655ae1698ba0e6a3e7d9a') ||
    trimmed.includes('4128a6eb29f94943c9d206c08e625904') ||
    trimmed.includes('c6f59c1e5e7240a4c0d427abd71f3dbb') ||
    trimmed.includes('818148bf682d429dc215c1705ee27b96') ||
    trimmed.includes('unsplash') ||
    trimmed.includes('placeholder') ||
    trimmed.includes('default_avatar') ||
    trimmed.includes('default-artist') ||
    trimmed.includes('default-cover')
  ) {
    return '';
  }

  // Rewrite legacy Last.fm Akamai/HTTP domains to Fastly CDN HTTPS
  trimmed = trimmed.replace(
    /^https?:\/\/(?:img2-ak\.lst\.fm|userserve-ak\.last\.fm|images\.last\.fm|img\.last\.fm|lastfm\.freetls\.fastly\.net|lastfm-img\.freetls\.fastly\.net)/i,
    'https://lastfm-img.freetls.fastly.net'
  );

  if (trimmed.startsWith('/i/u/')) {
    trimmed = `https://lastfm-img.freetls.fastly.net${trimmed}`;
  }

  trimmed = trimmed.replace(/^http:\/\//i, 'https://');
  trimmed = trimmed.replace(/\/u\/(?:34s|64s|174s|300x300|avatar170s)\//i, '/u/600x600/');

  return trimmed;
}

/**
 * Helper to extract and upscale high-resolution image URLs from Last.fm image arrays
 */
export function extractLastFmImage(images: unknown): string {
  if (!Array.isArray(images) || images.length === 0) return '';
  for (let i = images.length - 1; i >= 0; i--) {
    const raw = images[i]?.['#text'];
    const normalized = normalizeLastFmImageUrl(raw);
    if (normalized) return normalized;
  }
  return '';
}

/**
 * Scrobble track to Catalog
 */
export async function scrobbleToCatalog(
  track: { title: string; artist: string; album?: string; durationMs?: number },
  listenType: 'playing_now' | 'single' = 'playing_now'
): Promise<boolean> {
  const authToken = localStorage.getItem('sadda_catalog_auth_token');
  if (!authToken) return false;

  try {
    const res = await fetchWithTimeout(`${getCatalogBaseUrl()}/api/scrobble`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Token ${authToken}`
      },
      body: JSON.stringify({
        listen_type: listenType,
        payload: [{
          listened_at: Math.floor(Date.now() / 1000),
          track_metadata: {
            artist: track.artist,
            track: track.title,
            album: track.album || '',
            durationMs: track.durationMs || 0
          }
        }]
      })
    }, 12000);
    return res.ok;
  } catch (e) {
    return false;
  }
}
