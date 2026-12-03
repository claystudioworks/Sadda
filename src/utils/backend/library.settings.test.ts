import { describe, expect, it, beforeEach, afterEach, mock } from 'bun:test';

// Guard for perf F4: reading N settings costs exactly ONE invoke
// (invoke-count budget for the Settings-open flow).
const invokeMock = mock();

mock.module('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));

import { getAppSettings, getAppSetting } from './library';

const TAURI_FLAG = '__TAURI_INTERNALS__';

beforeEach(() => {
  invokeMock.mockReset();
});

afterEach(() => {
  try {
    delete (globalThis as Record<string, unknown>).window;
  } catch { /* noop */ }
  try {
    delete (globalThis as Record<string, unknown>).localStorage;
  } catch { /* noop */ }
});

describe('getAppSettings batch (F4)', () => {
  it('issues a single get_app_settings invoke for N keys', async () => {
    (globalThis as Record<string, unknown>).window = { [TAURI_FLAG]: {} };
    invokeMock.mockResolvedValue({ a: '1', b: null, c: '3' });
    const out = await getAppSettings(['a', 'b', 'c']);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('get_app_settings', { keys: ['a', 'b', 'c'] });
    expect(out).toEqual({ a: '1', b: null, c: '3' });
  });

  it('falls back to localStorage per key outside Tauri', async () => {
    const store: Record<string, string> = { sadda_setting_x: '42' };
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v; },
      removeItem: (k: string) => { delete store[k]; },
    };
    const out = await getAppSettings(['x', 'missing']);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(out).toEqual({ x: '42', missing: null });
  });

  it('single-key getAppSetting still works (no behavior change)', async () => {
    (globalThis as Record<string, unknown>).window = { [TAURI_FLAG]: {} };
    invokeMock.mockResolvedValue('v');
    await expect(getAppSetting('k')).resolves.toBe('v');
    expect(invokeMock).toHaveBeenCalledWith('get_app_setting', { key: 'k' });
  });
});
