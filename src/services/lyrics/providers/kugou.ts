/**
 * Kugou provider — 1:1 port of Sonora `crates/music/src/kugou/mod.rs`.
 *
 * Song search → lyric candidates (worded sheets first, top SHEETS) → KRC
 * download (base64 → header strip → XOR cipher → zlib inflate) → KRC parse
 * (`[start,span]` + `<at,length>` word tags) → `headed` gate → normalize in
 * `hit` (`lrc::normalize` runs inside the shared `hit` path via `parse` +
 * explicit normalize, matching Sonora's `hit` which normalizes after the
 * headed check).
 */
import type { Lyrics, LyricsHit, LyricsLine, LyricsQuery, LyricsWord } from '../types';
import { normalize } from '../lrc';
import { sheetHeaded, sheetInstrumental } from '../sheet';
import type { LyricsProvider } from './types';
import { SONORA_AGENT } from './types';

export const KUGOU_SOURCE = 'Kugou';
const SEARCH = 'https://mobiles.kugou.com/api/v3/search/song';
const CANDIDATES = 'https://lyrics.kugou.com/search';
const DOWNLOAD = 'https://lyrics.kugou.com/download';
const SONGS = 4;
const PAGE = 20;
const SHEETS = 2;
const CIPHER = [
  0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
  0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
];

interface Song {
  hash: string;
  duration: number;
  name: string;
  singer: string;
  album: string;
}

interface Candidate { id: string; accesskey: string; krctype?: number; }

export class KugouProvider implements LyricsProvider {
  readonly name = KUGOU_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const wanted = `${query.artist} ${query.title}`;
    const songs = shortlist(await this.songs(wanted), query.duration);
    const nested = await Promise.all(songs.map(async (song) => {
      let candidates: Candidate[];
      try {
        candidates = await this.candidates(song);
      } catch {
        return [];
      }
      const out: LyricsHit[] = [];
      for (const candidate of wordedFirst(candidates)) {
        try {
          const krc = await this.krc(candidate);
          const found = hit(song, krc, query.title);
          if (found) out.push(found);
        } catch {
          continue;
        }
      }
      return out;
    }));
    return nested.flat();
  }

  private async songs(wanted: string): Promise<Song[]> {
    const params = new URLSearchParams({
      format: 'json', keyword: wanted, page: '1', pagesize: String(PAGE), showtype: '1',
    });
    const res = await fetch(`${SEARCH}?${params}`, { headers: { 'User-Agent': SONORA_AGENT } });
    if (!res.ok) throw new Error(`kugou answered with status ${res.status}`);
    const answer = (await res.json()) as {
      data?: {
        info?: Array<{
          hash: string; duration?: number; songname?: string; singername?: string; album_name?: string;
        }>;
      };
    };
    return (answer.data?.info ?? []).map((s) => ({
      hash: s.hash,
      duration: s.duration ?? 0,
      name: s.songname ?? '',
      singer: s.singername ?? '',
      album: s.album_name ?? '',
    }));
  }

  private async candidates(song: Song): Promise<Candidate[]> {
    const params = new URLSearchParams({
      ver: '1', man: 'yes', client: 'mobi', hash: song.hash, duration: String(song.duration * 1000),
    });
    const res = await fetch(`${CANDIDATES}?${params}`, { headers: { 'User-Agent': SONORA_AGENT } });
    if (!res.ok) throw new Error(`the kugou lyric index answered with status ${res.status}`);
    const answer = (await res.json()) as { candidates?: Candidate[] };
    return answer.candidates ?? [];
  }

  private async krc(candidate: Candidate): Promise<string> {
    const params = new URLSearchParams({
      ver: '1', client: 'pc', id: candidate.id, accesskey: candidate.accesskey, fmt: 'krc', charset: 'utf8',
    });
    const res = await fetch(`${DOWNLOAD}?${params}`, { headers: { 'User-Agent': SONORA_AGENT } });
    if (!res.ok) throw new Error(`the kugou lyric download answered with status ${res.status}`);
    const answer = (await res.json()) as { content?: string };
    if (!answer.content) throw new Error('kugou handed over an empty sheet');
    return decode(answer.content);
  }
}

function shortlist(songs: Song[], duration: number): Song[] {
  return [...songs]
    .sort((a, b) => Math.abs(a.duration - duration) - Math.abs(b.duration - duration))
    .slice(0, SONGS);
}

function wordedFirst(candidates: Candidate[]): Candidate[] {
  return [...candidates]
    .sort((a, b) => Number((a.krctype ?? 0) !== 2) - Number((b.krctype ?? 0) !== 2))
    .slice(0, SHEETS);
}

function decode(content: string): Promise<string> {
  const binary = atob(content);
  const packed = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) packed[i] = binary.charCodeAt(i);
  const body = packed.slice(4);
  const unmasked = body.map((byte, index) => byte ^ CIPHER[index % CIPHER.length]);
  return inflate(unmasked);
}

async function inflate(unmasked: Uint8Array): Promise<string> {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  await writer.write(unmasked as unknown as ArrayBuffer);
  await writer.close();
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new TextDecoder('utf-8').decode(buffer);
}

function hit(song: Song, krc: string, title: string): LyricsHit | undefined {
  const lines = parseKrc(krc);
  const singerList = song.singer.split(/[、,&]/).map((s) => s.trim()).filter((s) => s.length > 0);
  if (!sheetHeaded(lines, title, singerList)) return undefined;
  const quiet = sheetInstrumental(lines);
  normalize(lines);
  if (lines.length === 0 && !quiet) return undefined;
  const lyrics: Lyrics = quiet ? { kind: 'plain', text: '' } : { kind: 'synced', lines };
  return {
    source: KUGOU_SOURCE,
    trust: 0,
    lyrics,
    instrumental: quiet,
    title: song.name,
    artist: song.singer,
    album: song.album ? song.album : undefined,
    duration: song.duration > 0 ? song.duration : undefined,
    writers: [],
  };
}

function parseKrc(krc: string): LyricsLine[] {
  const lines: LyricsLine[] = [];
  for (const line of krc.split('\n')) {
    const parsed = readKrc(line);
    if (parsed) lines.push(parsed);
  }
  return lines;
}

function readKrc(line: string): LyricsLine | undefined {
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
    const open = rest.indexOf('<');
    if (open === -1) break;
    const tail = rest.slice(open + 1);
    const shut = tail.indexOf('>');
    if (shut === -1) break;
    if (text.length > 0 || open > 0) text += rest.slice(0, open);
    const stamped = stampOf(tail.slice(0, shut));
    rest = tail.slice(shut + 1);
    const next = rest.indexOf('<');
    const spoken = next === -1 ? rest : rest.slice(0, next);
    if (stamped) {
      words.push({
        start: start + stamped[0],
        end: start + stamped[0] + stamped[1],
        text: spoken,
      });
    }
    text += spoken;
    rest = rest.slice(spoken.length);
  }
  text += rest;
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
  const at = parseInt(parts[0].trim(), 10);
  const length = parseInt(parts[1].trim(), 10);
  if (!Number.isFinite(at) || !Number.isFinite(length)) return undefined;
  return [at / 1000, length / 1000];
}
