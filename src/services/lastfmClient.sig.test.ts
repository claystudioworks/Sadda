import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { LFM_API_ROOT, lfmSignedFetch, lfmSignedPost, md5hex } from './lastfmClient';

/**
 * Last.fm signature spec: `api_sig` = md5 over every parameter that is
 * actually SENT on the request (name+value pairs sorted by name, secret
 * appended). `format` is excluded by the spec. `buildQuery` drops
 * empty-string params from the request, so they must not be signed either —
 * otherwise the server computes a different signature and rejects the call
 * with error 13 ("Invalid method signature").
 */
function expectedSig(sent: Record<string, string>, secret: string): string {
  const names = Object.keys(sent)
    .filter((k) => k !== 'format' && k !== 'api_sig')
    .sort();
  return md5hex(names.map((k) => `${k}${sent[k]}`).join('') + secret);
}

describe('Last.fm signed calls sign exactly what they send', () => {
  let calls: { url: string; init: RequestInit }[] = [];
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    calls = [];
    globalThis.fetch = mock(async (url: unknown, init: unknown) => {
      calls.push({ url: String(url), init: init as RequestInit });
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('lfmSignedPost: empty-string params are neither sent nor signed', async () => {
    // lastfmService.scrobbleLastfmTrack passes album:'' / duration:''
    // whenever the track has no album or duration metadata.
    await lfmSignedPost(
      'track.scrobble',
      {
        artist: 'X',
        track: 'Y',
        album: '',
        duration: '',
        timestamp: '123',
        sk: 'SESSIONKEY',
      },
      { apiKey: 'KEY', apiSecret: 'SECRET' }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe('POST');
    const body = calls[0].init.body as URLSearchParams;
    const sent: Record<string, string> = {};
    new URLSearchParams(body).forEach((v, k) => { sent[k] = v; });

    // The wire request keeps dropping empty params...
    expect(sent.album).toBeUndefined();
    expect(sent.duration).toBeUndefined();
    expect(sent.artist).toBe('X');
    expect(sent.track).toBe('Y');
    expect(sent.sk).toBe('SESSIONKEY');

    // ...so the signature must cover exactly those sent params.
    expect(sent.api_sig).toBe(expectedSig(sent, 'SECRET'));
  });

  it('lfmSignedFetch: same guarantee for signed GETs', async () => {
    await lfmSignedFetch(
      'track.love',
      { artist: 'X', track: 'Y', album: '' },
      { apiKey: 'KEY', apiSecret: 'SECRET' }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith(LFM_API_ROOT)).toBe(true);
    const q = new URL(calls[0].url).searchParams;
    const sent: Record<string, string> = {};
    q.forEach((v, k) => { sent[k] = v; });

    expect(sent.album).toBeUndefined();
    expect(sent.api_sig).toBe(expectedSig(sent, 'SECRET'));
  });
});
