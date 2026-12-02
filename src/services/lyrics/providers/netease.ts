/**
 * NetEase provider — 1:1 port of Sonora `crates/music/src/netease/mod.rs`.
 *
 * Catalogue search → closest CANDIDATES by duration → lyric sheets in
 * parallel. YRC (word-timed) beats LRC; `pureMusic` / quiet sheets become
 * empty; `headed` rejects wrong-song uploads; JSON credit headers name the
 * writers (`作词` / `作曲`).
 */
import type { Lyrics, LyricsHit, LyricsLine, LyricsQuery, LyricsWord } from '../types';
import { parse, normalize } from '../lrc';
import { sheetHeaded, sheetInstrumental } from '../sheet';
import type { LyricsProvider } from './types';
import { SONORA_AGENT } from './types';

export const NETEASE_SOURCE = 'NetEase';
const SEARCH = 'https://music.163.com/api/search/get';
const LYRIC = 'https://music.163.com/api/song/lyric/v1';
const CANDIDATES = 3;

interface Named { name?: string; }
interface Song { id: number; name: string; duration: number; artists: Named[]; album?: Named; }
interface Verse { lyric?: string; }
interface Sheet { lrc?: Verse; yrc?: Verse; pureMusic?: boolean; }

export class NetEaseProvider implements LyricsProvider {
  readonly name = NETEASE_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const wanted = `${query.title} ${query.artist}`;
    const params = new URLSearchParams({ s: wanted, type: '1', limit: '5' });
    const res = await fetch(`${SEARCH}?${params}`, {
      headers: { 'User-Agent': SONORA_AGENT, Referer: 'https://music.163.com' },
    });
    if (!res.ok) throw new Error(`netease answered with status ${res.status}`);
    const answer = (await res.json()) as { result?: { songs?: Song[] } };
    const songs = answer.result?.songs ?? [];
    const shortlisted = shortlist(songs, query.duration);
    const hits = await Promise.all(
      shortlisted.map(async (song) => {
        try {
          const sheet = await lyric(song.id);
          return hit(song, sheet);
        } catch {
          return undefined;
        }
      }),
    );
    return hits.filter((h): h is LyricsHit => !!h);
  }
}

async function lyric(id: number): Promise<Sheet> {
  const params = new URLSearchParams({
    id: String(id), cp: 'false', lv: '0', tv: '0', rv: '0', kv: '0', yv: '0', ytv: '0', yrv: '0',
  });
  const res = await fetch(`${LYRIC}?${params}`, {
    headers: { 'User-Agent': SONORA_AGENT, Referer: 'https://music.163.com' },
  });
  if (!res.ok) throw new Error(`netease answered with status ${res.status}`);
  return (await res.json()) as Sheet;
}

function shortlist(songs: Song[], duration: number): Song[] {
  return [...songs]
    .sort((a, b) =>
      Math.abs(a.duration / 1000 - duration) - Math.abs(b.duration / 1000 - duration))
    .slice(0, CANDIDATES);
}

function verseText(verse: Verse | undefined): string | undefined {
  const text = verse?.lyric;
  return text && text.trim() ? text : undefined;
}

function hit(song: Song, sheet: Sheet): LyricsHit | undefined {
  const yrc = verseText(sheet.yrc);
  const lrcText = verseText(sheet.lrc);
  let lines = yrc !== undefined ? parseYrc(yrc) : undefined;
  if ((!lines || lines.length === 0) && lrcText !== undefined) {
    const parsed = parse(lrcText);
    lines = parsed.length > 0 ? parsed : undefined;
  }
  const quiet = !!sheet.pureMusic || (lines !== undefined && sheetInstrumental(lines));
  let lyrics: Lyrics | undefined;
  if (quiet) {
    lyrics = { kind: 'plain', text: '' };
  } else if (lines) {
    const artists = song.artists.map((a) => a.name ?? '').filter((n) => n.length > 0);
    if (!sheetHeaded(lines, song.name, artists)) return undefined;
    lyrics = { kind: 'synced', lines };
  } else return undefined;

  const writers: string[] = [];
  for (const text of [yrc, lrcText]) {
    if (!text) continue;
    for (const name of writersOf(text)) {
      if (!writers.includes(name)) writers.push(name);
    }
  }
  return {
    source: NETEASE_SOURCE,
    trust: 0,
    lyrics,
    instrumental: quiet,
    title: song.name,
    artist: song.artists.map((a) => a.name ?? '').filter((n) => n.length > 0).join(', '),
    album: song.album?.name,
    duration: song.duration > 0 ? song.duration / 1000 : undefined,
    writers,
  };
}

interface Credit { c?: Array<{ tx?: string }>; }

function writersOf(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let credit: Credit;
    try {
      credit = JSON.parse(line) as Credit;
    } catch {
      continue;
    }
    const joined = (credit.c ?? []).map((p) => p.tx ?? '').join('');
    const split = joined.includes(':') ? joined.split(':') : joined.split('：');
    if (split.length < 2) continue;
    const [label, ...rest] = split;
    if (!label.includes('作词') && !label.includes('作曲')) continue;
    for (const name of rest.join(':').split('/')) {
      const trimmed = name.trim();
      if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out;
}

export function parseYrc(yrc: string): LyricsLine[] {
  const lines: LyricsLine[] = [];
  for (const line of yrc.split('\n')) {
    const parsed = readYrc(line);
    if (parsed) lines.push(parsed);
  }
  normalize(lines);
  return lines;
}

function readYrc(line: string): LyricsLine | undefined {
  if (!line.startsWith('[')) return undefined;
  const close = line.indexOf(']');
  if (close === -1) return undefined;
  const pair = pairOf(line.slice(1, close));
  if (!pair) return undefined;
  const [start, span] = pair;
  const words: LyricsWord[] = [];
  let text = '';
  let rest = line.slice(close + 1);
  while (true) {
    const open = rest.indexOf('(');
    if (open === -1) break;
    const tail = rest.slice(open + 1);
    const shut = tail.indexOf(')');
    if (shut === -1) break;
    const stamped = stampOf(tail.slice(0, shut));
    if (stamped) {
      grow(words, (t) => { text += t; }, rest.slice(0, open));
      rest = tail.slice(shut + 1);
      const next = rest.indexOf('(');
      const spoken = next === -1 ? rest : rest.slice(0, next);
      words.push({ start: stamped[0], end: stamped[0] + stamped[1], text: spoken });
      text += spoken;
      rest = rest.slice(spoken.length);
    } else {
      grow(words, (t) => { text += t; }, rest.slice(0, open + shut + 2));
      rest = tail.slice(shut + 1);
    }
  }
  grow(words, (t) => { text += t; }, rest);
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return {
    start,
    end: start + span,
    words: words.length > 0 ? words : undefined,
    text: trimmed,
    secondary: [],
    voice: 'lead',
  };
}

function grow(words: LyricsWord[], push: (tail: string) => void, tail: string): void {
  if (!tail) return;
  push(tail);
  const last = words[words.length - 1];
  if (last) last.text += tail;
}

function pairOf(header: string): [number, number] | undefined {
  const comma = header.indexOf(',');
  if (comma === -1) return undefined;
  const start = parseInt(header.slice(0, comma).trim(), 10);
  const span = parseInt(header.slice(comma + 1).trim(), 10);
  if (!Number.isFinite(start) || !Number.isFinite(span)) return undefined;
  return [start / 1000, span / 1000];
}

function stampOf(stamp: string): [number, number] | undefined {
  const parts = stamp.split(',');
  if (parts.length < 2) return undefined;
  const start = parseInt(parts[0].trim(), 10);
  const span = parseInt(parts[1].trim(), 10);
  if (!Number.isFinite(start) || !Number.isFinite(span)) return undefined;
  return [start / 1000, span / 1000];
}
