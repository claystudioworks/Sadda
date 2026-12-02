/**
 * Musixmatch provider — 1:1 port of Sonora
 * `crates/music/src/musixmatch/mod.rs`.
 *
 * Desktop endpoints + token dance (`token.get` → `macro.subtitles.get` with
 * `lyrics_richsynched` + `track.richsync`). Same throttling contract: 1.5s
 * spacing, 10-minute block on 401/402/403/429, one token renewal retry.
 * Richsync verses carry absolute-second word timings; `Writer(s):` credit
 * lines name the writers. Trust 35.
 *
 * Token persistence uses localStorage (Sonora keeps `musixmatch.json` in the
 * cache dir — no filesystem here).
 */
import type { LyricsHit, LyricsLine, LyricsQuery, LyricsWord } from '../types';
import { normalize, parse } from '../lrc';
import type { LyricsProvider } from './types';

export const MUSIXMATCH_SOURCE = 'Musixmatch';
const TOKENS = 'https://apic-desktop.musixmatch.com/ws/1.1/token.get';
const SUBTITLES = 'https://apic-desktop.musixmatch.com/ws/1.1/macro.subtitles.get';
const APP = 'web-desktop-app-v1.0';
export const MUSIXMATCH_TRUST = 35;
const SPACING_MS = 1500;
const COOLDOWN_MS = 600_000;
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TOKEN_KEY = 'sadda_musixmatch_token';

interface Gate { token?: string; blockedUntil?: number; latest?: number; }
const gate: Gate = {};

interface Header { status_code: number; hint?: string; }
interface Answer { message: { header: Header; body?: Body }; }
interface Body { user_token?: string; macro_calls?: Calls; }
interface Calls {
  'matcher.track.get'?: Wrapped<Matched>;
  'track.richsync.get'?: Wrapped<RichBody>;
  'track.subtitles.get'?: Wrapped<SubtitleBody>;
}
interface Wrapped<T> { message: { header: Header; body?: T }; }
interface Matched { track?: MxTrack; }
interface MxTrack {
  track_name?: string; artist_name?: string; album_name?: string;
  track_length?: number; instrumental?: number;
}
interface RichBody { richsync?: RichSync; }
interface RichSync { richsync_body: string; lyrics_copyright?: string; }
interface SubtitleBody { subtitle_list?: SubtitleEntry[]; }
interface SubtitleEntry { subtitle: Subtitle; }
interface Subtitle { subtitle_body: string; lyrics_copyright?: string; }
interface Rich { ts: number; te: number; x: string; l?: RichToken[]; }
interface RichToken { c: string; o: number; }
interface Cue { text: string; time: { total: number }; }

function answered<T>(wrapped: Wrapped<T> | undefined): T | undefined {
  if (!wrapped || wrapped.message.header.status_code !== 200) return undefined;
  return wrapped.message.body;
}

export class MusixmatchProvider implements LyricsProvider {
  readonly name = MUSIXMATCH_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const calls = await this.lookup(query);
    if (!calls) return [];
    const found = hit(calls);
    return found ? [found] : [];
  }

  private async ready(): Promise<boolean> {
    const now = Date.now();
    if (gate.blockedUntil !== undefined && now < gate.blockedUntil) return false;
    gate.blockedUntil = undefined;
    const latest = gate.latest;
    if (latest !== undefined && now - latest < SPACING_MS) {
      await new Promise((r) => setTimeout(r, SPACING_MS - (now - latest)));
    }
    gate.latest = Date.now();
    return true;
  }

  private block(): void {
    gate.blockedUntil = Date.now() + COOLDOWN_MS;
  }

  private kept(): string | undefined {
    try {
      const token = gate.token ?? localStorage.getItem(TOKEN_KEY) ?? undefined;
      if (token) gate.token = token;
      return token || undefined;
    } catch {
      return gate.token;
    }
  }

  private remember(token: string): void {
    gate.token = token;
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* storage unavailable */
    }
  }

  private async token(): Promise<string> {
    const held = this.kept();
    if (held) return held;
    return this.renew();
  }

  private async renew(): Promise<string> {
    gate.token = undefined;
    const answer = await this.ask(TOKENS, { format: 'json', app_id: APP });
    const header = answer.message.header;
    if (header.status_code === 200) {
      const token = answer.message.body?.user_token;
      if (token && !token.includes('UpgradeOnly')) {
        this.remember(token);
        return token;
      }
      throw new Error('musixmatch handed out no token');
    }
    if ([401, 402, 403, 429].includes(header.status_code)) {
      this.block();
      throw new Error('musixmatch is throttling this network');
    }
    throw new Error(`musixmatch answered the token request with status ${header.status_code}`);
  }

  private async ask(endpoint: string, params: Record<string, string>): Promise<Answer> {
    const url = `${endpoint}?${new URLSearchParams(params)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': AGENT, Cookie: 'x-mxm-token-guid=' },
    });
    if (!res.ok) throw new Error(`musixmatch answered with status ${res.status}`);
    return (await res.json()) as Answer;
  }

  private async lookup(query: LyricsQuery): Promise<Calls | undefined> {
    for (const renewed of [false, true]) {
      if (!(await this.ready())) return undefined;
      const usertoken = renewed ? await this.renew() : await this.token();
      const params: Record<string, string> = {
        format: 'json',
        namespace: 'lyrics_richsynched',
        subtitle_format: 'mxm',
        optional_calls: 'track.richsync',
        app_id: APP,
        usertoken,
      };
      const spotifyId = query.track && query.track.provider === 'spotify' ? query.track.id : undefined;
      if (spotifyId) params['track_spotify_id'] = spotifyId;
      else {
        params['q_track'] = query.title;
        params['q_artist'] = query.artist;
        if (query.album) params['q_album'] = query.album;
        if (query.duration !== 0) params['q_duration'] = String(Math.round(query.duration));
      }
      const answer = await this.ask(SUBTITLES, params);
      const header = answer.message.header;
      if (header.status_code === 200) return answer.message.body?.macro_calls;
      if (header.status_code === 401 && header.hint === 'renew') continue;
      if ([401, 402, 403, 429].includes(header.status_code)) {
        this.block();
        throw new Error(`musixmatch is throttling this network (${header.hint ?? 'no hint'})`);
      }
      if (header.status_code === 404) return undefined;
      throw new Error(`musixmatch answered with status ${header.status_code}`);
    }
    throw new Error('musixmatch keeps rejecting the token');
  }
}

function hit(calls: Calls): LyricsHit | undefined {
  const matched = answered(calls['matcher.track.get'])?.track;
  if (!matched) return undefined;
  const quiet = (matched.instrumental ?? 0) === 1;
  const sung = quiet ? [] : (richsync(calls) ?? subtitles(calls) ?? []);
  const lines = [...sung];
  normalize(lines);
  if (lines.length === 0 && !quiet) return undefined;
  return {
    source: MUSIXMATCH_SOURCE,
    trust: MUSIXMATCH_TRUST,
    lyrics: quiet ? { kind: 'plain', text: '' } : { kind: 'synced', lines },
    instrumental: quiet,
    title: matched.track_name ?? '',
    artist: matched.artist_name ?? '',
    album: matched.album_name ? matched.album_name : undefined,
    duration: matched.track_length && matched.track_length > 0 ? matched.track_length : undefined,
    writers: writersOf(calls),
  };
}

function richsync(calls: Calls): LyricsLine[] | undefined {
  const body = answered(calls['track.richsync.get'])?.richsync;
  if (!body) return undefined;
  let sung: Rich[];
  try {
    sung = JSON.parse(body.richsync_body) as Rich[];
  } catch {
    return undefined;
  }
  const lines = sung.map(verse);
  return lines.length > 0 ? lines : undefined;
}

function verse(sung: Rich): LyricsLine {
  const start = seconds(sung.ts);
  const end = Math.max(seconds(sung.te), start);
  const words: LyricsWord[] = [];
  const tokens = sung.l ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const opened = seconds(sung.ts + token.o);
    const closed = Math.max(i + 1 < tokens.length ? seconds(sung.ts + tokens[i + 1].o) : end, opened);
    const last = words[words.length - 1];
    if (last && [...token.c].every((c) => /\s/.test(c))) {
      last.text += token.c;
      last.end = Math.max(last.end, closed);
    } else {
      words.push({ start: opened, end: closed, text: token.c });
    }
  }
  return {
    start,
    end,
    text: sung.x,
    words: words.length > 0 ? words : undefined,
    secondary: [],
    voice: 'lead',
  };
}

function subtitles(calls: Calls): LyricsLine[] | undefined {
  const entry = answered(calls['track.subtitles.get'])?.subtitle_list?.[0];
  const text = entry?.subtitle.subtitle_body.trim();
  if (!text) return undefined;
  try {
    const cues = JSON.parse(text) as Cue[];
    if (Array.isArray(cues)) return cued(cues);
  } catch {
    /* fall through to LRC */
  }
  const lines = parse(text);
  return lines.length > 0 ? lines : undefined;
}

function cued(cues: Cue[]): LyricsLine[] {
  const starts = cues.map((cue) => seconds(cue.time.total));
  return cues.map((cue, i) => ({
    start: starts[i],
    end: starts[i + 1],
    text: cue.text,
    secondary: [],
    voice: 'lead' as const,
  }));
}

function writersOf(calls: Calls): string[] {
  const credit = answered(calls['track.richsync.get'])?.richsync?.lyrics_copyright ??
    answered(calls['track.subtitles.get'])?.subtitle_list?.[0]?.subtitle.lyrics_copyright ??
    '';
  const out: string[] = [];
  for (const line of credit.split('\n')) {
    const names = line.trim().startsWith('Writer(s):')
      ? line.trim().slice('Writer(s):'.length)
      : undefined;
    if (names === undefined) continue;
    for (const name of names.split(',')) {
      const trimmed = name.trim();
      if (trimmed && !out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out;
}

function seconds(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}
