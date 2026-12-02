import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The user's Last.fm API key is read asynchronously from settings at app
 * start. Calls must WAIT for that read instead of failing with "API key is
 * not configured" while it is in flight — a scrobble fired in the first
 * seconds after launch used to be silently lost.
 */
const mocks = vi.hoisted(() => {
  let releaseKey!: (key: string) => void;
  const settingsLoad = new Promise<string>((resolve) => {
    releaseKey = resolve;
  });
  return { settingsLoad, releaseKey: (k: string) => releaseKey(k) };
});

vi.mock('../utils/tauriBackend', () => ({
  isTauriEnvironment: () => true,
  TauriBackendService: {
    getAppSetting: vi.fn(() => mocks.settingsLoad),
  },
}));

import { lfmSignedPost } from './lastfmClient';

describe('signed calls wait for the user-configured API key', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('does not fail while the settings read is in flight, then uses the loaded key', async () => {
    const failed = vi.fn();
    const call = lfmSignedPost(
      'track.scrobble',
      { artist: 'X', track: 'Y', sk: 'SESSIONKEY' },
      { apiSecret: 'SECRET' }
    );
    call.catch(failed);

    // Key not loaded yet: the call must neither resolve nor reject here.
    await new Promise((r) => setTimeout(r, 20));
    expect(failed).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    mocks.releaseKey('USERKEY');
    await call;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const body = new URLSearchParams(init.body as URLSearchParams);
    expect(body.get('api_key')).toBe('USERKEY');
  });
});
