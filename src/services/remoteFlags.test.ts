import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

mock.module('./supabaseClient', () => ({ isCloudConfigured: () => false, supabase: {} }));

import {
  REMOTE_FLAGS_CACHE_KEY,
  applyDisabledSources,
  getDisabledSources,
  isStreamSourceDisabled,
  parseDisabledSources,
  resetRemoteFlagsForTests,
} from './remoteFlags';

beforeEach(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  } as Storage;
});
afterEach(() => {
  resetRemoteFlagsForTests();
  delete (globalThis as { localStorage?: Storage }).localStorage;
});

describe('parseDisabledSources', () => {
  it('keeps known tiers, case-insensitively, without duplicates', () => {
    expect(parseDisabledSources(['Engine', 'soundcloud', 'engine', 'bogus', 7, null])).toEqual(['engine', 'soundcloud']);
  });
  it('ignores non-arrays', () => {
    expect(parseDisabledSources('engine')).toEqual([]);
    expect(parseDisabledSources(null)).toEqual([]);
  });
});

describe('applyDisabledSources', () => {
  it('switches sources off and back on, and caches the value', () => {
    applyDisabledSources(['engine']);
    expect(isStreamSourceDisabled('engine')).toBe(true);
    expect(isStreamSourceDisabled('soundcloud')).toBe(false);
    expect(JSON.parse(localStorage.getItem(REMOTE_FLAGS_CACHE_KEY)!).disabledSources).toEqual(['engine']);
    applyDisabledSources([]);
    expect(getDisabledSources()).toEqual([]);
    expect(isStreamSourceDisabled('engine')).toBe(false);
  });
});
