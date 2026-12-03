import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  OUTPUT_DEVICE_KEY,
  PLAYBACK_SPEED_KEY,
  getPlaybackSpeed,
  normalizeSpeed,
  registerAudioContext,
  registerMediaElement,
  resetOutputPrefsForTests,
  setOutputDevice,
  setPlaybackSpeed,
} from './outputPrefs';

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
  resetOutputPrefsForTests();
  delete (globalThis as { localStorage?: Storage }).localStorage;
});

const fakeElement = () => {
  const el = { playbackRate: 1, defaultPlaybackRate: 1, setSinkId: mock(async () => {}) };
  return el as unknown as HTMLMediaElement & { setSinkId: ReturnType<typeof mock> };
};

describe('normalizeSpeed', () => {
  it('accepts supported speeds and falls back to 1x', () => {
    expect(normalizeSpeed(1.5)).toBe(1.5);
    expect(normalizeSpeed('0.75')).toBe(0.75);
    expect(normalizeSpeed(3)).toBe(1);
    expect(normalizeSpeed('abc')).toBe(1);
  });
});

describe('playback speed', () => {
  it('persists and applies to registered elements, including defaultPlaybackRate', () => {
    const el = fakeElement();
    registerMediaElement(el);
    setPlaybackSpeed(1.25);
    expect(getPlaybackSpeed()).toBe(1.25);
    expect(el.playbackRate).toBe(1.25);
    expect(el.defaultPlaybackRate).toBe(1.25);
  });

  it('applies the saved speed to elements registered later', () => {
    localStorage.setItem(PLAYBACK_SPEED_KEY, '2');
    const el = fakeElement();
    registerMediaElement(el);
    expect(el.playbackRate).toBe(2);
  });

  it('clears storage at 1x', () => {
    setPlaybackSpeed(1.5);
    setPlaybackSpeed(1);
    expect(localStorage.getItem(PLAYBACK_SPEED_KEY)).toBeNull();
  });
});

describe('output device', () => {
  it('switches elements and the DSP audio context', async () => {
    const el = fakeElement();
    const ctx = { setSinkId: mock(async () => {}) } as unknown as AudioContext & { setSinkId: ReturnType<typeof mock> };
    registerMediaElement(el);
    registerAudioContext(ctx);
    await expect(setOutputDevice('dev-1')).resolves.toBe(true);
    expect(el.setSinkId).toHaveBeenCalledWith('dev-1');
    expect(ctx.setSinkId).toHaveBeenCalledWith('dev-1');
    expect(localStorage.getItem(OUTPUT_DEVICE_KEY)).toBe('dev-1');
  });

  it('falls back to the default when the device is rejected', async () => {
    const el = fakeElement();
    el.setSinkId.mockImplementationOnce(async () => { throw new Error('NotFoundError'); });
    registerMediaElement(el);
    await expect(setOutputDevice('gone')).resolves.toBe(false);
    expect(el.setSinkId).toHaveBeenLastCalledWith('');
  });

  it('applies a saved device to newly registered elements', () => {
    localStorage.setItem(OUTPUT_DEVICE_KEY, 'dev-2');
    const el = fakeElement();
    registerMediaElement(el);
    expect(el.setSinkId).toHaveBeenCalledWith('dev-2');
  });
});
