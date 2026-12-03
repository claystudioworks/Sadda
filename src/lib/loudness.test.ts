import { describe, it, expect } from 'bun:test';
import { normalizationGain } from './loudness';

const db = (g: number) => 20 * Math.log10(g);

describe('normalizationGain', () => {
  it('treats loudnessDb as relative to -14 LUFS (a +6 track gets -6 dB at Normal, not -20 dB)', () => {
    expect(db(normalizationGain(6, null, 'normal'))).toBeCloseTo(-6, 5);
  });

  it('leaves a track already at the reference untouched at Normal', () => {
    expect(normalizationGain(0, null, 'normal')).toBeCloseTo(1, 6);
  });

  it('applies the Quiet and Loud targets', () => {
    expect(db(normalizationGain(6, null, 'quiet'))).toBeCloseTo(-11, 5);
    expect(db(normalizationGain(6, null, 'loud'))).toBeCloseTo(-3, 5);
  });

  it('never boosts at Normal without peak headroom', () => {
    expect(normalizationGain(-4.5, null, 'normal')).toBe(1);
  });

  it('boosts at Normal only into proven headroom', () => {
    // peak 0.5 → 6 dB headroom; track needs +4.5 dB
    expect(db(normalizationGain(-4.5, 0.5, 'normal'))).toBeCloseTo(4.5, 5);
    // peak 0.9 → ~0.9 dB headroom caps the boost
    expect(normalizationGain(-4.5, 0.9, 'normal')).toBeCloseTo(1 / 0.9, 6);
  });

  it('boosts in Loud mode (limiter-protected) up to the cap', () => {
    expect(db(normalizationGain(-4.5, null, 'loud'))).toBeCloseTo(7.5, 5);
    expect(normalizationGain(-20, null, 'loud')).toBe(4);
  });

  it('returns unity when off or loudness unknown', () => {
    expect(normalizationGain(6, null, 'off')).toBe(1);
    expect(normalizationGain(null, null, 'normal')).toBe(1);
    expect(normalizationGain(NaN, null, 'normal')).toBe(1);
  });
});
