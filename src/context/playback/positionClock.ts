import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Timestamped playback position, the way Spotify's ContextPlayer reports it:
 * a snapshot `{ position, timestamp, rate, playing }` that changes only on
 * real transitions (play, pause, buffer, seek, rate, track change). Readers
 * extrapolate `position + (now - timestamp) * rate` themselves, so nothing
 * has to push a clock through React state.
 *
 * Producers: `usePlaybackAudioElement` anchors from the `<audio>` element on
 * media events (and silently re-anchors on `timeupdate` to absorb drift);
 * PlaybackContext's `setElapsedTime` freezes it at programmatic resets.
 *
 * Subscribers are notified only on discontinuities, never per tick.
 */
export interface PositionSnapshot {
  /** Seconds into the track at `timestamp`. */
  position: number;
  /** `performance.now()` ms when `position` was measured. */
  timestamp: number;
  /** Playback rate (1 = normal). */
  rate: number;
  /** True while audio is actually advancing (playing and not buffering). */
  playing: boolean;
  /** Track length in seconds, 0 when unknown. */
  duration: number;
}

/** Re-anchors closer than this to the extrapolated position are silent. */
export const DRIFT_TOLERANCE_SEC = 0.25;

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const initialSnapshot = (): PositionSnapshot => ({
  position: 0,
  timestamp: now(),
  rate: 1,
  playing: false,
  duration: 0,
});

let snapshot: PositionSnapshot = initialSnapshot();
let version = 0;
const listeners = new Set<() => void>();

/** Position implied by `s` at time `at`, clamped to [0, duration]. */
export function extrapolatePosition(s: PositionSnapshot, at: number = now()): number {
  const raw = s.playing ? s.position + ((at - s.timestamp) / 1000) * s.rate : s.position;
  const floored = Math.max(0, raw);
  return s.duration > 0 ? Math.min(floored, s.duration) : floored;
}

export function getPositionSnapshot(): PositionSnapshot {
  return snapshot;
}

/** Live playback position in seconds (fractional). */
export function getLivePosition(): number {
  return extrapolatePosition(snapshot);
}

export function getPlaybackDuration(): number {
  return snapshot.duration;
}

function getVersion(): number {
  return version;
}

export function subscribePosition(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Replace parts of the snapshot. Omitted `position` keeps the currently
 * extrapolated position (so `{ playing: false }` freezes where it is).
 * Listeners fire only when something observable changed.
 */
export function publishPosition(
  next: Partial<Omit<PositionSnapshot, 'timestamp'>>,
  at: number = now(),
): void {
  const prev = snapshot;
  const live = extrapolatePosition(prev, at);
  const merged: PositionSnapshot = {
    position: next.position ?? live,
    timestamp: at,
    rate: next.rate ?? prev.rate,
    playing: next.playing ?? prev.playing,
    duration: next.duration ?? prev.duration,
  };
  if (!Number.isFinite(merged.position) || merged.position < 0) merged.position = 0;
  if (!Number.isFinite(merged.duration) || merged.duration < 0) merged.duration = 0;
  if (!Number.isFinite(merged.rate) || merged.rate <= 0) merged.rate = 1;

  const changed =
    merged.playing !== prev.playing ||
    merged.rate !== prev.rate ||
    merged.duration !== prev.duration ||
    Math.abs(merged.position - live) > DRIFT_TOLERANCE_SEC;

  snapshot = merged;
  if (changed) {
    version += 1;
    listeners.forEach((l) => l());
  }
}

/** HTMLMediaElement.HAVE_FUTURE_DATA — enough buffered to keep advancing. */
const HAVE_FUTURE_DATA = 3;

/** Anchor the snapshot to what the media element is doing right now. */
export function anchorFromMedia(media: HTMLMediaElement): void {
  publishPosition({
    position: media.currentTime || 0,
    rate: media.playbackRate || 1,
    playing:
      !media.paused && !media.ended && !media.seeking && media.readyState >= HAVE_FUTURE_DATA,
  });
}

/** Test-only: restore the initial snapshot and drop listeners. */
export function resetPositionClockForTests(): void {
  snapshot = initialSnapshot();
  version = 0;
  listeners.clear();
}

/**
 * Re-renders the caller on snapshot transitions only. Use for UI that
 * needs `playing`/`duration` but not a moving position.
 */
export function usePositionSnapshot(): PositionSnapshot {
  useSyncExternalStore(subscribePosition, getVersion, getVersion);
  return snapshot;
}

/** Track duration in seconds; re-renders only when it changes. */
export function usePlaybackDuration(): number {
  return useSyncExternalStore(subscribePosition, getPlaybackDuration, getPlaybackDuration);
}

/**
 * Live position for a small, isolated component (seekbar, time label).
 * While playing it re-renders at `hz` (skipped while the window is hidden);
 * while paused or buffering it re-renders only on transitions. Keep callers
 * small: everything under them re-renders at `hz`.
 */
export function useLivePosition(hz = 10): number {
  const { playing } = usePositionSnapshot();
  const [, setFrame] = useState(0);
  useEffect(() => {
    if (!playing || hz <= 0) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setFrame((f) => (f + 1) % 1_000_000);
    }, 1000 / hz);
    return () => window.clearInterval(id);
  }, [playing, hz]);
  return getLivePosition();
}
