/**
 * Lyrics models — 1:1 port of Sonora `crates/music/src/models.rs`
 * (Lyrics / LyricsLine / LyricsLane / LyricsWord / LyricsHit / LyricsQuery /
 * Voice / WritingSystem / RomanizedText) plus `crates/music/src/lyrics/mod.rs`
 * helpers that live on the types (`synced`, `worded`, `isEmpty`, `span`,
 * `sungEnd`).
 *
 * Units: Sonora uses `std::time::Duration`; here seconds-as-float, mirroring
 * the existing Sadda `LyricLineLite` (`time`/`end` in seconds) so current
 * callers keep working. Use the `sec()` / `ms()` helpers when porting Rust
 * `Duration::from_*` call sites.
 */

/** Provider that reads a local file's own tags (never cached). */
export const LOCAL = 'Local';

export type Voice = 'lead' | 'counter';

export type WritingSystem =
  | 'japanese'
  | 'chinese'
  | 'korean'
  | 'cyrillic'
  | 'greek'
  | 'arabic'
  | 'other';

export const ALL_WRITING_SYSTEMS: WritingSystem[] = [
  'japanese',
  'chinese',
  'korean',
  'cyrillic',
  'greek',
  'arabic',
  'other',
];

export interface RomanizedText {
  text: string;
  writingSystem: WritingSystem;
}

export interface LyricsWord {
  /** seconds */
  start: number;
  /** seconds */
  end: number;
  text: string;
}

export interface LyricsLane {
  /** seconds */
  start: number;
  /** seconds, undefined = open */
  end?: number;
  text: string;
  romanized?: RomanizedText;
  words?: LyricsWord[];
}

export interface LyricsLine {
  /** seconds */
  start: number;
  /** seconds, undefined = open (closed at next line by `close()`) */
  end?: number;
  text: string;
  romanized?: RomanizedText;
  words?: LyricsWord[];
  secondary: LyricsLane[];
  voice: Voice;
}

export type Lyrics =
  | { kind: 'plain'; text: string; romanized?: RomanizedText }
  | { kind: 'synced'; lines: LyricsLine[] };

export function lyricsWorded(lyrics: Lyrics): boolean {
  if (lyrics.kind !== 'synced') return false;
  return lyrics.lines.some(lineWorded);
}

export function lyricsEmpty(lyrics: Lyrics): boolean {
  return lyrics.kind === 'plain'
    ? lyrics.text.trim().length === 0
    : lyrics.lines.length === 0;
}

/** Latest sung moment (`Lyrics::span`): max over line ends / starts. */
export function lyricsSpan(lyrics: Lyrics): number | undefined {
  if (lyrics.kind !== 'synced' || lyrics.lines.length === 0) return undefined;
  let max = -Infinity;
  for (const line of lyrics.lines) {
    const at = line.end ?? line.start;
    if (at > max) max = at;
  }
  return max === -Infinity ? undefined : max;
}

export function lineWorded(line: LyricsLine): boolean {
  if (line.words && line.words.length > 0) return true;
  return line.secondary.some((lane) => lane.words && lane.words.length > 0);
}

export interface TrackKey {
  provider: string;
  id: string;
}

export interface LyricsQuery {
  title: string;
  artist: string;
  album?: string;
  /** seconds; 0 = unknown */
  duration: number;
  track?: TrackKey;
}

export interface LyricsHit {
  source: string;
  trust: number;
  lyrics: Lyrics;
  instrumental: boolean;
  title: string;
  artist: string;
  album?: string;
  /** seconds */
  duration?: number;
  writers: string[];
}
