/**
 * Sheet guards — 1:1 port of Sonora `crates/music/src/lyrics/sheet.rs`.
 *
 * `instrumental`: every line quiet (empty or an instrumental marker).
 * `headed`: strips up to 16 leading credit/header lines; returns false when
 * the sheet claims a different song (wrong upload, not this track).
 */
import type { LyricsLine } from './types';
import { undecorated } from './rank';

const LABELS = [
  'artist:', 'title:', 'album:', 'song:', 'by:', 'lyrics:',
  'written by', 'composed by', 'arranged by', 'produced by', 'lyrics by',
  'music by', 'mixed by', 'mastered by', 'recorded by', 'engineered by',
  'vocals by', 'composer', 'lyricist', 'arranger', 'producer',
  '作词', '作曲', '编曲', '作詞', '編曲', '制作', '監製', '监制', '混音', '母带', '和声',
];

const QUIET = [
  'instrumental',
  'this song is instrumental',
  '纯音乐',
  '此歌曲为没有填词的纯音乐',
];

const TAGS = [
  'version', 'edition', 'edit', 'edited', 'explicit', 'clean', 'radio',
  'remaster', 'remastered', 'remix', 'mix', 'demo', 'live', 'acoustic',
  'deluxe', 'bonus', 'single', 'album', 'original', 'mono', 'stereo',
  'karaoke', 'cover',
];

const STRONG = [
  'version', 'edition', 'edit', 'edited', 'explicit', 'remaster',
  'remastered', 'remix', 'demo', 'deluxe', 'bonus', 'mono', 'stereo', 'karaoke',
];

const RIGHTS = [
  'all rights reserved', 'used by permission', 'administered by',
  'published by', 'publishing', 'copyright', '©', '℗',
];

const HEADERS = 16;
const LABEL_REACH = 48;

export function sheetInstrumental(lines: LyricsLine[]): boolean {
  if (lines.length === 0) return false;
  return lines.every((line) => {
    const text = line.text.trim().toLowerCase();
    return text.length === 0 || QUIET.some((mark) => text.includes(mark));
  });
}

export function sheetHeaded(lines: LyricsLine[], title: string, artists: string[]): boolean {
  for (let i = 0; i < HEADERS; i++) {
    const first = lines[0]?.text;
    if (first === undefined) return true;
    if (labelled(first) || tagged(first) || credited(first)) {
      lines.shift();
      continue;
    }
    if (!named(first, title, artists)) {
      const next = lines[1]?.text;
      const heads = next !== undefined && header(next, title, artists);
      if (onlyTitled(first, title) && heads) {
        lines.shift();
        continue;
      }
      return true;
    }
    const parts = first.split(/[-–—]/).map((p) => p.trim())
      .filter((p) => p.length > 0 && !artists.some((a) => loosely(p, a)));
    const longest = parts.sort((a, b) => b.length - a.length)[0];
    if (longest && !related(longest, title)) return false;
    lines.shift();
  }
  return true;
}

function header(text: string, title: string, artists: string[]): boolean {
  return labelled(text) || tagged(text) || credited(text) || named(text, title, artists);
}

function named(line: string, title: string, artists: string[]): boolean {
  return artists.some(
    (artist) => loosely(line, artist) && (Array.from(artist).length > 3 || loosely(line, title)),
  );
}

function onlyTitled(text: string, title: string): boolean {
  const want = undecorated(title);
  return want.length > 0 && undecorated(text) === want;
}

function credited(text: string): boolean {
  const lowered = text.toLowerCase();
  return RIGHTS.some((mark) => lowered.includes(mark)) ||
    attributed(lowered) || latinLabelled(text);
}

function attributed(text: string): boolean {
  let idx = 0;
  while (true) {
    const at = text.indexOf('by', idx);
    if (at === -1) return false;
    const before = at === 0 || !isAsciiAlnum(text[at - 1]);
    if (before) {
      const after = text.slice(at + 2).replace(/^ +/, '');
      if (after.startsWith(':') || after.startsWith('：')) return true;
    }
    idx = at + 2;
  }
}

function latinLabelled(text: string): boolean {
  const parts = text.split('：');
  if (parts.length < 2) return false;
  const label = parts[0];
  if (label === text) return false;
  return Array.from(label).length <= LABEL_REACH &&
    [...label].some((c) => /[\p{L}\p{N}]/u.test(c)) &&
    ![...label].some(isWide);
}

function isWide(letter: string): boolean {
  const cp = letter.codePointAt(0) ?? 0;
  return (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7af);
}

function tagged(text: string): boolean {
  const wordList = text.split(/[^0-9A-Za-z]+/).filter((w) => w.length > 0).map((w) => w.toLowerCase());
  if (wordList.length === 0 || wordList.length > 4) return false;
  return wordList.every((w) => TAGS.includes(w)) && wordList.some((w) => STRONG.includes(w));
}

function related(claimed: string, name: string): boolean {
  const wordsOf = (text: string): string[] =>
    text.split(/[^0-9A-Za-z]+/).map((w) => w.toLowerCase()).filter((w) => Array.from(w).length >= 4);
  const left = wordsOf(claimed);
  const right = wordsOf(name);
  if (left.length === 0 || right.length === 0) return true;
  return left.some((l) => right.some((r) => l.startsWith(r) || r.startsWith(l)));
}

function labelled(text: string): boolean {
  return LABELS.some((label) => text.trim().toLowerCase().startsWith(label));
}

function isAsciiAlnum(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
}

function loosely(haystack: string, needle: string): boolean {
  const plain = (text: string): string =>
    [...text].filter((c) => /[\p{L}\p{N}]/u.test(c)).map((c) => c.toLowerCase()).join('');
  const n = plain(needle);
  return n.length > 0 && plain(haystack).includes(n);
}
