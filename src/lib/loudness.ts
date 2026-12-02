/**
 * Loudness normalization, Spotify-style.
 *
 * YouTube's per-format `loudnessDb` is RELATIVE: it is how far the track's
 * integrated loudness sits above YouTube's -14 LUFS reference
 * (`loudnessDb = perceptualLoudnessDb - loudnessTargetLkfs`). A track with
 * `loudnessDb = +6` measures -8 LUFS. It is NOT an absolute LUFS value.
 *
 * Spotify's levels (Settings → Volume level):
 *   Quiet  -19 LUFS
 *   Normal -14 LUFS (default, no limiter)
 *   Loud   -11 LUFS (limiter on, so quiet tracks may be boosted)
 */

export type NormalizationLevel = 'off' | 'quiet' | 'normal' | 'loud';

export const NORMALIZATION_LEVELS: readonly NormalizationLevel[] = ['off', 'quiet', 'normal', 'loud'];

/** The reference YouTube measures `loudnessDb` against. */
export const YT_REFERENCE_LUFS = -14;

export const TARGET_LUFS: Record<Exclude<NormalizationLevel, 'off'>, number> = {
  quiet: -19,
  normal: -14,
  loud: -11,
};

/** Max boost (~+12 dB). Only reachable with proven peak headroom, or in Loud mode where the limiter guards clipping. */
export const BOOST_CAP = 4.0;

export const NORMALIZATION_STORAGE_KEY = 'sadda_normalization_level';
export const NORMALIZATION_CHANGE_EVENT = 'sadda:normalization-level';

/**
 * Linear gain that brings a track to the target level.
 *
 * @param loudnessDb YouTube-style relative loudness (dB above -14 LUFS); null = unknown → unity.
 * @param peak Linear sample peak (0..1+) if known. Without it, Quiet/Normal never boost
 *             (no headroom proof). Loud boosts up to BOOST_CAP because the limiter is engaged.
 */
export function normalizationGain(
  loudnessDb: number | null | undefined,
  peak: number | null | undefined,
  level: NormalizationLevel,
): number {
  if (level === 'off') return 1.0;
  if (typeof loudnessDb !== 'number' || !Number.isFinite(loudnessDb)) return 1.0;

  const trackLufs = YT_REFERENCE_LUFS + loudnessDb;
  const gain = Math.pow(10, (TARGET_LUFS[level] - trackLufs) / 20);

  let headroom: number;
  if (level === 'loud') {
    headroom = BOOST_CAP;
  } else if (typeof peak === 'number' && Number.isFinite(peak) && peak > 0) {
    headroom = Math.min(BOOST_CAP, Math.max(1.0, 1 / peak));
  } else {
    headroom = 1.0;
  }

  const out = Math.min(gain, headroom);
  return Number.isFinite(out) && out > 0 ? out : 1.0;
}

export function loadNormalizationLevel(): NormalizationLevel {
  try {
    const v = localStorage.getItem(NORMALIZATION_STORAGE_KEY);
    if (v && (NORMALIZATION_LEVELS as readonly string[]).includes(v)) return v as NormalizationLevel;
  } catch { /* storage unavailable */ }
  return 'normal';
}

/** Persist and notify the live audio graph (same-window `storage` events don't fire). */
export function saveNormalizationLevel(level: NormalizationLevel): void {
  try { localStorage.setItem(NORMALIZATION_STORAGE_KEY, level); } catch { /* storage unavailable */ }
  try { window.dispatchEvent(new CustomEvent<NormalizationLevel>(NORMALIZATION_CHANGE_EVENT, { detail: level })); } catch { /* no window */ }
}
