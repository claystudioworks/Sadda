/**
 * Lyrics entry point (legacy path).
 *
 * This module used to carry its own LRC parser + direct Lrclib/Genius chain.
 * It now delegates to the Sonora-architecture engine in
 * `src/services/lyrics/*` (`LyricsStore` + providers + `rank`/`reshape`),
 * keeping the historical `LyricsPlugin` / `LyricsResult` API so existing
 * callers (Tauri web fallback, queue/player) keep working unchanged.
 */
import {
  createProviders,
  fetchRankedLyrics,
  hitToLegacy,
  rank,
  reshape,
} from '../lyrics/index';
import type { LyricsHit } from '../lyrics/index';

export interface LyricLineLite {
  time: number;
  text: string;
  /** Highlight-window close (Sonora `LyricsLine.end`). */
  end?: number;
  /** Background/echo lane text — joined `secondary` lanes. */
  secondary?: string;
  words?: Array<{ start: number; end: number; text: string }>;
}

export interface LyricsResult {
  plainLyrics?: string;
  syncedLyrics?: Array<LyricLineLite>;
  instrumental?: boolean;
  /** NetEase `作词/作曲` / Musixmatch `Writer(s):` passthrough. */
  writers?: string[];
  /** Winning provider (`LyricsHit.source`). */
  source?: string;
}

export class LyricsPlugin {
  static async fetchLyrics(trackName: string, artistName: string, durationSec?: number): Promise<LyricsResult> {
    return fetchRankedLyrics(trackName, artistName, durationSec);
  }

  /** Ranked multi-provider fetch with the full store semantics available. */
  static async fetchRanked(
    trackName: string,
    artistName: string,
    durationSec?: number,
    album?: string,
  ): Promise<{ ranked: LyricsHit[]; best: LyricsResult }> {
    const query = { title: trackName, artist: artistName, album, duration: durationSec ?? 0 };
    const batches = await Promise.allSettled(
      createProviders().map(async (provider) => {
        try {
          return await provider.search(query);
        } catch {
          return [] as LyricsHit[];
        }
      }),
    );
    let hits: LyricsHit[] = [];
    for (const result of batches) {
      if (result.status === 'fulfilled') hits = hits.concat(result.value);
    }
    const ranked = rank(query, hits);
    reshape(ranked);
    return { ranked, best: hitToLegacy(ranked[0]) };
  }

  static async fetchGeniusLyrics(trackName: string, artistName: string): Promise<string | undefined> {
    const { GeniusProvider } = await import('../lyrics/providers/genius');
    const hits = await new GeniusProvider().search({
      title: trackName,
      artist: artistName,
      duration: 0,
    });
    const first = hits[0];
    return first && first.lyrics.kind === 'plain' ? first.lyrics.text : undefined;
  }
}
