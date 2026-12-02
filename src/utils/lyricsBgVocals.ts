/**
 * Background-vocals lyric lane — Sonora port.
 *
 * Faithful to `crates/music/src/lyrics/lrc.rs::separate_background`:
 * parenthesised spans `(bg vocals)` / `（bg）` become an independently-timed
 * background lane instead of staying inline in the lead line, and word timings
 * are redistributed so karaoke highlighting doesn't light up bg words twice.
 *
 * Sonora maps words by byte ranges (Rust); words here carry no offsets, so
 * placement is done by sequential text matching over a whitespace-normalized
 * reconstruction — failures keep the word on the lead lane (safe default).
 */

export interface BgWord {
  start: number;
  end: number;
  text: string;
}

export interface BgLane {
  text: string;
  words: BgWord[];
}

export interface SplitLine {
  /** Lead text with background spans removed. */
  main: string;
  /** Lead-lane words (bg words removed). */
  mainWords: BgWord[];
  /** Background lanes in source order. */
  lanes: BgLane[];
}

interface Span {
  outerStart: number;
  outerEnd: number;
  innerStart: number;
  innerEnd: number;
}

const OPEN = new Set(['(', '（']);
const CLOSE = new Map<string, string>([
  [')', '('],
  ['）', '（'],
]);

/** Depth-aware parenthetical spans (ASCII + CJK parens, nesting-safe). */
export function parentheticalSpans(text: string): Span[] {
  const spans: Span[] = [];
  let opened: { outer: number; inner: number } | null = null;
  let depth = 0;
  const chars = Array.from(text);
  // char-index → UTF-16 offset map (parens are BMP, but be safe)
  const offsets: number[] = [];
  let u16 = 0;
  for (const ch of chars) {
    offsets.push(u16);
    u16 += ch.length;
  }
  offsets.push(u16);

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (OPEN.has(ch)) {
      if (depth === 0) opened = { outer: offsets[i], inner: offsets[i] + ch.length };
      depth += 1;
    } else if (CLOSE.has(ch) && depth > 0) {
      depth -= 1;
      if (depth === 0 && opened) {
        const end = offsets[i] + ch.length;
        spans.push({
          outerStart: opened.outer,
          outerEnd: end,
          innerStart: opened.inner,
          innerEnd: offsets[i],
        });
        opened = null;
      }
    }
  }
  return spans;
}

const collapseWs = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Split one lyric line into lead + background lanes.
 * Lines without parenthetical spans return `{ main: text, lanes: [] }`.
 */
export function splitBackgroundVocals(
  text: string,
  words?: BgWord[]
): SplitLine {
  const src = text ?? '';
  const spans = parentheticalSpans(src);
  if (spans.length === 0) {
    return { main: src, mainWords: words ?? [], lanes: [] };
  }

  // Lead text: remove outer spans, tidy leftover whitespace.
  let main = '';
  let cursor = 0;
  for (const s of spans) {
    main += src.slice(cursor, s.outerStart);
    cursor = s.outerEnd;
  }
  main += src.slice(cursor);
  main = collapseWs(main);

  const lanes: BgLane[] = spans
    .map((s) => collapseWs(src.slice(s.innerStart, s.innerEnd)))
    .filter((t) => t.length > 0)
    .map((t) => ({ text: t, words: [] }));

  if (!words || words.length === 0 || lanes.length === 0) {
    return { main, mainWords: words ?? [], lanes };
  }

  // Redistribute words: build a whitespace-normalized reconstruction with a
  // norm-index → word-index map, then drop words overlapping bg spans.
  const normParts: string[] = [];
  const normWordIdx: number[] = []; // per norm char → word index (-1 = gap)
  words.forEach((w, wi) => {
    const wt = collapseWs(w.text);
    if (!wt) return;
    if (normParts.length > 0) {
      normParts.push(' ');
      normWordIdx.push(-1);
    }
    for (let k = 0; k < wt.length; k++) {
      normParts.push(wt[k]);
      normWordIdx.push(wi);
    }
  });
  const norm = normParts.join('');

  // Map bg spans (orig coords) into norm coords via normalized search.
  const normBg: Array<{ start: number; end: number }> = [];
  {
    const normSrc = collapseWs(src);
    for (const s of spans) {
      const inner = collapseWs(src.slice(s.innerStart, s.innerEnd));
      if (!inner) continue;
      const at = normSrc.indexOf(inner);
      if (at >= 0) normBg.push({ start: at, end: at + inner.length });
    }
  }

  // Locate each word sequentially in the reconstruction.
  const wordRanges = new Array<{ start: number; end: number } | null>(words.length).fill(null);
  {
    let from = 0;
    words.forEach((w, wi) => {
      const wt = collapseWs(w.text);
      if (!wt) return;
      const at = norm.indexOf(wt, from);
      if (at >= 0) {
        wordRanges[wi] = { start: at, end: at + wt.length };
        from = at + wt.length;
      }
    });
  }

  const isBgWord = (wi: number): boolean => {
    const r = wordRanges[wi];
    if (!r) return false; // unplaced → keep on lead (safe default)
    return normBg.some((b) => r.start < b.end && b.start < r.end);
  };

  const mainWords: BgWord[] = [];
  const laneBuckets: BgWord[][] = lanes.map(() => []);
  words.forEach((w, wi) => {
    if (!isBgWord(wi)) {
      mainWords.push(w);
      return;
    }
    // Assign to the first lane whose text contains the word text.
    const wt = collapseWs(w.text).toLowerCase();
    const li = lanes.findIndex((l) => l.text.toLowerCase().includes(wt));
    laneBuckets[li >= 0 ? li : 0].push(w);
  });
  lanes.forEach((l, i) => {
    l.words = laneBuckets[i];
  });

  return { main, mainWords, lanes };
}
