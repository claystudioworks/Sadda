/**
 * LRC parsing + normalization — 1:1 port of Sonora
 * `crates/music/src/lyrics/lrc.rs`.
 *
 * Pipeline (`normalize`): sort → `close` → drop `structural` labels →
 * `separate_background` (worded sheets only) → fold leading parenthetical
 * rows → `demark` → `collapse` → `unspoof` → `unwiden` → `bracket` →
 * `recapitalize` → `romanize::apply`.
 *
 * Units: seconds-as-float (Sonora `Duration`). String offsets are UTF-16
 * code units here vs UTF-8 bytes in Rust; both are computed and consumed in
 * the same coordinate space, so placement stays consistent.
 */
import type { LyricsLane, LyricsLine, LyricsWord } from './types';
import { lineWorded } from './types';
import { applyRomanization } from './romanize';

const HOMOGLYPHS: Array<[string, string]> = [
  ['а', 'a'], ['в', 'b'], ['е', 'e'], ['к', 'k'], ['м', 'm'],
  ['н', 'h'], ['о', 'o'], ['р', 'p'], ['с', 'c'], ['т', 't'],
  ['у', 'y'], ['х', 'x'], ['і', 'i'], ['ј', 'j'], ['ѕ', 's'],
  ['ԁ', 'd'], ['А', 'A'], ['В', 'B'], ['Е', 'E'], ['К', 'K'],
  ['М', 'M'], ['Н', 'H'], ['О', 'O'], ['Р', 'P'], ['С', 'C'],
  ['Т', 'T'], ['У', 'Y'], ['Х', 'X'], ['І', 'I'], ['Ј', 'J'],
  ['Ѕ', 'S'], ['Α', 'A'], ['Β', 'B'], ['Ε', 'E'], ['Ζ', 'Z'],
  ['Η', 'H'], ['Ι', 'I'], ['Κ', 'K'], ['Μ', 'M'], ['Ν', 'N'],
  ['Ο', 'O'], ['Ρ', 'P'], ['Τ', 'T'], ['Υ', 'Y'], ['Χ', 'X'],
  ['ο', 'o'], ['ρ', 'p'], ['τ', 't'], ['ι', 'i'],
];

const WIDE_MARKS: Array<[string, string]> = [
  ['\u{ff07}', "'"],
  ['\u{02bc}', "'"],
  ['\u{2032}', "'"],
  ['\u{00b4}', "'"],
  ['`', "'"],
];

export function parse(lrc: string): LyricsLine[] {
  let shift = 0;
  let lines: LyricsLine[] = [];
  for (const line of lrc.split('\n')) {
    const off = offsetOf(line);
    if (off !== undefined) {
      shift += off;
      continue;
    }
    lines = lines.concat(read(line));
  }
  if (shift !== 0) applyShift(lines, -shift);
  normalize(lines);
  return lines;
}

function offsetOf(line: string): number | undefined {
  const rest = line.trim();
  if (!rest.startsWith('[')) return undefined;
  const close = rest.indexOf(']');
  if (close === -1) return undefined;
  const tag = rest.slice(1, close);
  const tail = rest.slice(close + 1);
  if (tail.trim().length > 0) return undefined;
  const colon = tag.indexOf(':');
  if (colon === -1) return undefined;
  const name = tag.slice(0, colon).trim();
  if (name.toLowerCase() !== 'offset') return undefined;
  const value = tag.slice(colon + 1).trim();
  if (!/^[+-]?\d+$/.test(value)) return undefined;
  return parseInt(value, 10);
}

function applyShift(lines: LyricsLine[], msShift: number): void {
  const shiftSec = msShift / 1000;
  const shift = (at: number): number => {
    const v = at + shiftSec;
    return v < 0 ? 0 : v;
  };
  for (const line of lines) {
    line.start = shift(line.start);
    if (line.end !== undefined) line.end = shift(line.end);
    if (line.words) {
      for (const w of line.words) {
        w.start = shift(w.start);
        w.end = shift(w.end);
      }
    }
  }
}

export function normalize(lines: LyricsLine[]): void {
  lines.sort((a, b) => a.start - b.start);
  close(lines);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (structural(lines[i].text)) lines.splice(i, 1);
  }
  if (lines.some(lineWorded)) {
    for (const line of lines) separateBackground(line);
  }

  const normalized: LyricsLine[] = [];
  const leading: LyricsLane[] = [];
  for (const line of lines.splice(0)) {
    if (line.text.trim().length === 0) {
      if (line.secondary.length === 0) continue;
      const prev = normalized[normalized.length - 1];
      if (prev) prev.secondary.push(...line.secondary.splice(0));
      else leading.push(...line.secondary.splice(0));
      continue;
    }
    if (leading.length > 0) line.secondary.push(...leading.splice(0));
    normalized.push(line);
  }
  demark(normalized);
  collapse(normalized);
  unspoof(normalized);
  unwiden(normalized);
  bracket(normalized);
  recapitalize(normalized);
  applyRomanization(normalized);
  lines.push(...normalized);
}

function bracket(lines: LyricsLine[]): void {
  for (const line of lines) {
    for (const lane of line.secondary) {
      if (lane.text.trim().length === 0 || lane.text.includes('(') || lane.text.includes(')')) continue;
      const words = lane.words && lane.words.some((w) => w.text.trim().length > 0) ? lane.words : undefined;
      if (!words) {
        lane.text = `(${lane.text})`;
        continue;
      }
      const first = words.find((w) => w.text.trim().length > 0);
      if (first) first.text = `(${first.text}`;
      const rev = [...words].reverse().find((w) => w.text.trim().length > 0);
      if (rev) rev.text = `${rev.text.trimEnd()})`;
      lane.text = words.map((w) => w.text).join('');
    }
  }
}

function unwiden(lines: LyricsLine[]): void {
  for (const line of lines) {
    narrow(line);
    for (const lane of line.secondary) narrowLane(lane);
  }
}

function narrow(line: { words?: LyricsWord[]; text: string }): void {
  if (line.words) for (const w of line.words) w.text = narrowed(w.text);
  line.text = narrowed(line.text);
}

function narrowLane(lane: LyricsLane): void {
  if (lane.words) for (const w of lane.words) w.text = narrowed(w.text);
  lane.text = narrowed(lane.text);
}

function narrowed(text: string): string {
  let out = '';
  for (const ch of text) {
    const hit = WIDE_MARKS.find(([from]) => from === ch);
    out += hit ? hit[1] : ch;
  }
  return out;
}

function recapitalize(lines: LyricsLine[]): void {
  if (!mostlyCapitalized(lines)) return;
  for (const line of lines) {
    capitalize(line);
    for (const lane of line.secondary) capitalizeLane(lane);
  }
}

function mostlyCapitalized(lines: LyricsLine[]): boolean {
  let upper = 0;
  let lower = 0;
  for (const line of lines) {
    const open = opener(line.text);
    if (open === undefined) continue;
    if (!/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/.test(open) && !isAlphabetic(open)) continue;
    if (open !== open.toLowerCase() && open === open.toUpperCase()) upper++;
    else if (open !== open.toUpperCase() && open === open.toLowerCase()) lower++;
    else if (isUpper(open)) upper++;
    else if (isLower(open)) lower++;
  }
  return upper > 0 && upper >= lower;
}

function isAlphabetic(ch: string): boolean {
  return /\p{L}/u.test(ch);
}
function isUpper(ch: string): boolean {
  return isAlphabetic(ch) && ch === ch.toUpperCase() && ch !== ch.toLowerCase();
}
function isLower(ch: string): boolean {
  return isAlphabetic(ch) && ch === ch.toLowerCase() && ch !== ch.toUpperCase();
}

function opener(text: string): string | undefined {
  for (const ch of text) {
    if (/\p{N}/u.test(ch) || isAlphabetic(ch)) return ch;
  }
  return undefined;
}

function capitalize(line: { words?: LyricsWord[]; text: string }): void {
  if (line.words) {
    const word = line.words.find((w) => /[\p{L}\p{N}]/u.test(w.text));
    if (word) word.text = uppercased(word.text);
  }
  line.text = uppercased(line.text);
}

function capitalizeLane(lane: LyricsLane): void {
  capitalize(lane);
}

function uppercased(text: string): string {
  const chars = Array.from(text);
  let idx = -1;
  for (let i = 0; i < chars.length; i++) {
    if (/[\p{L}\p{N}]/u.test(chars[i])) {
      if (isLower(chars[i])) idx = i;
      break;
    }
    if (/[\p{L}\p{N}]/u.test(chars[i])) break;
  }
  if (idx === -1) return text;
  chars[idx] = chars[idx].toUpperCase();
  return chars.join('');
}

function demark(lines: LyricsLine[]): void {
  for (const line of lines) {
    unmark(line);
    for (const lane of line.secondary) unmarkLane(lane);
  }
}

function unmark(line: { words?: LyricsWord[]; text: string }): void {
  const whole = line.words ? line.words.map((w) => w.text).join('') : line.text;
  const marksList = marks(whole);
  if (marksList.length === 0) return;
  if (line.words) {
    let cursor = 0;
    for (const w of line.words) {
      const at = cursor;
      cursor += w.text.length;
      w.text = outside(w.text, at, marksList);
    }
    line.words = line.words.filter((w) => w.text.length > 0);
    line.text = line.words.map((w) => w.text).join('');
  } else {
    line.text = outside(line.text, 0, marksList);
  }
}

function unmarkLane(lane: LyricsLane): void {
  unmark(lane);
}

interface MarkRange { start: number; end: number; }

function marks(text: string): MarkRange[] {
  const found: MarkRange[] = [];
  const chars = Array.from(text);
  const offsets: number[] = [];
  let u16 = 0;
  for (const ch of chars) { offsets.push(u16); u16 += ch.length; }
  let opened: number | undefined;
  let openedU16 = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === '<') { opened = i; openedU16 = offsets[i]; }
    else if (ch === '>' && opened !== undefined) {
      const inner = chars.slice(opened + 1, i).join('');
      const numeric = inner.length > 0 &&
        Array.from(inner.replace(/^[+-]/, '')).every((c) => c >= '0' && c <= '9');
      if (numeric) found.push({ start: openedU16, end: offsets[i] + chars[i].length });
      opened = undefined;
    }
  }
  return found;
}

function outside(text: string, at: number, marksList: MarkRange[]): string {
  const chars = Array.from(text);
  const offsets: number[] = [];
  let u16 = 0;
  for (const ch of chars) { offsets.push(u16); u16 += ch.length; }
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const pos = at + offsets[i];
    if (!marksList.some((m) => pos >= m.start && pos < m.end)) out += chars[i];
  }
  return out;
}

function collapse(lines: LyricsLine[]): void {
  for (const line of lines) {
    tighten(line);
    for (const lane of line.secondary) tightenLane(lane);
  }
}

function tighten(line: { words?: LyricsWord[]; text: string }): void {
  const spaced = !!line.words && line.words.some((w) => /\s/.test(w.text));
  if (line.words && spaced) {
    let trailing = true;
    for (let i = 0; i < line.words.length; i++) {
      let tidied = unspacePunctuation(squeezed(line.words[i].text));
      if (trailing && tidied.startsWith(' ')) tidied = tidied.slice(1);
      if (tidied.length > 0 && closingPunctuation(tidied[0])) {
        for (let k = i - 1; k >= 0; k--) {
          if (line.words[k].text.length > 0) {
            line.words[k].text = line.words[k].text.trimEnd();
            break;
          }
        }
      }
      trailing = tidied.endsWith(' ');
      line.words[i].text = tidied;
    }
    const last = line.words[line.words.length - 1];
    if (last && last.text.endsWith(' ')) last.text = last.text.slice(0, -1);
    line.text = line.words.map((w) => w.text).join('');
  } else {
    line.text = unspacePunctuation(squeezed(line.text)).trim();
  }
}

function tightenLane(lane: LyricsLane): void {
  tighten(lane);
}

function unspacePunctuation(text: string): string {
  let out = '';
  let spacing = '';
  for (const ch of text) {
    if (/\s/.test(ch)) { spacing += ch; continue; }
    if (!closingPunctuation(ch)) out += spacing;
    spacing = '';
    out += ch;
  }
  out += spacing;
  return out;
}

function closingPunctuation(ch: string): boolean {
  return ch === ')' || ch === ']' || ch === '}' || ch === ',' || ch === '.' ||
    ch === '!' || ch === '?' || ch === ';' || ch === ':' || ch === '%';
}

function squeezed(text: string): string {
  let out = '';
  let spacing = false;
  for (const ch of text) {
    if (/\s/.test(ch)) { spacing = true; continue; }
    if (spacing) { out += ' '; spacing = false; }
    out += ch;
  }
  if (spacing) out += ' ';
  return out;
}

function unspoof(lines: LyricsLine[]): void {
  for (const line of lines) {
    if (!spoofed(line.text)) {
      // still check lanes below
    } else {
      line.text = latinized(line.text);
      if (line.words) for (const w of line.words) w.text = latinized(w.text);
    }
  }
  for (const line of lines) {
    for (const lane of line.secondary) {
      if (spoofed(lane.text)) lane.text = latinized(lane.text);
    }
  }
}

function spoofed(text: string): boolean {
  let latin = false;
  let masked = false;
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    if (/[A-Za-z]/.test(ch)) { latin = true; continue; }
    if (HOMOGLYPHS.some(([from]) => from === ch)) masked = true;
    else return false;
  }
  return latin && masked;
}

function latinized(text: string): string {
  let out = '';
  for (const ch of text) {
    const hit = HOMOGLYPHS.find(([from]) => from === ch);
    out += hit ? hit[1] : ch;
  }
  return out;
}

function structural(text: string): boolean {
  const t = text.trim();
  if (t.length === 0 || !/[\p{L}\p{N}]/u.test(t)) return true;
  const label = t
    .replace(/^[\s[\]—-]+|[\s[\]—-]+$/g, '')
    .toLowerCase();
  const wrapped = (t.startsWith('[') && t.endsWith(']')) ||
    (t.startsWith('-') && t.endsWith('-'));
  if (!wrapped) return false;
  return label === 'intro' || label === 'verse' || label === 'pre-chorus' ||
    label === 'chorus' || label === 'refrain' || label === 'hook' ||
    label === 'bridge' || label === 'breakdown' || label === 'solo' ||
    label === 'instrumental' || label === 'outro';
}

export function separateBackground(line: LyricsLine): void {
  const original = line.text;
  const spans = parentheticalSpans(original);
  if (spans.length === 0) return;
  const placements = line.words ? placeWords(original, line.words) : undefined;
  const lanes: LyricsLane[] = [];
  for (const span of spans) {
    const text = original.slice(span.innerStart, span.innerEnd).trim();
    if (!text) continue;
    let words: LyricsWord[] | undefined;
    if (line.words && placements) {
      const built: LyricsWord[] = [];
      for (let i = 0; i < line.words.length; i++) {
        const placed = placements[i];
        if (!placed) continue;
        const start = Math.max(placed.start, span.innerStart);
        const end = Math.min(placed.end, span.innerEnd);
        if (start < end) {
          const slice = original.slice(start, end);
          if (slice.trim().length > 0) {
            built.push({ start: line.words[i].start, end: line.words[i].end, text: slice });
          }
        }
      }
      if (built.length > 0) words = built;
    }
    const start = words?.[0]?.start ?? line.start;
    const lastW = words?.[words.length - 1];
    const end = lastW ? lastW.end : line.end;
    lanes.push({ start, end, text, words });
  }
  if (lanes.length === 0) return;
  if (line.words && placements) {
    const kept: LyricsWord[] = [];
    for (let i = 0; i < line.words.length; i++) {
      const placed = placements[i];
      const word = line.words[i];
      if (!placed) { kept.push(word); continue; }
      word.text = wordWithoutSpans(original, placed, spans);
      if (word.text.trim().length > 0) kept.push(word);
    }
    line.words = kept.length > 0 ? kept : undefined;
  }
  line.text = withoutSpans(original, spans);
  line.secondary.push(...lanes);
}

interface Span { outerStart: number; outerEnd: number; innerStart: number; innerEnd: number; }

export function parentheticalSpans(text: string): Span[] {
  const spans: Span[] = [];
  let opened: { outer: number; inner: number } | undefined;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '（') {
      if (depth === 0) opened = { outer: i, inner: i + 1 };
      depth++;
    } else if ((ch === ')' || ch === '）') && depth > 0) {
      depth--;
      if (depth === 0 && opened) {
        spans.push({
          outerStart: opened.outer,
          outerEnd: i + 1,
          innerStart: opened.inner,
          innerEnd: i,
        });
        opened = undefined;
      }
    }
  }
  return spans;
}

function placeWords(text: string, words: LyricsWord[]): Array<{ start: number; end: number } | null> | undefined {
  const placed: Array<{ start: number; end: number } | null> = [];
  let cursor = 0;
  for (const w of words) {
    if (!w.text) { placed.push(null); continue; }
    const rel = text.indexOf(w.text, cursor);
    if (rel === -1) return undefined;
    placed.push({ start: rel, end: rel + w.text.length });
    cursor = rel + w.text.length;
  }
  return placed;
}

function withoutSpans(text: string, spans: Span[]): string {
  let out = '';
  let cursor = 0;
  for (const s of spans) {
    out += text.slice(cursor, s.outerStart);
    cursor = s.outerEnd;
  }
  out += text.slice(cursor);
  return out.split(/\s+/).filter((p) => p.length > 0).join(' ');
}

function wordWithoutSpans(
  text: string,
  placed: { start: number; end: number },
  spans: Span[],
): string {
  let out = '';
  let cursor = placed.start;
  for (const s of spans) {
    if (s.outerStart >= placed.end || s.outerEnd <= placed.start) continue;
    const end = Math.min(s.outerStart, placed.end);
    if (cursor < end) out += text.slice(cursor, end);
    cursor = Math.max(cursor, Math.min(s.outerEnd, placed.end));
  }
  if (cursor < placed.end) out += text.slice(cursor, placed.end);
  return out;
}

function close(lines: LyricsLine[]): void {
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].end === undefined) lines[i].end = lines[i + 1].start;
  }
  for (const line of lines) {
    if (line.end === undefined || !line.words) continue;
    const last = line.words[line.words.length - 1];
    if (last && last.end <= last.start) {
      last.end = Math.max(line.end, last.start);
    }
  }
}

/** Sonora `stamp_of`: `mm:ss.cc`, `mm:ss`, `hh:mm:ss.cc`, `mm:ss:ff`. */
export function stampOf(stamp: string): number | undefined {
  const clean = stamp.trim().replace(/,/g, '.');
  const parts = clean.split(':');
  if (parts.length < 2 || parts.length > 3) return undefined;
  let hours = 0;
  let minutes: number;
  let seconds: number;
  if (parts.length === 3) {
    const [hRaw, mRaw, thirdRaw] = parts;
    if (!/^\d+$/.test(hRaw.trim()) || !/^\d+$/.test(mRaw.trim())) return undefined;
    if (thirdRaw.includes('.')) {
      hours = parseInt(hRaw.trim(), 10);
      minutes = parseInt(mRaw.trim(), 10);
      seconds = parseFloat(thirdRaw);
      if (!Number.isFinite(seconds)) return undefined;
    } else {
      // `mm:ss:ff` — fraction as bare hundredths/thousandths.
      if (!/^\d+$/.test(mRaw.trim()) || !/^\d+$/.test(thirdRaw.trim())) return undefined;
      const mins = parseInt(hRaw.trim(), 10);
      const secs = parseInt(mRaw.trim(), 10);
      const frac = parseInt(thirdRaw.trim(), 10);
      const fracSec = frac >= 100 ? frac / 1000 : frac / 100;
      const total = mins * 60 + secs + fracSec;
      if (!Number.isFinite(total) || total < 0 || total > 359999) return undefined;
      return total;
    }
  } else {
    const [mRaw, sRaw] = parts;
    if (!/^\d+$/.test(mRaw.trim())) return undefined;
    minutes = parseInt(mRaw.trim(), 10);
    seconds = parseFloat(sRaw);
    if (!Number.isFinite(seconds)) return undefined;
  }
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  const total = hours * 3600 + minutes * 60 + seconds;
  if (!Number.isFinite(total) || total < 0 || total > 359999) return undefined;
  return total;
}

interface Segment { at?: number; text: string; }

function read(line: string): LyricsLine[] {
  let rest = line.trim();
  const stamps: number[] = [];
  while (rest.startsWith('[')) {
    const closeIdx = rest.indexOf(']');
    if (closeIdx === -1) break;
    const stamp = rest.slice(1, closeIdx);
    const at = stampOf(stamp);
    if (at === undefined) break;
    stamps.push(at);
    rest = rest.slice(closeIdx + 1).trimStart();
  }
  const [body, closed] = closedAt(rest);
  const [text, words] = spoken(body);
  return stamps.map((start) => ({
    start,
    end: closed !== undefined && closed > start ? closed : undefined,
    text,
    words: words ? shifted(words, start) : undefined,
    secondary: [],
    voice: 'lead' as const,
  }));
}

function shifted(words: LyricsWord[], start: number): LyricsWord[] {
  const first = words[0];
  if (!first) return words;
  const drift = start - first.start;
  if (!(drift > 0)) return words;
  return words.map((w) => ({ start: w.start + drift, end: w.end + drift, text: w.text }));
}

function closedAt(rest: string): [string, number | undefined] {
  const trimmed = rest.trimEnd();
  if (!trimmed.endsWith(']')) return [rest, undefined];
  const body = trimmed.slice(0, -1);
  const open = body.lastIndexOf('[');
  if (open === -1) return [rest, undefined];
  const stamp = body.slice(open + 1);
  const at = stampOf(stamp);
  if (at === undefined) return [rest, undefined];
  const text = body.slice(0, open).trimEnd();
  if (!text) return [rest, undefined];
  return [text, at];
}

function spoken(body: string): [string, LyricsWord[] | undefined] {
  const segments = cut(body);
  const whole = segments.map((s) => s.text).join('');
  const timed = segments.filter((s) => s.at !== undefined);
  if (timed.length === 0) return [whole.trim(), undefined];
  const words: LyricsWord[] = [];
  for (let i = 0; i < timed.length; i++) {
    const seg = timed[i];
    const start = seg.at as number;
    if (!seg.text) {
      const last = words[words.length - 1];
      if (last) last.end = Math.max(start, last.start);
      continue;
    }
    const next = timed[i + 1]?.at;
    const end = next !== undefined && next > start ? next : start;
    words.push({ start, end, text: seg.text });
  }
  return [whole.trimEnd(), words.length > 0 ? words : undefined];
}

function cut(body: string): Segment[] {
  const segments: Segment[] = [{ text: '' }];
  let rest = body;
  while (true) {
    const open = rest.indexOf('<');
    if (open === -1) break;
    const tail = rest.slice(open + 1);
    const shut = tail.indexOf('>');
    if (shut === -1) break;
    const last = segments[segments.length - 1];
    const at = stampOf(tail.slice(0, shut));
    if (at !== undefined) {
      last.text += rest.slice(0, open);
      segments.push({ at, text: '' });
    } else {
      last.text += rest.slice(0, open + shut + 2);
    }
    rest = tail.slice(shut + 1);
  }
  segments[segments.length - 1].text += rest;
  return segments;
}
