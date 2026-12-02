import { Track } from '../../types';
import { rampGain } from '../../lib/volumeUtils';
import { playbackTrackKey } from '../../utils/identity';
import { createLogger } from '../../utils/logger';
import { type StreamFailureReason } from '../../utils/backend/audio';
import { ShuffleStyle } from '../bridges';

export const log = createLogger('Player');

/** HTMLMediaElement `MediaError.code` → readable name for the log. */
export const MEDIA_ERROR_KINDS: Record<number, string> = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
};

/**
 * Single earned-play gate (Sonora `Play::earned` parity): duration >= 30s AND
 * the play reached 240s OR half the track. One helper for both the live
 * timeupdate path and the end-of-track path so thresholds can never drift.
 */
export function isPlayEarned(elapsedSec: number, durationSec: number): boolean {
  if (!Number.isFinite(elapsedSec) || !Number.isFinite(durationSec)) return false;
  if (durationSec < 30 || elapsedSec < 0) return false;
  return elapsedSec >= 240 || elapsedSec * 2 >= durationSec;
}

export function pickShuffledTrackIndex(
  q: Track[],
  currentIndex: number,
  history: string[],
  style: ShuffleStyle
): number {
  if (q.length <= 1) return 0;

  if (style === 'standard') {
    let randIdx = Math.floor(Math.random() * q.length);
    if (randIdx === currentIndex) {
      randIdx = (currentIndex + 1) % q.length;
    }
    return randIdx;
  }

  // Fewer repeats: weighted selection against recently played items
  const windowSize = Math.max(2, Math.min(20, Math.floor(q.length * 0.35)));
  const recentHistoryWindow = history.slice(-windowSize);

  const weights: number[] = q.map((track, idx) => {
    if (idx === currentIndex) return 0; // Avoid repeating current track immediately
    const key = playbackTrackKey(track);
    const histIdx = recentHistoryWindow.lastIndexOf(key);
    if (histIdx !== -1) {
      // Recent track: weight scales down based on recency
      const recencyRatio = (histIdx + 1) / recentHistoryWindow.length;
      return Math.max(0.02, 0.25 - recencyRatio * 0.2);
    }
    return 1.0; // Unplayed / outside recent window gets full weight
  });

  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0) {
    return (currentIndex + 1) % q.length;
  }

  let randomVal = Math.random() * totalWeight;
  for (let i = 0; i < weights.length; i++) {
    randomVal -= weights[i];
    if (randomVal <= 0) {
      return i;
    }
  }

  return (currentIndex + 1) % q.length;
}

// Sonora audio.rs `RAMP` (25ms): audio-element volume changes glide instead of
// jumping so they never click. HTMLMediaElement has no GainNode, so we
// step-tween with requestAnimationFrame over the same 25ms window; a newer
// ramp for the same element cancels the previous one.
export const RAMP_MS = 25;
export const activeVolumeRamps = new WeakMap<HTMLAudioElement, number>();
export function rampAudioVolume(el: HTMLAudioElement, target: number): void {
  const running = activeVolumeRamps.get(el);
  if (running !== undefined) cancelAnimationFrame(running);
  if (!Number.isFinite(el.volume) || Math.abs(el.volume - target) < 1e-4) {
    el.volume = target;
    activeVolumeRamps.delete(el);
    return;
  }
  const from = el.volume;
  const started = performance.now();
  const step = (now: number): void => {
    // rAF passes the frame START time, which can be earlier than the
    // performance.now() above — rampGain clamps that negative delta so the
    // gain can never leave [0,1] (an out-of-range .volume assignment throws).
    const elapsed = now - started;
    el.volume = rampGain(from, target, elapsed, RAMP_MS);
    // Stop on elapsed time, not on equality: from + (target-from) is not
    // bit-exact at t=1 for every pair of floats.
    if (elapsed >= RAMP_MS) { activeVolumeRamps.delete(el); return; }
    activeVolumeRamps.set(el, requestAnimationFrame(step));
  };
  activeVolumeRamps.set(el, requestAnimationFrame(step));
}

/**
 * What the player is waiting for before sound comes out:
 * - `idle`: nothing (playing, paused or stopped).
 * - `resolving`: looking for a stream URL for the current track.
 * - `buffering`: the stream is set on the audio element and the player is
 *   waiting for the first audio (or for more data after a mid-play stall).
 */
export type AudioLoadPhase = 'idle' | 'resolving' | 'buffering';

/**
 * A playback failure the player bar keeps on screen until the user retries,
 * dismisses it, or another track starts. Toasts disappear after a few
 * seconds, which made "why did nothing play?" hard to answer.
 */
export interface PlaybackError {
  /**
   * - `no-source`: no playable stream was found.
   * - `playback-failed`: a stream was found but the audio element refused it.
   * - `stopped-after-failures`: several tracks failed in a row, so playback stopped.
   */
  kind: 'no-source' | 'playback-failed' | 'stopped-after-failures';
  trackTitle: string;
  /** Set for `no-source`: why the resolver gave up. */
  reason?: StreamFailureReason;
}

