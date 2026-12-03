import { describe, it, expect } from 'bun:test';
import { cleanSearchHistory, pushSearchHistory } from './searchHistory';

describe('pushSearchHistory', () => {
  it('puts the new query first', () => {
    expect(pushSearchHistory(['adele'], 'coldplay')).toEqual(['coldplay', 'adele']);
  });
  it('replaces the latest entry when the user kept typing it', () => {
    expect(pushSearchHistory(['adele hell', 'queen'], 'Adele Hello')).toEqual(['Adele Hello', 'queen']);
  });
  it('keeps older entries that merely share a prefix', () => {
    expect(pushSearchHistory(['coldplay', 'queen'], 'queens of the stone age')).toEqual(['queens of the stone age', 'coldplay', 'queen']);
  });
  it('keeps a longer earlier query when the new one is shorter', () => {
    expect(pushSearchHistory(['adele hello'], 'adele')).toEqual(['adele', 'adele hello']);
  });
  it('dedupes case-insensitively and moves the entry to the front', () => {
    expect(pushSearchHistory(['queen', 'Adele'], 'adele')).toEqual(['adele', 'queen']);
  });
  it('returns the same reference for a no-op', () => {
    const prev = ['adele', 'queen'];
    expect(pushSearchHistory(prev, 'ADELE ')).toBe(prev);
    expect(pushSearchHistory(prev, '   ')).toBe(prev);
  });
  it('caps the length', () => {
    expect(pushSearchHistory(['a1', 'a2', 'a3'], 'b', 3)).toEqual(['b', 'a1', 'a2']);
  });
});

describe('cleanSearchHistory', () => {
  it('collapses keystroke chains left by older builds', () => {
    expect(cleanSearchHistory(['adele hello', 'adele hell', 'adele hel', 'adel', 'queen', 'que', 'q'])).toEqual(['adele hello', 'queen']);
  });
  it('keeps unrelated and non-adjacent entries', () => {
    expect(cleanSearchHistory(['queens of the stone age', 'coldplay', 'queen'])).toEqual(['queens of the stone age', 'coldplay', 'queen']);
  });
  it('drops blanks, non-strings and case-insensitive duplicates', () => {
    expect(cleanSearchHistory(['Adele', ' ', 'adele', 42 as unknown as string, 'queen'])).toEqual(['Adele', 'queen']);
  });
});
