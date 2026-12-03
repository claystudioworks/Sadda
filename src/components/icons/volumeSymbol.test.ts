import { describe, expect, it } from 'vitest';
import { volumeSymbol } from './volumeSymbol';

describe('volumeSymbol', () => {
  it.each([
    [0, 'speaker.slash.fill'],
    [1, 'speaker.fill'],
    [9, 'speaker.fill'],
    [10, 'speaker.1.fill'],
    [33, 'speaker.1.fill'],
    [34, 'speaker.2.fill'],
    [66, 'speaker.2.fill'],
    [67, 'speaker.3.fill'],
    [100, 'speaker.3.fill'],
  ])('maps %s percent to %s', (level, symbol) => {
    expect(volumeSymbol(level)).toBe(symbol);
  });
});
