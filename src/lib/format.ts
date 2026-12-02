/**
 * Canonical formatting helpers — single source of truth for duration strings.
 *
 * `formatDuration` used to be inlined in soundcloudService, youtubeService,
 * trackDedup, TrackRow and PlayerContext (`bcDuration`). All callers should
 * import from `lib/format`.
 */

/** `m:ss` for a seconds value (e.g. 185 → "3:05"). NaN/negative → "0:00". */
export function formatDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const rem = Math.floor(seconds % 60);
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

/** `m:ss` for an optional seconds value; `fallback` when missing. */
export function formatDurationSec(sec?: number | null, fallback = '--:--'): string {
  return sec == null ? fallback : formatDuration(sec);
}

/** Seconds for a track: `durationSec` when known, else parsed from its `m:ss` / `h:mm:ss` label. */
export function trackDurationSeconds(track: { durationSec?: number; d?: string }): number {
  if (track.durationSec) return track.durationSec;
  if (!track.d) return 0;
  const parts = track.d.split(':').map(Number);
  if (parts.some((p) => isNaN(p))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

/** Total runtime of a track list in seconds (single pass). */
export function totalDurationSeconds(tracks: readonly { durationSec?: number; d?: string }[]): number {
  let total = 0;
  for (const t of tracks) total += trackDurationSeconds(t);
  return total;
}
