/**
 * Script detection + romanization — 1:1 port of Sonora
 * `crates/music/src/lyrics/romanize.rs`.
 *
 * Japanese goes through `japanese.rs` (kana path exact, kanji via
 * transliteration-as-kakasi); every other script through the universal
 * (`transliteration`) path, mirroring `deunicode`. Latin text yields no
 * duplicate line.
 */
import { transliterate } from 'transliteration';
import type { LyricsLine, RomanizedText, WritingSystem } from './types';
import { ALL_WRITING_SYSTEMS } from './types';
import { isKana, romanizeJapanese } from './japanese';

export function applyRomanization(lines: LyricsLine[]): void {
  const system = detect(
    lines.flatMap((line) => [
      line.text,
      ...line.secondary.map((lane) => lane.text),
    ]),
  );
  if (!system) return;
  for (const line of lines) {
    line.romanized = convert(line.text, system) ?? undefined;
    for (const lane of line.secondary) {
      lane.romanized = convert(lane.text, system) ?? undefined;
    }
  }
}

export function romanizePlain(text: string): RomanizedText | undefined {
  const system = detect([text]);
  if (!system) return undefined;
  return convert(text, system) ?? undefined;
}

function detect(texts: string[]): WritingSystem | undefined {
  const text = texts.join('\n');
  if ([...text].some(isKana)) return 'japanese';
  return dominantSystem(text);
}

function convert(text: string, system: WritingSystem): RomanizedText | undefined {
  const romanized = system === 'japanese' ? romanizeJapanese(text) : universal(text);
  const clean = tidy(romanized);
  if (!clean || clean === tidy(text)) return undefined;
  return { text: clean, writingSystem: system };
}

function dominantSystem(text: string): WritingSystem | undefined {
  const counts = new Map<WritingSystem, number>();
  for (const ch of text) {
    if (!nonLatinLetter(ch)) continue;
    const system = systemOf(ch);
    counts.set(system, (counts.get(system) ?? 0) + 1);
  }
  let best: WritingSystem | undefined;
  let bestCount = 0;
  for (const system of ALL_WRITING_SYSTEMS) {
    const count = counts.get(system) ?? 0;
    if (count > bestCount) {
      best = system;
      bestCount = count;
    }
  }
  return bestCount > 0 ? best : undefined;
}

function systemOf(letter: string): WritingSystem {
  const cp = letter.codePointAt(0) ?? 0;
  if ((cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x20000 && cp <= 0x323af)) return 'chinese';
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xd7b0 && cp <= 0xd7ff)) return 'korean';
  if ((cp >= 0x0400 && cp <= 0x052f) || (cp >= 0x1c80 && cp <= 0x1c8f) ||
    (cp >= 0x2de0 && cp <= 0x2dff) || (cp >= 0xa640 && cp <= 0xa69f)) return 'cyrillic';
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek';
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) || (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)) return 'arabic';
  return 'other';
}

function universal(text: string): string {
  let out = '';
  for (const ch of text) {
    if (nonLatinLetter(ch)) {
      try {
        out += transliterate(ch);
      } catch {
        out += '';
      }
    } else out += ch;
  }
  return out;
}

function nonLatinLetter(letter: string): boolean {
  if (!/\p{L}/u.test(letter)) return false;
  const cp = letter.codePointAt(0) ?? 0;
  return !(
    (cp >= 0x0041 && cp <= 0x024f) || (cp >= 0x1d00 && cp <= 0x1eff) ||
    (cp >= 0x2c60 && cp <= 0x2c7f) || (cp >= 0xa720 && cp <= 0xa7ff) ||
    (cp >= 0xab30 && cp <= 0xab6f)
  );
}

function tidy(text: string): string {
  return text.split('\n').map((line) => line.split(/\s+/).filter((p) => p.length > 0).join(' ')).join('\n');
}
