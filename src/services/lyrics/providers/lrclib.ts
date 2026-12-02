/**
 * LrcLib provider — 1:1 port of Sonora `crates/music/src/lrclib/mod.rs`.
 *
 * Single catalogue search (`track_name` + `artist_name`); per-hit preference
 * `lyricsfile` → `synced` → `plain`; a bare `instrumental` flag becomes an
 * empty sheet (the state machine renders the instrumental state).
 */
import type { Lyrics, LyricsHit, LyricsQuery } from '../types';
import { parse } from '../lrc';
import { romanizePlain } from '../romanize';
import { parseLyricsfile } from './lyricsfile';
import type { LyricsProvider } from './types';
import { SONORA_AGENT } from './types';

export const LRCLIB_SOURCE = 'LrcLib';
const ENDPOINT = 'https://lrclib.net/api/search';

interface Found {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  plainLyrics?: string;
  syncedLyrics?: string;
  instrumental?: boolean;
  lyricsfile?: string;
}

export class LrcLibProvider implements LyricsProvider {
  readonly name = LRCLIB_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const params = new URLSearchParams({
      track_name: query.title,
      artist_name: query.artist,
    });
    const res = await fetch(`${ENDPOINT}?${params}`, {
      headers: { 'User-Agent': SONORA_AGENT },
    });
    if (!res.ok) throw new Error(`lrclib answered with status ${res.status}`);
    const found = (await res.json()) as Found[];
    const hits: LyricsHit[] = [];
    for (const item of found) {
      const hit = toHit(item);
      if (hit) hits.push(hit);
    }
    return hits;
  }
}

function toHit(found: Found): LyricsHit | undefined {
  const filed = found.lyricsfile ? parseLyricsfile(found.lyricsfile) : undefined;
  const synced = filed && filed.length > 0
    ? { kind: 'synced', lines: filed } as Lyrics
    : (() => {
      const parsed = found.syncedLyrics ? parse(found.syncedLyrics) : [];
      return parsed.length > 0 ? ({ kind: 'synced', lines: parsed } as Lyrics) : undefined;
    })();
  const plain = found.plainLyrics?.trim()
    ? {
      kind: 'plain',
      text: found.plainLyrics.trim(),
      romanized: romanizePlain(found.plainLyrics.trim()),
    } as Lyrics
    : undefined;
  const lyrics = synced ?? plain;
  if (lyrics) {
    return {
      source: LRCLIB_SOURCE,
      trust: 0,
      lyrics,
      instrumental: !!found.instrumental,
      title: found.trackName ?? '',
      artist: found.artistName ?? '',
      album: found.albumName && found.albumName.length > 0 ? found.albumName : undefined,
      duration: found.duration !== undefined && Number.isFinite(found.duration) && found.duration > 0
        ? found.duration
        : undefined,
      writers: [],
    };
  }
  if (found.instrumental) {
    return {
      source: LRCLIB_SOURCE,
      trust: 0,
      lyrics: { kind: 'plain', text: '' },
      instrumental: true,
      title: found.trackName ?? '',
      artist: found.artistName ?? '',
      album: found.albumName && found.albumName.length > 0 ? found.albumName : undefined,
      duration: found.duration !== undefined && Number.isFinite(found.duration) && found.duration > 0
        ? found.duration
        : undefined,
      writers: [],
    };
  }
  return undefined;
}
