import { Track } from '../types';

/**
 * Extracts a reliable numerical timestamp (milliseconds since epoch) from a track.
 * Checks dateAdded -> playedAt -> playlistCreatedAt -> fallback.
 */
export function getTrackTimestamp(
  track: Track,
  fallbackDateStr?: string,
  index: number = 0
): number {
  if (track.dateAdded) {
    const ts = new Date(track.dateAdded).getTime();
    if (!isNaN(ts) && ts > 0) return ts;
    const num = Number(track.dateAdded);
    if (!isNaN(num) && num > 0) return num > 1e11 ? num : num * 1000;
  }

  if (track.playedAt) {
    const ts = new Date(track.playedAt).getTime();
    if (!isNaN(ts) && ts > 0) return ts;
  }

  if (fallbackDateStr) {
    const ts = new Date(fallbackDateStr).getTime();
    if (!isNaN(ts) && ts > 0) {
      return ts - (index * 1000);
    }
  }

  // Deterministic stable fallback so sorting remains reproducible
  return Date.now() - (index * 60000);
}
