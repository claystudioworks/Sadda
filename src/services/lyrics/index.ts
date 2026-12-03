/**
 * Lyrics engine — Sonora architecture port (`crates/music/src/lyrics/*` +
 * `crates/state/src/lyrics.rs`).
 *
 * Module map (Sonora → here):
 * - `models.rs` → `types.ts`
 * - `lyrics/mod.rs` (rank/reshape/active) → `rank.ts`
 * - `lyrics/lrc.rs` → `lrc.ts`
 * - `lyrics/sheet.rs` → `sheet.ts`
 * - `lyrics/shape.rs` → `shape.ts`
 * - `lyrics/ttml.rs` → `ttml.ts`
 * - `lyrics/catalog.rs` → `catalog.ts`
 * - `lyrics/romanize.rs` + `lyrics/japanese.rs` → `romanize.ts` + `japanese.ts`
 * - `lrclib` / `netease` / `kugou` / `musixmatch` / `binimum` (Apple) /
 *   `local` / `spotify` / `youtube` lyrics providers → `providers/*`
 *   (+ `genius.ts`, the Sadda plain-lyrics extension as a provider)
 * - `state::Lyrics` → `store.ts` (`LyricsStore`)
 */
import type { LyricsHit, LyricsQuery } from './types';
import { LyricsStore } from './store';
import { readLyricsProvider } from './providerQuery';
import { rank, reshape } from './rank';
import { LrcLibProvider } from './providers/lrclib';
import { NetEaseProvider } from './providers/netease';
import { KugouProvider } from './providers/kugou';
import { MusixmatchProvider } from './providers/musixmatch';
import { AppleMusicProvider } from './providers/apple';
import { GeniusProvider } from './providers/genius';
import { LocalLyricsProvider } from './providers/local';
import { SpotifyLyricsProvider, YouTubeLyricsProvider } from './providers/streaming';

export * from './types';
export { rank, reshape };
export { parse as parseLrc, normalize as normalizeLrc, stampOf } from './lrc';
export { activeLine, activeWord } from './rank';
export { LyricsStore, queryFor, defaultEnabledProviders } from './store';
export type { LyricsState, StoreTrack } from './store';

export function createProviders(): [
  LocalLyricsProvider,
  SpotifyLyricsProvider,
  YouTubeLyricsProvider,
  AppleMusicProvider,
  MusixmatchProvider,
  LrcLibProvider,
  KugouProvider,
  NetEaseProvider,
  GeniusProvider,
] {
  // Sonora `main.rs` provider order: local, spotify, youtube, apple,
  // musixmatch, lrclib, kugou, netease (+ Sadda Genius last).
  return [
    new LocalLyricsProvider(),
    new SpotifyLyricsProvider(),
    new YouTubeLyricsProvider(),
    new AppleMusicProvider(),
    new MusixmatchProvider(),
    new LrcLibProvider(),
    new KugouProvider(),
    new NetEaseProvider(),
    new GeniusProvider(),
  ];
}

let shared: LyricsStore | undefined;

/** Process-wide store (Sonora `Sonora::global(cx).lyrics`). */
export function sharedLyricsStore(): LyricsStore {
  if (!shared) shared = new LyricsStore({ providers: createProviders(), readProvider: readLyricsProvider });
  return shared;
}

/** Legacy lite line (pre-existing Sadda shape across player + queue). */
export interface LegacyLyricLine {
  time: number;
  text: string;
  end?: number;
  secondary?: string;
  words?: Array<{ start: number; end: number; text: string }>;
}

export interface LegacyLyricsResult {
  plainLyrics?: string;
  syncedLyrics?: LegacyLyricLine[];
  instrumental?: boolean;
  writers?: string[];
  source?: string;
}

/** New hit → legacy shape (secondary lanes join to one lane). */
export function hitToLegacy(hit: LyricsHit | undefined): LegacyLyricsResult {
  if (!hit) return {};
  if (hit.lyrics.kind === 'plain') {
    return {
      plainLyrics: hit.lyrics.text.trim() ? hit.lyrics.text : undefined,
      instrumental: hit.instrumental,
      writers: hit.writers,
      source: hit.source,
    };
  }
  return {
    syncedLyrics: hit.lyrics.lines.map((l) => ({
      time: l.start,
      text: l.text,
      end: l.end,
      secondary: l.secondary.length > 0
        ? l.secondary.map((s) => s.text).join(' ')
        : undefined,
      words: l.words,
    })),
    instrumental: hit.instrumental,
    writers: hit.writers,
    source: hit.source,
  };
}

/** One-shot ranked fetch for non-reactive callers (web fallback path). */
export async function fetchRankedLyrics(
  trackName: string,
  artistName: string,
  durationSec?: number,
  album?: string,
): Promise<LegacyLyricsResult> {
  const query: LyricsQuery = {
    title: trackName,
    artist: artistName,
    album,
    duration: durationSec ?? 0,
  };
  const batches = await Promise.allSettled(
    createProviders().map(async (provider) => {
      try {
        return await readLyricsProvider(provider, query);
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
  return hitToLegacy(ranked[0]);
}
