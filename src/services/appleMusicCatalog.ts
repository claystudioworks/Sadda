/** Read-only Apple Music catalog bridge. Requests stay in Tauri's Rust process. */
import type { Track } from '../types';
import { isTauriEnvironment } from '../utils/tauriBackend';

export type AppleResource = 'albums' | 'artists' | 'songs' | 'music-videos';
export type AppleSearchResource = AppleResource | 'playlists';
export const APPLE_RELATIONSHIPS = {
  albums: ['artists', 'genres', 'library', 'record-labels', 'tracks'],
  artists: ['albums', 'genres', 'music-videos', 'playlists', 'station'],
  songs: ['albums', 'artists', 'composers', 'genres', 'library', 'music-videos', 'station'],
  'music-videos': ['albums', 'artists', 'genres', 'library', 'songs'],
} as const;
export const APPLE_VIEWS = {
  albums: ['appears-on', 'other-versions', 'related-albums', 'related-videos'],
  artists: ['appears-on-albums', 'compilation-albums', 'featured-albums', 'featured-music-videos', 'featured-playlists', 'full-albums', 'latest-release', 'live-albums', 'similar-artists', 'singles', 'top-music-videos', 'top-songs'],
  'music-videos': ['more-by-artist', 'more-in-genre'],
} as const;
export type AppleRelationship<R extends AppleResource> = (typeof APPLE_RELATIONSHIPS)[R][number];
export type AppleView<R extends keyof typeof APPLE_VIEWS> = (typeof APPLE_VIEWS)[R][number];
export type AppleQueryValue = string | number | boolean | readonly (string | number)[];
export type AppleQuery = Record<string, AppleQueryValue | Record<string, AppleQueryValue | Record<string, AppleQueryValue>> | undefined>;

/** Defaults used by sync-fm's Suggestions endpoint for the web catalog. */
export const APPLE_SUGGESTIONS_DEFAULTS: AppleQuery = {
  types: ['activities', 'albums', 'artists', 'editorial-items', 'music-movies', 'music-videos', 'playlists', 'record-labels', 'songs', 'stations', 'tv-episodes'],
  with: ['naturalLanguage'],
  platform: 'web',
  l: 'en-US',
  limit: { 'results:terms': 5, 'results:topResults': 10 },
  art: { url: 'f' },
  fields: {
    albums: ['artistName', 'artwork', 'contentRating', 'name', 'playParams', 'url'],
    artists: ['url', 'name', 'artwork'],
  },
  format: { resources: 'map' },
  omit: { resource: 'autos' },
  kinds: ['terms', 'topResults'],
};

export interface AppleCatalogResponse<T = Record<string, unknown>> {
  data: T[];
  next?: string;
  meta?: Record<string, unknown>;
}

export interface AppleCatalogItem {
  id: string;
  type: string;
  href?: string;
  attributes?: {
    name?: string;
    artistName?: string;
    albumName?: string;
    artwork?: { url?: string };
    previews?: Array<{ url: string }>;
    durationInMillis?: number;
    [key: string]: unknown;
  };
  relationships?: Record<string, AppleCatalogResponse<AppleCatalogItem>>;
  views?: Record<string, AppleCatalogResponse<AppleCatalogItem>>;
}

export interface AppleSearchResponse {
  results?: Partial<Record<AppleSearchResource, AppleCatalogResponse<AppleCatalogItem>>>;
}

export interface AppleTrackSearch {
  songs: Track[];
  albums: Array<{ id: string; name: string; artist: string; cover_url?: string; track_count?: number }>;
  playlists: Array<{ id: string; name: string; curator: string; cover_url?: string; track_count?: number }>;
  artists: Array<{ id: string; name: string; image_url?: string }>;
  music_videos: Array<{ id: string; name: string; artist: string; cover_url?: string }>;
}

export function appleArtwork(item?: AppleCatalogItem, size = 600): string {
  return item?.attributes?.artwork?.url?.replaceAll('{w}', String(size)).replaceAll('{h}', String(size)) || '';
}

export function appleSongTrack(item: AppleCatalogItem): Track {
  const attrs = item.attributes;
  const seconds = Math.floor((attrs?.durationInMillis || 0) / 1000);
  return {
    id: `apple_${item.id}`,
    t: attrs?.name || '',
    a: attrs?.artistName || 'Unknown Artist',
    album: attrs?.albumName,
    d: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    durationSec: seconds || undefined,
    coverUrl: appleArtwork(item),
    audioUrl: attrs?.previews?.[0]?.url,
    isrc: typeof attrs?.isrc === 'string' ? attrs.isrc : undefined,
    albumId: item.relationships?.albums?.data?.[0]?.id ? `apple_album_${item.relationships.albums.data[0].id}` : undefined,
    artistId: item.relationships?.artists?.data?.[0]?.id ? `apple_artist_${item.relationships.artists.data[0].id}` : undefined,
  };
}

export function flattenAppleQuery(query: AppleQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [nested, item] of Object.entries(value)) {
        if (typeof item === 'object' && !Array.isArray(item)) {
          for (const [deep, deepValue] of Object.entries(item)) {
            out[`${key}[${nested}:${deep}]`] = Array.isArray(deepValue) ? deepValue.join(',') : String(deepValue);
          }
        } else {
          out[`${key}[${nested}]`] = Array.isArray(item) ? item.join(',') : String(item);
        }
      }
    } else {
      out[key] = Array.isArray(value) ? value.join(',') : String(value);
    }
  }
  return out;
}

async function catalog<T>(resource: AppleResource | 'search' | 'hints' | 'suggestions', options: {
  id?: string;
  relationship?: string;
  view?: string;
  query?: AppleQuery;
} = {}): Promise<T> {
  if (!isTauriEnvironment()) throw new Error('Apple Music catalog is available in the desktop app');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>('apple_catalog', {
    resource,
    id: options.id ?? null,
    relationship: options.relationship ?? null,
    view: options.view ?? null,
    query: flattenAppleQuery(options.query ?? {}),
  });
}

/** Mirrors the complete read-only endpoint families in sync-fm 0.0.6. */
export const AppleMusicCatalog = {
  verifyTokenValidity: async (): Promise<boolean> => {
    if (!isTauriEnvironment()) return false;
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<boolean>('apple_verify_token');
  },
  search: (term: string, options: AppleQuery = {}) =>
    catalog<AppleSearchResponse>('search', { query: { term, types: ['songs', 'albums', 'artists', 'playlists', 'music-videos'], ...options } }),
  hints: (term: string, options: AppleQuery = {}) =>
    catalog<{ results?: { terms?: string[] }; [key: string]: unknown }>('hints', { query: { term, ...options } }),
  suggestions: (term: string, options: AppleQuery = {}) =>
    catalog<{ results?: { suggestions?: Array<{ kind: string; searchTerm?: string; displayTerm?: string; source?: string; content?: AppleCatalogItem }> }; [key: string]: unknown }>('suggestions', {
      query: { ...APPLE_SUGGESTIONS_DEFAULTS, term, ...options },
    }),
  get: (resource: AppleResource, id: string, query: AppleQuery = {}) =>
    catalog<AppleCatalogResponse<AppleCatalogItem>>(resource, { id, query }),
  relationship: <R extends AppleResource>(resource: R, id: string, relationship: AppleRelationship<R>, query: AppleQuery = {}) =>
    catalog<AppleCatalogResponse<AppleCatalogItem>>(resource, { id, relationship, query }),
  view: <R extends keyof typeof APPLE_VIEWS>(resource: R, id: string, view: AppleView<R>, query: AppleQuery = {}) =>
    catalog<AppleCatalogResponse<AppleCatalogItem>>(resource, { id, view, query }),
  /** Sadda's converted track search includes playable 30-second previews. */
  tracks: async (term: string): Promise<AppleTrackSearch> => {
    if (!isTauriEnvironment()) return { songs: [], albums: [], playlists: [], artists: [], music_videos: [] };
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<AppleTrackSearch>('apple_search', { query: term });
  },
  albumTracks: async (id: string): Promise<Track[]> => {
    if (!isTauriEnvironment()) return [];
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<Track[]>('apple_album', { albumId: id });
  },
  playlistTracks: async (id: string): Promise<Track[]> => {
    if (!isTauriEnvironment()) return [];
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<Track[]>('apple_playlist', { playlistId: id });
  },
};
