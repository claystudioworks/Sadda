/**
 * Ranking + selection — 1:1 port of Sonora `crates/music/src/lyrics/mod.rs`.
 *
 * `rank` / `reshape` / `eligible` / `instrumental` / `score` / `active` /
 * `activeWord` / `undecorated`, with the exact Sonora constants.
 */
import type { Lyrics, LyricsHit, LyricsLine, LyricsQuery, LyricsWord } from './types';
import { lyricsEmpty, lyricsSpan, lyricsWorded } from './types';
import { conform } from './shape';

export const CLOSE_ENOUGH = 3;
export const WAY_OFF = 10;
export const TITLE = 40;
export const ARTIST = 30;
export const ALBUM = 15;
export const SYNCED = 200;
export const WORDED = 400;
export const DRIFTED = 50;
export const TRUNCATED = 500;
export const TRUSTED = 25;

export function rank(query: LyricsQuery, hits: LyricsHit[]): LyricsHit[] {
  const scored: Array<[number, LyricsHit]> = [];
  for (const hit of hits) {
    if (!eligible(query, hit)) continue;
    scored.push([score(query, hit), hit]);
  }
  scored.sort((a, b) => {
    if (b[0] !== a[0]) return b[0] - a[0];
    if (a[1].source !== b[1].source) return a[1].source < b[1].source ? -1 : 1;
    if (a[1].title !== b[1].title) return a[1].title < b[1].title ? -1 : 1;
    return 0;
  });
  const seen = new Set<string>();
  const out: LyricsHit[] = [];
  for (const [, hit] of scored) {
    const key = fingerprint(hit.lyrics);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

/** Retiming pass: untrusted worded sheets conform to the synced guide. */
export function reshape(hits: LyricsHit[]): void {
  const guide = hits.find((hit) => hit.lyrics.kind === 'synced' && !lyricsWorded(hit.lyrics));
  if (!guide || guide.lyrics.kind !== 'synced') return;
  for (const hit of hits) {
    if (hit.lyrics.kind !== 'synced' || !lyricsWorded(hit.lyrics)) continue;
    if (hit.trust >= TRUSTED || layered(hit.lyrics)) continue;
    const conformed = conform(hit.lyrics, guide.lyrics);
    if (conformed) hit.lyrics = conformed;
  }
}

function layered(lyrics: Lyrics): boolean {
  if (lyrics.kind !== 'synced') return false;
  return lyrics.lines.some((line) => line.secondary.length > 0 || line.voice !== 'lead');
}

export function eligible(query: LyricsQuery, hit: LyricsHit): boolean {
  return matched(query, hit) && !lyricsEmpty(hit.lyrics) && !lowQuality(hit.lyrics);
}

export function instrumental(query: LyricsQuery, hits: LyricsHit[]): boolean {
  const matching = hits.filter((hit) => matched(query, hit));
  return matching.some((hit) => hit.instrumental) &&
    !matching.some((hit) => !lyricsEmpty(hit.lyrics));
}

export function matched(query: LyricsQuery, hit: LyricsHit): boolean {
  if (!alike(hit.title, query.title) || !artistsAlike(hit.artist, query.artist)) return false;
  if (hit.duration === undefined) return true;
  if (query.duration === 0) return true;
  return Math.abs(hit.duration - query.duration) <= WAY_OFF;
}

export function score(query: LyricsQuery, hit: LyricsHit): number {
  let value = hit.trust;
  if (hit.duration !== undefined) {
    const drift = Math.abs(hit.duration - query.duration);
    if (drift <= CLOSE_ENOUGH) value += 100 - drift * 10;
    else if (drift > WAY_OFF) value -= DRIFTED;
  }
  if (alike(hit.title, query.title)) value += TITLE;
  if (artistsAlike(hit.artist, query.artist)) value += ARTIST;
  if (query.album && hit.album && alike(hit.album, query.album)) value += ALBUM;
  if (hit.lyrics.kind === 'synced') value += SYNCED;
  if (lyricsWorded(hit.lyrics)) value += WORDED;
  if (truncated(hit.lyrics, query.duration)) value -= TRUNCATED;
  return value;
}

function truncated(lyrics: Lyrics, duration: number): boolean {
  const span = lyricsSpan(lyrics);
  if (span === undefined) return false;
  return duration !== 0 && span < duration * 0.6;
}

function lowQuality(lyrics: Lyrics): boolean {
  if (lyrics.kind !== 'synced') return false;
  let total = 0;
  let noisy = 0;
  for (const line of lyrics.lines) {
    const texts = [line.text, ...line.secondary.map((s) => s.text)];
    for (const text of texts) {
      total++;
      if (stretchedShout(text)) noisy++;
    }
  }
  return noisy >= 3 && noisy * 6 >= total;
}

function stretchedShout(text: string): boolean {
  let uppercase = false;
  let lowercase = false;
  let previous: string | undefined;
  let run = 0;
  let longest = 0;
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    if (ch !== ch.toLowerCase() && ch === ch.toUpperCase()) uppercase = true;
    if (ch !== ch.toUpperCase() && ch === ch.toLowerCase()) lowercase = true;
    const folded = ch.toLowerCase();
    if (previous === folded) run++;
    else {
      previous = folded;
      run = 1;
    }
    longest = Math.max(longest, run);
  }
  return uppercase && !lowercase && longest >= 3;
}

function fingerprint(lyrics: Lyrics): string {
  const trim = (text: string): string =>
    [...text].filter((c) => /[\p{L}\p{N}]/u.test(c)).map((c) => c.toLowerCase()).join('');
  if (lyrics.kind === 'plain') return `plain:${trim(lyrics.text)}`;
  const worded = lyrics.lines.some((l) =>
    (l.words && l.words.length > 0) ||
    l.secondary.some((s) => s.words && s.words.length > 0));
  const text = lyrics.lines.flatMap((line) => [
    line.text,
    ...line.secondary.map((s) => s.text),
  ]).map(trim).join('');
  return `synced:${worded}:${text}`;
}

function alike(left: string, right: string): boolean {
  const l = undecorated(left);
  const r = undecorated(right);
  if (!l || !r) return false;
  if (l === r) return true;
  const short = l.length <= r.length ? l : r;
  const long = l.length <= r.length ? r : l;
  return long.includes(short) && short.length * 2 >= long.length;
}

function artistsAlike(left: string, right: string): boolean {
  if (alike(left, right)) return true;
  return artistNames(left).some((l) => artistNames(right).some((r) => alike(l, r)));
}

function artistNames(artists: string): string[] {
  return artists.split(/[,&;]/)
    .map((s) => s.trim()).filter((s) => s.length > 0);
}

export function undecorated(text: string): string {
  const head = text.split(' - ')[0] ?? text;
  let depth = 0;
  let out = '';
  for (const ch of head) {
    if (ch === '(' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += ch;
  }
  return [...out].filter((c) => /[\p{L}\p{N}]/u.test(c)).map((c) => c.toLowerCase()).join('');
}

/** Last line started at-or-before `at` (`lyrics::active`). Holds past end. */
export function activeLine(lines: LyricsLine[], at: number): number | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].start <= at) return i;
  }
  return undefined;
}

/** Word sounding at `at` (`lyrics::active_word`). Gap between words = none. */
export function activeWord(words: LyricsWord[], at: number): number | undefined {
  for (let i = words.length - 1; i >= 0; i--) {
    if (words[i].start <= at) {
      return at < words[i].end ? i : undefined;
    }
  }
  return undefined;
}
