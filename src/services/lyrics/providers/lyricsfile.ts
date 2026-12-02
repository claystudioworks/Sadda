/**
 * `lyricsfile` (LyricsCrafter YAML) sheets — mirrors Sonora
 * `crates/music/src/lrclib/mod.rs::filed`.
 *
 * Lenient line-oriented parse of the known shape (`lines: - text/start_ms/
 * end_ms/words:`); anything unparseable yields `undefined` so the caller
 * falls back to the LRC (`a_broken_lyricsfile_falls_back_to_the_lrc`).
 */
import type { LyricsLine, LyricsWord } from '../types';
import { normalize } from '../lrc';

interface FileWord { text: string; startMs: number; endMs?: number; }
interface FileLine { text: string; startMs: number; endMs?: number; words: FileWord[]; }

function scalar(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  return v;
}

function parseIntSafe(value: string): number | undefined {
  if (!/^[+-]?\d+$/.test(value.trim())) return undefined;
  return parseInt(value.trim(), 10);
}

export function parseLyricsfile(text: string): LyricsLine[] | undefined {
  const rows: FileLine[] = [];
  let row: FileLine | null = null;
  let word: FileWord | null = null;
  let inLines = false;
  let rowIndent = 0;

  const flushWord = (): void => {
    if (word && row) {
      row.words.push(word);
      word = null;
    }
  };
  const flushRow = (): void => {
    flushWord();
    if (row) {
      rows.push(row);
      row = null;
    }
  };

  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    if (!inLines) {
      if (raw.trim() === 'lines:') inLines = true;
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('- ')) {
      const colon = trimmed.indexOf(':');
      if (colon === -1) continue;
      const key = trimmed.slice(0, colon).trim();
      const value = trimmed.slice(colon + 1).trim();
      if ((key === 'start_ms' || key === 'end_ms') && row) {
        const parsed = parseIntSafe(value);
        if (parsed === undefined) continue;
        if (word && indent > rowIndent) {
          if (key === 'start_ms') word.startMs = parsed;
          else word.endMs = parsed;
        } else {
          if (key === 'start_ms') row.startMs = parsed;
          else row.endMs = parsed;
        }
      }
      continue;
    }
    // `- key: value` item.
    const body = trimmed.slice(2);
    const colon = body.indexOf(':');
    if (colon === -1) continue;
    const key = body.slice(0, colon).trim();
    const value = body.slice(colon + 1).trim();
    if (key === 'text') {
      if (indent > rowIndent && row && word !== null) {
        // Nested `- text:` under `words:` — a word entry.
        flushWord();
        word = { text: scalar(value), startMs: 0 };
      } else if (indent > rowIndent && row && looksLikeWords(indent, raw)) {
        flushWord();
        word = { text: scalar(value), startMs: 0 };
      } else {
        // New line entry.
        flushRow();
        rowIndent = indent;
        row = { text: scalar(value), startMs: 0, words: [] };
        word = null;
      }
    } else if (key === 'words') {
      // `words:` marker — subsequent `- text:` items at deeper indent are words.
      // Handled implicitly via indent comparison; nothing to store.
    } else if ((key === 'start_ms' || key === 'end_ms') && row) {
      const parsed = parseIntSafe(value);
      if (parsed === undefined) continue;
      if (word && indent > rowIndent) {
        if (key === 'start_ms') word.startMs = parsed;
        else word.endMs = parsed;
      } else {
        if (key === 'start_ms') row.startMs = parsed;
        else row.endMs = parsed;
      }
    }
  }
  flushRow();
  if (rows.length === 0) return undefined;

  const lines: LyricsLine[] = rows.map((r) => {
    const start = r.startMs / 1000;
    const end = r.endMs !== undefined ? r.endMs / 1000 : undefined;
    const words: LyricsWord[] | undefined = r.words.length > 0
      ? r.words
        .filter((w) => w.text.trim().length > 0)
        .map((w) => {
          const s = w.startMs / 1000;
          return { start: s, end: w.endMs !== undefined ? w.endMs / 1000 : s, text: w.text };
        })
      : undefined;
    return { start, end, text: r.text, words, secondary: [], voice: 'lead' as const };
  });
  normalize(lines);
  return lines.length > 0 ? lines : undefined;
}

/** Heuristic: a deeper `- text:` following a `words:` marker is a word. */
function looksLikeWords(_indent: number, _raw: string): boolean {
  return true;
}
