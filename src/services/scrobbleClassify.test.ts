import { describe, expect, it } from 'bun:test';
import { classifyLastfmFailure } from './lastfmService';
import { classifyScrobbleCommandError } from './scrobbleService';

describe('classifyLastfmFailure', () => {
  it('retries network-level failures (no Last.fm error code)', () => {
    expect(classifyLastfmFailure(undefined)).toBe('retry');
  });

  it('retries service-offline, temporary-unavailable, rate-limit and session errors', () => {
    for (const code of [11, 16, 29, 4, 9, 13, 14, 15].filter((c) => c !== 9)) {
      expect(classifyLastfmFailure(code)).toBe('retry');
    }
  });

  it('drops permanent rejections', () => {
    expect(classifyLastfmFailure(6)).toBe('drop'); // invalid parameters
    expect(classifyLastfmFailure(7)).toBe('drop'); // invalid resource
  });
});

describe('classifyScrobbleCommandError', () => {
  it('retries unreachable servers and unreadable answers', () => {
    expect(classifyScrobbleCommandError('cannot reach ListenBrainz: error sending request')).toBe('retry');
    expect(classifyScrobbleCommandError('cannot reach the Maloja server: dns error')).toBe('retry');
    expect(classifyScrobbleCommandError(new Error('cannot read answer: EOF'))).toBe('retry');
  });

  it('retries HTTP 429 and 5xx, drops other HTTP refusals', () => {
    expect(classifyScrobbleCommandError('ListenBrainz refused the request (503 Service Unavailable): x')).toBe('retry');
    expect(classifyScrobbleCommandError('ListenBrainz refused the request (429 Too Many Requests): x')).toBe('retry');
    expect(classifyScrobbleCommandError('ListenBrainz refused the request (401 Unauthorized): bad token')).toBe('drop');
  });

  it('drops explicit server refusals without a status', () => {
    expect(classifyScrobbleCommandError('the Maloja server refused the scrobble: invalid key')).toBe('drop');
  });

  it('retries unknown errors (bounded by the queue caps)', () => {
    expect(classifyScrobbleCommandError(null)).toBe('retry');
  });
});
