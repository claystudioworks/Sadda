/**
 * Equalizer Utilities
 *
 * Shared types, constants, presets and localStorage helpers for Sadda's
 * 10-band graphic equalizer, ported from Sonora's `equalizer.rs`.
 *
 * Band center frequencies match Sonora exactly (one octave per band,
 * 31.25 Hz … 16 kHz, Q=√2, ±12 dB), and the 12 presets match the
 * 10-band set in `sadaaa/src-tauri/src/audio_fx.rs` (`eq_presets`).
 *
 * Each band maps to a Web Audio API BiquadFilterNode (type="peaking").
 */

// ─── Bands ────────────────────────────────────────────────────────────────────
// Sonora `music/src/equalizer.rs::FREQUENCIES`: 10 one-octave bands.
export const SONORA_EQ_FREQS: readonly number[] = [
  31.25, 62.5, 125, 250, 500, 1_000, 2_000, 4_000, 8_000, 16_000,
];
// Sonora `music/src/equalizer.rs::Q` = √2 (1.41421356…): "One octave wide
// bands. Q relates the centre frequency to the bandwidth at the half gain
// points, and the square root of two is what makes adjacent octave bands
// meet there."
export const SONORA_EQ_Q = Math.SQRT2; // 1.41421356…

export const NUM_BANDS = SONORA_EQ_FREQS.length; // 10
export const BAND_FREQS_HZ: readonly number[] = SONORA_EQ_FREQS;
export const BAND_LABELS: readonly string[] = [
  '31Hz', '63Hz', '125Hz', '250Hz', '500Hz',
  '1KHz', '2KHz', '4KHz', '8KHz', '16KHz',
];
// Sonora `equalizer.rs::MIN_GAIN` / `MAX_GAIN` (±12 dB).
export const MIN_GAIN_DB = -12;
export const MAX_GAIN_DB = 12;
export const EQ_FILTER_Q = SONORA_EQ_Q;

// ─── State ────────────────────────────────────────────────────────────────────

export interface EqState {
  enabled: boolean;
  gains: number[]; // length NUM_BANDS, dB values
  preset: string;  // 'Flat' | 'Custom' | <preset name>
}

export const DEFAULT_EQ_STATE: EqState = {
  enabled: false,
  gains: Array(NUM_BANDS).fill(0),
  preset: 'Flat',
};

// ─── Presets ──────────────────────────────────────────────────────────────────
// Order: [31.25, 62.5, 125, 250, 500, 1K, 2K, 4K, 8K, 16K] Hz
// Values verbatim from Sonora `music/src/equalizer.rs::Preset::gains`
// (mirrored by backend `audio_fx.rs::eq_presets()`). `Hip-Hop` is a Sadda
// extra with no Sonora counterpart.

export const EQ_PRESETS: Record<string, number[]> = {
  Flat:           [0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0],
  'Bass Boost':   [6.0,  5.0,  4.0,  2.5,  1.0,  0.0,  0.0,  0.0,  0.0,  0.0],
  'Bass Reducer': [-6.0, -5.0, -4.0, -2.5, -1.0,  0.0,  0.0,  0.0,  0.0,  0.0],
  'Treble Boost': [0.0,  0.0,  0.0,  0.0,  0.0,  1.0,  2.5,  4.0,  5.0,  6.0],
  Vocal:          [-2.0, -3.0, -3.0,  1.0,  4.0,  4.0,  3.0,  1.5,  0.0, -1.5],
  Rock:           [5.0,  4.0,  3.0,  1.0, -0.5, -1.0,  0.5,  2.5,  3.5,  4.5],
  Pop:            [-1.5, -1.0,  0.0,  2.0,  4.0,  4.0,  2.0,  0.0, -1.0, -1.5],
  Jazz:           [4.0,  3.0,  1.5,  2.0, -1.5, -1.5,  0.0,  1.5,  3.0,  4.0],
  Classical:      [4.5,  3.5,  3.0,  2.5, -1.5, -1.5,  0.0,  2.5,  3.5,  4.0],
  Electronic:     [4.5,  4.0,  1.0,  0.0, -2.0,  2.0,  1.0,  1.5,  4.0,  5.0],
  Acoustic:       [5.0,  4.5,  3.5,  1.0,  2.0,  1.5,  3.5,  4.0,  3.5,  2.0],
  Loudness:       [6.0,  4.0,  0.0,  0.0, -2.0,  0.0, -1.0, -5.0,  5.0,  1.0],
  'Hip-Hop':      [5.0,  4.0,  3.0,  1.0,  0.0,  0.0,  1.0,  2.0,  3.0,  4.0],
};
// Legacy aliases so stored states using old invented names still resolve.
export const EQ_PRESET_ALIASES: Record<string, string> = {
  Bass: 'Bass Boost',
  Treble: 'Treble Boost',
};

export const PRESET_NAMES = Object.keys(EQ_PRESETS);

// ─── localStorage persistence ─────────────────────────────────────────────────

const STORAGE_KEY = 'sadda_eq_state';

export function loadEqState(): EqState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EQ_STATE };
    const parsed = JSON.parse(raw) as Partial<EqState>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_EQ_STATE.enabled,
      gains: Array.isArray(parsed.gains) && parsed.gains.length === NUM_BANDS
        ? parsed.gains.map((g) => Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, Number(g) || 0)))
        : [...DEFAULT_EQ_STATE.gains],
      // Stale presets (old 6-band set, or pre-parity invented names like
      // 'Bass'/'Treble') resolve through aliases so the dropdown never shows
      // a value it does not carry.
      preset: typeof parsed.preset === 'string'
        ? resolvePresetName(parsed.preset)
        : DEFAULT_EQ_STATE.preset,
    };
  } catch {
    return { ...DEFAULT_EQ_STATE };
  }
}

export function saveEqState(state: EqState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch { /* quota exceeded or private mode */ }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Sonora `Preset::matching`: gains within 0.05 dB per band (returns name or 'Custom'). */
export function detectPreset(gains: number[]): string {
  for (const [name, presetGains] of Object.entries(EQ_PRESETS)) {
    if (presetGains.every((g, i) => Math.abs(g - (gains[i] ?? 0)) < 0.05)) return name;
  }
  return 'Custom';
}

/** Resolve a stored preset name through legacy aliases (old invented names). */
export function resolvePresetName(name: string): string {
  if (name in EQ_PRESETS) return name;
  return EQ_PRESET_ALIASES[name] ?? 'Flat';
}