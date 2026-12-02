/**
 * Apple Music provider — 1:1 port of Sonora `crates/music/src/binimum/mod.rs`.
 *
 * Catalogue search (worded sheets first) → TTML sheet parse. Trust 180:
 * word-by-word Apple sheets outrank everything except a local file.
 */
import type { LyricsHit, LyricsQuery } from '../types';
import { parseTtml } from '../ttml';
import type { LyricsProvider } from './types';
import { SONORA_AGENT } from './types';

export const APPLE_SOURCE = 'Apple Music';
const SEARCH = 'https://lyrics-api.binimum.org/';
export const APPLE_TRUST = 180;

interface Match {
  track_name?: string;
  artist_name?: string;
  album_name?: string;
  duration?: number;
  timing_type?: string;
  lyricsUrl?: string;
}

export class AppleMusicProvider implements LyricsProvider {
  readonly name = APPLE_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const found = await this.find(query);
    const ordered = [...found].sort((a, b) => Number(isWorded(b)) - Number(isWorded(a)));
    const best = ordered.find((m) => m.lyricsUrl);
    if (!best?.lyricsUrl) return [];
    if (!best.lyricsUrl.startsWith('https://')) {
      throw new Error('the apple lyrics catalogue offered an insecure sheet');
    }
    const sheet = parseTtml(await this.sheet(best.lyricsUrl));
    if (sheet.lyrics.kind === 'plain' ? !sheet.lyrics.text.trim() : sheet.lyrics.lines.length === 0) {
      return [];
    }
    return [{
      source: APPLE_SOURCE,
      trust: APPLE_TRUST,
      lyrics: sheet.lyrics,
      instrumental: false,
      title: best.track_name ?? '',
      artist: best.artist_name ?? '',
      album: best.album_name ? best.album_name : undefined,
      duration: best.duration && best.duration > 0 ? best.duration : undefined,
      writers: sheet.writers,
    }];
  }

  private async find(query: LyricsQuery): Promise<Match[]> {
    const params = new URLSearchParams({ track: query.title, artist: query.artist });
    if (query.album) params.set('album', query.album);
    if (query.duration !== 0) params.set('duration', String(Math.round(query.duration)));
    const res = await fetch(`${SEARCH}?${params}`, { headers: { 'User-Agent': SONORA_AGENT } });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`the apple lyrics catalogue answered with status ${res.status}`);
    const answer = (await res.json()) as { results?: Match[] };
    return answer.results ?? [];
  }

  private async sheet(url: string): Promise<string> {
    const res = await fetch(url, { headers: { 'User-Agent': SONORA_AGENT } });
    if (!res.ok) throw new Error(`the apple lyrics sheet answered with status ${res.status}`);
    return res.text();
  }
}

function isWorded(match: Match): boolean {
  return match.timing_type === 'word' || match.timing_type === 'syllable';
}
