/**
 * Worded-sheet retiming — 1:1 port of Sonora
 * `crates/music/src/lyrics/shape.rs::conform`.
 *
 * An untrusted word-by-word sheet is realigned onto a trusted line-synced
 * guide via token LCS: matched tokens pin word timings, gaps are interpolated
 * (`filled`), and the rebuilt lines go through the standard `normalize`.
 */
import type { Lyrics, LyricsLine, LyricsWord } from './types';
import { normalize } from './lrc';

const LEAST = 6;
const MATCHED = 0.7;
const KEPT = 0.5;
const SEATED = 0.9;
const LIMIT = 3000;
const CELLS = 2_000_000;
const TICKS = new Set(["'", '’', '\u{ff07}', '‘', '´', '`']);

interface Sung { start: number; end: number; key: string; }
interface Slot { at: number; key: string; }

export function conform(worded: Lyrics, guide: Lyrics): Lyrics | undefined {
  if (worded.kind !== 'synced' || guide.kind !== 'synced') return undefined;
  const guideLines = guide.lines;
  const wordedLines = worded.lines;
  if (guideLines.length === 0 || wordedLines.length === 0) return undefined;

  const sung = sungWords(wordedLines);
  const slotted: Slot[][] = guideLines.map((line) => tokens(line.text));
  const places: Array<[number, number]> = [];
  slotted.forEach((slots, line) => {
    for (let slot = 0; slot < slots.length; slot++) places.push([line, slot]);
  });
  if (sung.length < LEAST || places.length < LEAST) return undefined;
  if (sung.length > LIMIT || places.length > LIMIT) return undefined;
  if (sung.length * places.length > CELLS) return undefined;

  const left = sung.map((w) => w.key);
  const right = places.map(([line, slot]) => slotted[line][slot].key);
  const pairs = paired(left, right);
  if (pairs.length < LEAST) return undefined;
  if (pairs.length < MATCHED * places.length) return undefined;
  if (pairs.length < KEPT * sung.length) return undefined;
  if (!seated(pairs, places, slotted)) return undefined;

  const spans: Array<[number, number] | undefined> = new Array(places.length).fill(undefined);
  for (const [word, place] of pairs) spans[place] = [sung[word].start, sung[word].end];
  const filledSpans = filled(spans, hints(guideLines, slotted));

  const lines: LyricsLine[] = [];
  let cursor = 0;
  for (let i = 0; i < guideLines.length; i++) {
    const slots = slotted[i];
    if (slots.length === 0) continue;
    const mine = filledSpans.slice(cursor, cursor + slots.length);
    cursor += slots.length;
    const words = wordedFrom(guideLines[i].text, slots, mine);
    const first = words[0];
    if (!first) return undefined;
    const end = Math.max(...words.map((w) => w.end));
    lines.push({
      start: first.start,
      end: Math.max(end, first.start),
      text: guideLines[i].text,
      secondary: [],
      voice: 'lead',
      words,
    });
  }
  normalize(lines);
  if (lines.length < 2) return undefined;
  return { kind: 'synced', lines };
}

function seated(
  pairs: Array<[number, number]>,
  places: Array<[number, number]>,
  slotted: Slot[][],
): boolean {
  const held = new Array(slotted.length).fill(false);
  for (const [, place] of pairs) held[places[place][0]] = true;
  const counted = slotted.filter((s) => s.length > 0).length;
  let anchored = 0;
  for (let i = 0; i < slotted.length; i++) {
    if (held[i] && slotted[i].length > 0) anchored++;
  }
  return anchored >= SEATED * counted;
}

function sungWords(lines: LyricsLine[]): Sung[] {
  const out: Sung[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.words && line.words.length > 0) {
      out.push(...timed(line.words));
    } else {
      const until = Math.max(
        line.end ?? lines[i + 1]?.start ?? line.start,
        line.start,
      );
      out.push(...spread(line.text, line.start, until));
    }
    for (const lane of line.secondary) {
      if (lane.words && lane.words.length > 0) out.push(...timed(lane.words));
      else {
        const until = Math.max(lane.end ?? lane.start, lane.start);
        out.push(...spread(lane.text, lane.start, until));
      }
    }
  }
  return out;
}

function timed(words: LyricsWord[]): Sung[] {
  const out: Sung[] = [];
  for (const w of words) {
    for (const slot of tokens(w.text)) {
      out.push({ start: w.start, end: Math.max(w.end, w.start), key: slot.key });
    }
  }
  return out;
}

function spread(text: string, start: number, end: number): Sung[] {
  const slots = tokens(text);
  const total = slots.reduce((n, s) => n + Array.from(s.key).length, 0);
  if (total === 0) return [];
  const span = Math.max(0, end - start);
  const out: Sung[] = [];
  let passed = 0;
  for (const slot of slots) {
    const length = Array.from(slot.key).length;
    const from = start + (span * passed) / total;
    passed += length;
    const to = start + (span * passed) / total;
    out.push({ start: from, end: to, key: slot.key });
  }
  return out;
}

function tokens(text: string): Slot[] {
  const slots: Slot[] = [];
  let open: Slot | undefined;
  const chars = Array.from(text);
  const offsets: number[] = [];
  let u16 = 0;
  for (const ch of chars) { offsets.push(u16); u16 += ch.length; }
  const flush = () => {
    if (open && open.key) slots.push(open);
    open = undefined;
  };
  for (let i = 0; i < chars.length; i++) {
    const letter = chars[i];
    if (isWide(letter)) {
      flush();
      slots.push({ at: offsets[i], key: letter.toLowerCase() });
      continue;
    }
    if (TICKS.has(letter)) continue;
    if (/[\p{L}\p{N}]/u.test(letter)) {
      if (!open) open = { at: offsets[i], key: '' };
      open.key += letter.toLowerCase();
    } else flush();
  }
  flush();
  return slots;
}

function isWide(letter: string): boolean {
  const cp = letter.codePointAt(0) ?? 0;
  return (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff);
}

function paired(left: string[], right: string[]): Array<[number, number]> {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const table = new Array<number>(rows * cols).fill(0);
  for (let r = left.length - 1; r >= 0; r--) {
    for (let c = right.length - 1; c >= 0; c--) {
      const at = r * cols + c;
      table[at] = akin(left[r], right[c])
        ? table[at + cols + 1] + 1
        : Math.max(table[at + cols], table[at + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let r = 0;
  let c = 0;
  while (r < left.length && c < right.length) {
    const at = r * cols + c;
    if (akin(left[r], right[c])) {
      pairs.push([r, c]);
      r++;
      c++;
      continue;
    }
    if (table[at + cols] >= table[at + 1]) r++;
    else c++;
  }
  return pairs;
}

function akin(left: string, right: string): boolean {
  if (left === right) return true;
  const short = left.length <= right.length ? left : right;
  const long = left.length <= right.length ? right : left;
  return short.length >= 4 && long.length - short.length <= 2 && long.startsWith(short);
}

function hints(guide: LyricsLine[], slotted: Slot[][]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < guide.length; i++) {
    const slots = slotted[i];
    if (slots.length === 0) continue;
    const line = guide[i];
    const until = Math.max(line.end ?? guide[i + 1]?.start ?? line.start, line.start);
    const span = Math.max(0, until - line.start);
    const total = slots.reduce((n, s) => n + Math.max(Array.from(s.key).length, 1), 0);
    let passed = 0;
    for (const slot of slots) {
      const start = line.start + (span * passed) / total;
      passed += Math.max(Array.from(slot.key).length, 1);
      const end = line.start + (span * passed) / total;
      out.push([start, end]);
    }
  }
  return out;
}

function shared(after: number, before: number, count: number): Array<[number, number]> {
  const span = Math.max(0, before - after);
  const out: Array<[number, number]> = [];
  for (let step = 0; step < count; step++) {
    out.push([
      after + (span * step) / count,
      after + (span * (step + 1)) / count,
    ]);
  }
  return out;
}

function filled(
  spans: Array<[number, number] | undefined>,
  hintList: Array<[number, number]>,
): Array<[number, number]> {
  const settled: Array<[number, number]> = [];
  let index = 0;
  while (index < spans.length) {
    const span = spans[index];
    if (span) {
      settled.push(span);
      index++;
      continue;
    }
    let until = index;
    while (until < spans.length && !spans[until]) until++;
    const after = settled.length > 0 ? settled[settled.length - 1][1] : undefined;
    const before = until < spans.length ? spans[until]?.[0] : undefined;
    if (after !== undefined && before !== undefined && before > after) {
      settled.push(...shared(after, before, until - index));
    } else {
      for (let at = index; at < until; at++) {
        let [start, end] = hintList[at] ?? [after ?? 0, after ?? 0];
        if (after !== undefined) {
          start = Math.max(start, after);
          end = Math.max(end, start);
        }
        if (before !== undefined) {
          start = Math.min(start, before);
          end = Math.max(Math.min(end, before), start);
        }
        const floor = settled.length > 0 ? settled[settled.length - 1][1] : start;
        const s = Math.max(start, floor);
        settled.push([s, Math.max(end, s)]);
      }
    }
    index = until;
  }
  return settled;
}

function wordedFrom(text: string, slots: Slot[], spans: Array<[number, number]>): LyricsWord[] {
  const out: LyricsWord[] = [];
  for (let i = 0; i < slots.length; i++) {
    const from = i === 0 ? 0 : slots[i].at;
    const until = i + 1 < slots.length ? Math.max(slots[i + 1].at, from) : text.length;
    const [start, end] = spans[i];
    out.push({ start, end: Math.max(end, start), text: text.slice(from, until) });
  }
  return out;
}
