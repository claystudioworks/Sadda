import { describe, expect, it, afterEach, mock } from 'bun:test';

// Guard for perf F12: kv wrappers hit the right commands (or noop on web).
const invokeMock = mock();

mock.module('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));

import { kvGet, kvSet, kvDelete } from './library';

afterEach(() => {
  try {
    delete (globalThis as Record<string, unknown>).window;
  } catch { /* noop */ }
});

describe('kv wrappers (F12)', () => {
  it('kvSet/kvGet round-trip through app_kv_* commands', async () => {
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    await kvSet('user1', 'playlists-full', '{"a":1}');
    expect(invokeMock).toHaveBeenCalledWith('app_kv_set', {
      userId: 'user1',
      key: 'playlists-full',
      value: '{"a":1}',
    });
    invokeMock.mockResolvedValue('{"a":1}');
    await expect(kvGet('user1', 'playlists-full')).resolves.toBe('{"a":1}');
    expect(invokeMock).toHaveBeenCalledWith('app_kv_get', { userId: 'user1', key: 'playlists-full' });
    await kvDelete('user1', 'playlists-full');
    expect(invokeMock).toHaveBeenCalledWith('app_kv_delete', { userId: 'user1', key: 'playlists-full' });
  });

  it('noops outside Tauri (localStorage stays the web store)', async () => {
    invokeMock.mockReset();
    await expect(kvGet('user1', 'k')).resolves.toBeNull();
    await expect(kvSet('user1', 'k', 'v')).resolves.toBe(false);
    await kvDelete('user1', 'k');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('empty user id never touches IPC (account scoping guard)', async () => {
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
    invokeMock.mockReset();
    await expect(kvGet('', 'k')).resolves.toBeNull();
    await expect(kvSet('', 'k', 'v')).resolves.toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
