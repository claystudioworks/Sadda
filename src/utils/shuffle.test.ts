import { describe, expect, it } from 'bun:test';
import { shuffled } from './shuffle';

describe('shuffled', () => {
  it('returns a permutation without mutating the input', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = shuffled(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...out].sort((a, b) => a - b)).toEqual(input);
  });

  it('handles empty and single-item lists', () => {
    expect(shuffled([])).toEqual([]);
    expect(shuffled(['a'])).toEqual(['a']);
  });

  it('gives every item a fair chance at the first slot', () => {
    // The old `sort(() => Math.random() - 0.5)` skewed the first slot
    // heavily on V8; Fisher–Yates must stay near 1/n for each item.
    const n = 10;
    const runs = 20_000;
    const firstCounts = new Array(n).fill(0);
    const items = Array.from({ length: n }, (_, i) => i);
    for (let r = 0; r < runs; r++) firstCounts[shuffled(items)[0]]++;
    for (const c of firstCounts) {
      expect(c / runs).toBeGreaterThan(0.08);
      expect(c / runs).toBeLessThan(0.12);
    }
  });
});
