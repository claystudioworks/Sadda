import type { Track } from '../../types';

/**
 * Queue rules modelled on Spotify's ContextPlayer (reverse-engineered from
 * the desktop client's `PlayerState`: a *context* — album, playlist, radio —
 * plus a separate *user queue* that plays before the context resumes, and
 * `restrictions` that tell the UI which controls are unavailable).
 *
 * Sadda keeps one flat `Track[]` (Jam sync, persistence and the queue UI all
 * depend on it); user-queued entries are flagged `queuedByUser` and kept as a
 * contiguous block right after the current track.
 */

export type RepeatMode = 'off' | 'all' | 'one';

/** Where "Add to queue" inserts: after the current track and any user-queued block. */
export function userQueueInsertIndex(queue: readonly Track[], currentIndex: number): number {
  let at = Math.min(queue.length, Math.max(0, currentIndex + 1));
  while (at < queue.length && queue[at]?.queuedByUser) at += 1;
  return at;
}

/** True when `next` is the same queue the player already holds (navigation, not a new context). */
export function isSameQueue(next: readonly Track[], current: readonly Track[]): boolean {
  if (next === current) return true;
  if (next.length !== current.length || next.length === 0) return false;
  return next.every((t, i) => !!t.queueSlotId && t.queueSlotId === current[i]?.queueSlotId);
}

/**
 * Starting a new context keeps the user's upcoming queued tracks: they are
 * re-inserted right after the new starting track (Spotify behaviour).
 */
export function carryOverUserQueue(
  oldQueue: readonly Track[],
  oldIndex: number,
  newQueue: readonly Track[],
  newIndex: number,
): Track[] {
  const pending = oldQueue.slice(Math.max(0, oldIndex + 1)).filter((t) => t.queuedByUser);
  if (pending.length === 0) return [...newQueue];
  const present = new Set(newQueue.map((t) => t.queueSlotId).filter(Boolean));
  const carried = pending.filter((t) => !t.queueSlotId || !present.has(t.queueSlotId));
  if (carried.length === 0) return [...newQueue];
  const at = Math.min(newQueue.length, Math.max(0, newIndex + 1));
  return [...newQueue.slice(0, at), ...carried, ...newQueue.slice(at)];
}

/**
 * Index to play after `index`, or null when playback should stop.
 * A user-queued track always plays next, even in shuffle.
 */
export function nextQueueIndex(
  queue: readonly Track[],
  index: number,
  opts: { repeat: RepeatMode; shuffle: boolean; pickShuffled: () => number; hideExplicit?: boolean },
): number | null {
  const length = queue.length;
  if (length === 0) return null;
  const canPlay = (i: number) => !!queue[i] && !(opts.hideExplicit && queue[i].explicit);

  const next = index + 1;
  if (queue[next]?.queuedByUser && canPlay(next)) return next;

  if (opts.shuffle && length > 1) {
    const start = opts.pickShuffled();
    // If the shuffle pick is blocked, look for another eligible slot without
    // silently repeating the current track.
    for (let offset = 0; offset < length; offset++) {
      const candidate = (start + offset) % length;
      if (candidate !== index && canPlay(candidate)) return candidate;
    }
  }

  // Filtering must not wrap a sequential queue when repeat is off.
  const end = opts.repeat === 'off' ? length : next + length;
  for (let i = next; i < end; i++) {
    const candidate = i % length;
    if (canPlay(candidate)) return candidate;
  }
  return null;
}

/** Spotify-style `restrictions`: can the Next control do anything right now? */
export function canSkipNext(
  queue: readonly Track[],
  index: number,
  repeat: RepeatMode,
  shuffle: boolean,
): boolean {
  return nextQueueIndex(queue, index, {
    repeat, shuffle, pickShuffled: () => index === 0 ? 1 : 0,
  }) !== null;
}

/** Seconds into a track after which Previous restarts it instead of going back. */
export const PREVIOUS_RESTART_THRESHOLD_SEC = 3;

/**
 * Previous: restart the current track when more than a few seconds in, or
 * when there is nothing before it (first track, repeat off).
 */
export function shouldRestartOnPrevious(
  positionSec: number,
  index: number,
  repeat: RepeatMode,
  shuffle: boolean,
): boolean {
  if (positionSec > PREVIOUS_RESTART_THRESHOLD_SEC) return true;
  return index <= 0 && repeat === 'off' && !shuffle;
}
