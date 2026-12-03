import { describe, expect, it } from 'bun:test';
import {
  easeOutCubic,
  easeOutExpo,
  instrumentalGapBefore,
  karaokeWindow,
  lineHasPassed,
  mixColor,
  MOTION_CONTROL_MS,
  primaryKaraokeFade,
  primaryKaraokeVisible,
  progressBetween,
  stillNow,
  sungEndOf,
  swept,
  withAlpha,
  wordShare,
} from './sonoraText';

describe('easings', () => {
  it('ends at 0 and 1', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutExpo(0)).toBe(0);
    expect(easeOutExpo(1)).toBe(1);
  });
});

describe('progressBetween', () => {
  it('clamps and handles zero spans', () => {
    expect(progressBetween(10, 20, 15)).toBe(0.5);
    expect(progressBetween(10, 20, 5)).toBe(0);
    expect(progressBetween(10, 20, 25)).toBe(1);
    expect(progressBetween(10, 10, 10)).toBe(1);
  });
});

describe('swept', () => {
  it('stretches non-tail travel 1.4x with cubic easing', () => {
    expect(swept(1, 2, 1.7, false)).toBeCloseTo(1 - Math.pow(0.5, 3), 9);
  });
  it('snaps past SWEPT and floors short travels at 180ms', () => {
    expect(swept(1, 2, 1.999, true)).toBe(1);
    expect(swept(5, 5.05, 5.2, true)).toBe(1);
    expect(swept(1, 2, 0.5, false)).toBe(0);
  });
});

describe('karaokeWindow', () => {
  const words = [
    { start: 1.2, end: 1.8, text: 'one ' },
    { start: 1.8, end: 2.4, text: 'two' },
  ];
  it('opens the first word at the line start', () => {
    expect(karaokeWindow(1.0, words, 0)).toEqual([1.0, 1.8]);
  });
  it('ends the tail at its sung end', () => {
    expect(karaokeWindow(1.0, words, 1)).toEqual([1.8, 2.4]);
  });
});

describe('wordShare', () => {
  it('fills wide chars linearly', () => {
    const words = [
      { start: 0, end: 1, text: 'hello ' },
      { start: 1, end: 2, text: '世界' },
    ];
    expect(wordShare(0, words, 1, 1.5)).toBe(0.5);
  });
});

describe('gaps and ends', () => {
  const lines = [
    { start: 10, end: 12 },
    { start: 30, end: 32 },
  ];
  it('measures silence before each line', () => {
    expect(instrumentalGapBefore(lines, 0)).toBe(10);
    expect(instrumentalGapBefore(lines, 1)).toBe(18);
  });
  it('prefers the last sung word end', () => {
    expect(sungEndOf({ start: 0, end: 5, words: [{ start: 0, end: 3, text: 'x' }] })).toBe(3);
    expect(lineHasPassed({ start: 0, end: 5 }, 6)).toBe(true);
  });
});

describe('karaoke visibility tail', () => {
  const line = { start: 0, end: 5 };
  it('holds while active plus a Control-span tail', () => {
    expect(primaryKaraokeVisible(line, true, 99)).toBe(true);
    expect(primaryKaraokeVisible(line, false, 5.05)).toBe(true);
    expect(primaryKaraokeVisible(line, false, 6)).toBe(false);
  });
  it('drains the tint over the tail', () => {
    const mid = primaryKaraokeFade(line, false, 5.05);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(primaryKaraokeFade(line, false, 6)).toBe(1);
  });
});

describe('stillNow', () => {
  it('freezes passed and upcoming lines', () => {
    // Passed lines freeze at the end of the fade tail, not the sung end.
    expect(stillNow({ start: 0, end: 5 }, 99)).toBeCloseTo(5 + MOTION_CONTROL_MS / 1000);
    expect(stillNow({ start: 10, end: 12 }, 3)).toBe(10);
    expect(stillNow({ start: 0, end: 5 }, 5.05)).toBe(5.05);
  });

  it('renders passed lines with the sweep fully drained', () => {
    const line = { start: 0, end: 5 };
    const frozen = stillNow(line, 99);
    expect(primaryKaraokeVisible(line, false, frozen)).toBe(false);
    expect(primaryKaraokeFade(line, false, frozen)).toBe(1);
  });
});

describe('colors', () => {
  it('mixes rgba endpoints', () => {
    expect(mixColor('rgba(0,0,0,1)', 'rgba(255,255,255,1)', 0.5)).toBe('rgba(128,128,128,1)');
    expect(mixColor('rgba(255,0,0,1)', 'rgba(255,0,0,0)', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(withAlpha('rgba(10,20,30,1)', 0.4)).toBe('rgba(10,20,30,0.4)');
  });
});
