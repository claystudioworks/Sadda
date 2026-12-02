/**
 * Perceptual Volume Utilities
 *
 * Human hearing is logarithmic (measured in decibels). A raw linear mapping
 * of slider 0–100 → gain 0–1 means most usable range is crammed into the
 * bottom 10%, making even 1% feel very loud.
 *
 * This module converts between a **perceptual slider value** (0–100, what the
 * UI shows and stores) and the **actual audio gain** (0–1.0) that is applied
 * to the HTMLAudioElement, using the well-established equal-loudness curve:
 *
 *   gain = (sliderValue / 100) ^ 3
 *
 * Cubic (power = 3) is the standard used by modern DAWs and streaming apps:
 * - 100% slider → 1.00  gain  (full volume)
 * -  50% slider → 0.125 gain  (≈ −18 dB, sounds like ~"half volume" perceptually)
 * -  10% slider → 0.001 gain  (≈ −60 dB, genuinely quiet)
 * -   1% slider → 0.000001 gain (nearly silent)
 *
 * References:
 *  - W3C Web Audio spec §6.1 "Perceptual volume" recommendations
 *  - JUCE AudioDeviceManager volume curve (cubic law)
 *  - Spotify/Apple Music UI volume curve reverse-engineering
 */

/** Exponent for the perceptual curve. 3.0 = cubic (recommended). */
const CURVE_EXPONENT = 3;

/**
 * Convert a UI slider value (0–100) to an HTMLAudioElement-compatible gain (0–1).
 *
 * @param sliderValue - Integer from 0 to 100 (as shown in the UI)
 * @returns Gain in [0, 1] suitable for `audioElement.volume`
 */
export function sliderToGain(sliderValue: number): number {
  const clamped = Math.max(0, Math.min(100, sliderValue));
  if (clamped === 0) return 0;
  return Math.pow(clamped / 100, CURVE_EXPONENT);
}

/**
 * Interpolated gain during a volume ramp.
 *
 * `elapsedMs` comes from a requestAnimationFrame timestamp minus the
 * performance.now() taken when the ramp was scheduled. That delta can be
 * NEGATIVE (the frame timestamp is the frame start), so the factor is clamped
 * on both sides: without the lower clamp the gain overshoots [0,1] and
 * assigning it to HTMLMediaElement.volume throws.
 */
export function rampGain(from: number, target: number, elapsedMs: number, rampMs: number): number {
  const t = Math.min(1, Math.max(0, elapsedMs / rampMs));
  return from + (target - from) * t;
}
