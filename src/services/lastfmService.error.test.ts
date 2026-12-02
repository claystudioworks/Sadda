import { beforeEach, describe, expect, it, vi } from 'vitest';

// lfmSignedPost deliberately resolves Last.fm auth-error payloads (codes
// 4/13/14/15) as data so callers can react instead of catching. The service
// layer must inspect `error` and report failure.
vi.mock('./lastfmClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lastfmClient')>();
  return {
    ...actual,
    lfmSignedPost: vi.fn(async () => ({ error: 14, message: 'Unauthorized Token' })) as unknown as typeof actual.lfmSignedPost,
  };
});

import { lfmSignedPost } from './lastfmClient';
import { scrobbleLastfmTrack, updateLastfmNowPlaying } from './lastfmService';

const session = { sessionKey: 'sk', username: 'u' };
const track = { title: 'T', artist: 'A', album: 'Al', durationMs: 200_000 };

describe('scrobble failure reporting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('scrobbleLastfmTrack returns false when Last.fm rejects the scrobble', async () => {
    const ok = await scrobbleLastfmTrack(session, track);
    expect(ok).toBe(false);
    expect(lfmSignedPost).toHaveBeenCalledTimes(1);
  });

  it('updateLastfmNowPlaying returns false when Last.fm rejects the update', async () => {
    const ok = await updateLastfmNowPlaying(session, track);
    expect(ok).toBe(false);
    expect(lfmSignedPost).toHaveBeenCalledTimes(1);
  });
});
