import { describe, expect, it } from 'bun:test';
import { rampGain } from './volumeUtils';

/**
 * The player glides volume changes over ~25 ms. The animation frame's
 * timestamp can be *earlier* than the performance.now() captured when the
 * ramp was scheduled (the rAF callback receives the frame start time), which
 * used to make the interpolation factor negative and push the gain outside
 * [0, 1] — an uncaught DOMException on HTMLMediaElement.volume.
 */
describe('rampGain', () => {
  it('never leaves the [0,1] gain range, even with a negative elapsed time', () => {
    expect(rampGain(0.9, 0.2, -20, 25)).toBeCloseTo(0.9, 5);
    expect(rampGain(0.2, 0.9, -20, 25)).toBeCloseTo(0.2, 5);
  });

  it('interpolates linearly inside the ramp window and clamps at the end', () => {
    expect(rampGain(0, 1, 12.5, 25)).toBeCloseTo(0.5, 5);
    expect(rampGain(0, 1, 25, 25)).toBe(1);
    expect(rampGain(0, 1, 9999, 25)).toBe(1);
  });
});
