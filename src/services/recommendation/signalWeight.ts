/**
 * Signal weighting — spec §2.3 + §10
 * Single source of truth for how raw listening behaviour becomes a strength value
 * fed into every algorithm. Never use raw play counts alone.
 */

export interface SignalParams {
  msPlayed: number;
  durationMs: number;
  skipped?: boolean;
  liked?: boolean;
  addedToPlaylist?: boolean;
  followed?: boolean;
  repeatCount?: number; // repeat plays within 24h, 0..4 (0.5 per repeat capped 2.0)
  completionPct?: number;
}

/**
 * Base completion weight (before bonuses):
 *  skipped           → -1.0
 *  completion > 0.9  →  1.0
 *  completion > 0.5  →  0.6
 *  else              →  0.2
 */
export function baseCompletionWeight(msPlayed: number, durationMs: number, skipped?: boolean): number {
  if (skipped) return -1.0;
  const pct = durationMs > 0 ? msPlayed / durationMs : 0;
  if (pct > 0.9) return 1.0;
  if (pct > 0.5) return 0.6;
  return 0.2;
}

/**
 * Full signal_weight per spec:
 *  +2.0 if liked
 *  +1.5 if added_to_playlist
 *  +1.0 if artist followed
 *  +0.5 per repeat play within 24h (capped at +2.0)
 */
export function signalWeight(params: SignalParams): number {
  const { msPlayed, durationMs, liked, addedToPlaylist, followed, repeatCount } = params;
  // Auto-detect skipped when not explicitly provided (spec: ms_played < 30000 && pct < 0.5)
  let skipped = params.skipped;
  if (skipped === undefined) {
    const pct = durationMs > 0 ? msPlayed / durationMs : 0;
    skipped = msPlayed < 30_000 && pct < 0.5;
  }
  let w = baseCompletionWeight(msPlayed, durationMs, skipped);
  if (liked) w += 2.0;
  if (addedToPlaylist) w += 1.5;
  if (followed) w += 1.0;
  if (repeatCount && repeatCount > 0) w += Math.min(repeatCount * 0.5, 2.0);
  return w;
}

/** Recency decay: 0.5 ^ (days_since / halfLifeDays) */
export function recencyDecay(daysSince: number, halfLifeDays: number): number {
  return Math.pow(0.5, Math.max(0, daysSince) / halfLifeDays);
}

/** Blend score: α*CF + (1-α)*CBF, α 0.2..0.8 by data volume. Canonical impl in lib/math.ts. */
export { blendScore, blendAlpha } from '../../lib/math';
