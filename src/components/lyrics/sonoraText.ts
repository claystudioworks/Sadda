/**
 * Sonora lyric text + motion math — port of the pure helpers in
 * `sonora/crates/views/src/chrome/aside.rs` and `Motion` spans in
 * `sonora/crates/ui/src/motion.rs`.
 *
 * Only the *text and animation* layer is ported (sweep, shades, lane
 * transitions, resolve-in, instrumental breaks) — not the panel chrome.
 * Units: seconds-as-float (Sonora `Duration`).
 */

// ── Motion spans (ui/src/motion.rs) ─────────────────────────────────────────
export const MOTION_CONTROL_MS = 110;
export const MOTION_BASE_MS = 200;

// ── aside.rs lyric constants ────────────────────────────────────────────────
/** Non-tail words stretch their sweep 1.4× so the edge lands softly. */
export const SWEEP_STRETCH = 1.4;
/** Shortest sweep travel — a word never flashes by faster than this. */
export const SWEEP_LEAST = 0.18;
/** Eased progress at/above this snaps to fully lit. */
export const SWEPT = 0.98;
/** Soft trailing-edge zone, as a share of the remaining reveal. */
export const LANDING = 0.2;
/** Past-line dim / ahead-line dim (opaque multipliers on muted). */
export const PAST = 0.4;
export const AHEAD = 0.6;
/** Gap that earns an instrumental break row (♪ ♪ ♪). */
export const INSTRUMENTAL_BREAK = 5;
/** Karaoke re-render cadence (~45Hz frame in Sonora; 50ms keeps React cheap). */
export const KARAOKE_TICK_MS = 50;

// ── Easings (gpui ease_out_cubic / ease_out_expo / ease_in_out cubic) ────────
export function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutExpo(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c >= 1 ? 1 : 1 - Math.pow(2, -10 * c);
}

// ── Progress + sweep ────────────────────────────────────────────────────────
export function progressBetween(start: number, end: number, pos: number): number {
  if (pos < start) return 0;
  if (pos >= end) return 1;
  const span = end - start;
  if (span <= 0) return 1;
  return Math.min(1, Math.max(0, (pos - start) / span));
}

/**
 * Sonora `swept`: eased word fill with a stretched travel so the lit edge
 * glides instead of snapping, snapping to 1 past SWEPT.
 */
export function swept(start: number, end: number, pos: number, tail: boolean): number {
  const span = Math.max(0, end - start);
  const travel = tail
    ? Math.max(span, SWEEP_LEAST)
    : Math.max(span * SWEEP_STRETCH, SWEEP_LEAST);
  const eased = easeOutCubic(progressBetween(start, start + travel, pos));
  return eased >= SWEPT ? 1 : eased;
}

export interface LyricWordLike {
  start: number;
  end: number;
  text: string;
}

/**
 * Sonora `karaoke_window`: the first word's sweep opens at the line start;
 * a rest after a word ends its sweep there instead of dragging it along.
 */
export function karaokeWindow(
  lineStart: number,
  words: LyricWordLike[],
  index: number,
): [number, number] {
  const word = words[index];
  const start = index === 0 ? Math.min(lineStart, word.start) : word.start;
  const sung = Math.max(word.end, start);
  const next = words[index + 1];
  if (!next) return [start, sung];
  return sung > start
    ? [start, Math.min(Math.max(next.start, start), sung)]
    : [start, Math.max(next.start, start)];
}

/** Sonora `wide`: CJK-wide characters fill at an even (linear) pace. */
export function isWideChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xff60)
  );
}

export function wordFillsEvenly(text: string): boolean {
  for (const ch of text) if (isWideChar(ch)) return true;
  return false;
}

/** Per-word lit share for the sweep overlay. */
export function wordShare(
  lineStart: number,
  words: LyricWordLike[],
  index: number,
  pos: number,
): number {
  const [start, end] = karaokeWindow(lineStart, words, index);
  const tail = index + 1 >= words.length;
  if (wordFillsEvenly(words[index].text)) return progressBetween(start, end, pos);
  return swept(start, end, pos, tail);
}

// ── Line state helpers ──────────────────────────────────────────────────────
export interface SungLineLike {
  start: number;
  end?: number;
  words?: LyricWordLike[];
}

/** Last audible moment: last non-blank word end, else the line end. */
export function sungEndOf(line: SungLineLike): number | undefined {
  const sung = line.words
    ? [...line.words].reverse().find((w) => w.text.trim().length > 0)
    : undefined;
  if (sung) return Math.max(sung.end, sung.start);
  return line.end;
}

/** Sonora `line_has_passed`. */
export function lineHasPassed(line: SungLineLike, pos: number): boolean {
  const end = sungEndOf(line);
  return end !== undefined && pos >= end;
}

/**
 * Sonora `primary_karaoke_visible`: the sweep stays up while the line is
 * active, plus a Control-span tail after it ends.
 */
export function primaryKaraokeVisible(
  line: SungLineLike,
  active: boolean,
  pos: number,
): boolean {
  if (active) return true;
  const end = sungEndOf(line);
  return pos >= line.start && end !== undefined && pos < end + MOTION_CONTROL_MS / 1000;
}

/**
 * Sonora `primary_karaoke_fade`: after the line ends, the lit tint drains
 * back to the base shade over one Control span.
 */
export function primaryKaraokeFade(line: SungLineLike, active: boolean, pos: number): number {
  if (active) return 0;
  const end = sungEndOf(line);
  if (end === undefined) return 0;
  return progressBetween(end, end + MOTION_CONTROL_MS / 1000, pos);
}

/**
 * Frozen clock for inactive lines: fully-passed lines render identically
 * for any position past their fade tail, upcoming lines for any position
 * before their start — so memoization and reconciliation stay cheap while
 * output matches a live clock exactly.
 */
export function stillNow(line: SungLineLike, elapsed: number): number {
  const end = sungEndOf(line);
  // Freeze *after* the fade tail: freezing at `end` would pin passed lines
  // mid-sweep with the lit overlay still fully opaque.
  const drained = end === undefined ? undefined : end + MOTION_CONTROL_MS / 1000;
  if (drained !== undefined && elapsed >= drained) return drained;
  if (elapsed < line.start) return line.start;
  return elapsed;
}

/** Sonora `instrumental_gap_before`: silence between the previous sung end and this start. */
export function instrumentalGapBefore(lines: SungLineLike[], index: number): number {
  const start = lines[index].start;
  if (index === 0) return Math.max(0, start);
  const prev = lines[index - 1];
  const prevEnd = sungEndOf(prev) ?? prev.start;
  return Math.max(0, start - prevEnd);
}

// ── Color mixing (ui::mix over Hsla; rgba lerp here) ─────────────────────────
interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseRgba(color: string): Rgba | undefined {
  const m = color.match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
  );
  if (!m) return undefined;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

/** Sonora `mix(from, to, t)`. Falls back to `to` past the midpoint for unparsable colors. */
export function mixColor(from: string, to: string, t: number): string {
  const c = Math.min(1, Math.max(0, t));
  const a = parseRgba(from);
  const b = parseRgba(to);
  if (!a || !b) return c < 0.5 ? from : to;
  const r = Math.round(a.r + (b.r - a.r) * c);
  const g = Math.round(a.g + (b.g - a.g) * c);
  const bl = Math.round(a.b + (b.b - a.b) * c);
  const al = a.a + (b.a - a.a) * c;
  return `rgba(${r},${g},${bl},${Number(al.toFixed(3))})`;
}

/** Multiply the alpha channel (Sonora `.opacity(x)`). */
export function withAlpha(color: string, alpha: number): string {
  const c = parseRgba(color);
  if (!c) return color;
  return `rgba(${c.r},${c.g},${c.b},${Number((c.a * alpha).toFixed(3))})`;
}
