/**
 * Catalogue helpers — 1:1 port of Sonora
 * `crates/music/src/lyrics/catalog.rs`.
 */
import type { Lyrics, LyricsHit, LyricsQuery } from './types';
import { matched, score } from './rank';

export const CATALOG_TRUST = 25;
export const CANDIDATES = 3;

export interface CatalogTrack {
  id?: string;
  name: string;
  artists: string;
  album: string;
  /** seconds */
  duration: number;
}

export function catalogHit(source: string, query: LyricsQuery, lyrics: Lyrics): LyricsHit {
  return {
    source,
    trust: CATALOG_TRUST,
    lyrics,
    instrumental: false,
    title: query.title,
    artist: query.artist,
    album: query.album,
    duration: query.duration !== 0 ? query.duration : undefined,
    writers: [],
  };
}
