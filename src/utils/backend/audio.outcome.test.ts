import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { timers } from '../../testSupport/fakeTimers';

// Regression tests for the resolver half of the playback failure taxonomy
// (docs/PLAYBACK_FAILURES.md): the fallback chain, the stream id sent to
// Rust, the timeout and cache eviction.

type InvokeHandler = (cmd: string, args: Record<string, unknown>) => unknown;
let handler: InvokeHandler = () => null;
const invokeMock = mock((cmd: string, args: Record<string, unknown>) => Promise.resolve(handler(cmd, args)));

mock.module('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args: Record<string, unknown>) => invokeMock(cmd, args),
}));

const webResolve = mock(async () => null as string | null);
mock.module('../../services/audio/audioResolver', () => ({
  AudioResolverService: { resolveAudioUrl: () => webResolve() },
}));

import { evictStreamCache, resolveAudioStreamOutcome, resolveDownloadStream, trackStreamId } from './audio';
import type { Track } from '../../types';

const track = (over: Partial<Track> = {}): Track => ({ t: 'Song', a: 'Artist', ...over } as Track);
const calls = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd);

beforeEach(() => {
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
  invokeMock.mockClear();
  webResolve.mockClear();
  handler = () => null;
});

afterEach(() => {
  timers.useRealTimers();
  try { delete (globalThis as Record<string, unknown>).window; } catch { /* noop */ }
});

describe('fallback chain on play-time failure', () => {
  it('excluding the YouTube tiers skips them and lands on SoundCloud', async () => {
    handler = (cmd) => {
      if (cmd === 'resolve_audio_stream_detailed') return { url: 'http://127.0.0.1/yt', source: 'fork', quality: '' };
      if (cmd === 'resolve_soundcloud_stream') return 'https://cf-media.sndcdn.com/a.mp3';
      return null;
    };
    const outcome = await resolveAudioStreamOutcome(track(), {
      forceBypassCache: true,
      excludeTiers: ['direct', 'engine'],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.stream.tier).toBe('soundcloud');
    expect(calls('resolve_audio_stream_detailed')).toHaveLength(0);
  });

  it('excluding YouTube and SoundCloud lands on the 30s preview', async () => {
    handler = (cmd) => (cmd === 'resolve_preview_url' ? 'http://127.0.0.1/preview' : 'unexpected');
    const outcome = await resolveAudioStreamOutcome(track(), {
      forceBypassCache: true,
      excludeTiers: ['direct', 'engine', 'soundcloud'],
    });
    expect(outcome.ok && outcome.stream.tier).toBe('preview');
    expect(calls('resolve_soundcloud_stream')).toHaveLength(0);
  });

  it('tags the engine result with its tier so recovery knows what failed', async () => {
    handler = (cmd) =>
      cmd === 'resolve_audio_stream_detailed' ? { url: 'http://127.0.0.1/yt', source: 'fork', quality: '' } : null;
    const outcome = await resolveAudioStreamOutcome(track(), true);
    expect(outcome.ok && outcome.stream.tier).toBe('engine');
  });
});

describe('direct tier verification', () => {
  it('asks Rust to verify the exact-video URL, and falls through to the engine when it is refused', async () => {
    // Regression: yt-dlp returned googlevideo URLs that answered 403, the
    // unverified URL went straight to the audio element, and recovery
    // excluded the engine with it, so a playable video was skipped.
    handler = (cmd) => {
      if (cmd === 'resolve_stream_url') throw { code: 'stream_expired', detail: 'stream URL was rejected by the host' };
      if (cmd === 'resolve_audio_stream_detailed') return { url: 'http://127.0.0.1/fork', source: 'fork', quality: '' };
      return null;
    };
    const outcome = await resolveAudioStreamOutcome(track({ id: 'yt_g4liKAawbvc' }), true);
    const direct = calls('resolve_stream_url');
    expect(direct).toHaveLength(1);
    expect(direct[0][1]).toMatchObject({ videoUrl: 'https://www.youtube.com/watch?v=g4liKAawbvc', verify: true });
    expect(outcome.ok && outcome.stream.tier).toBe('engine');
    expect(outcome.attempts).toEqual([expect.objectContaining({ tier: 'direct', result: 'no-match' })]);
  });

  it('resolves the exact video for legacy playlist ids that carry `_<index>_<timestamp>`', async () => {
    // Regression: YouTube playlist imports stored `yt_<vid>_<idx>_<Date.now()>`,
    // which became `watch?v=<vid>_<idx>_<ts>` (not a video) and fell back to
    // a fuzzy title search that could pick another version.
    handler = (cmd) => (cmd === 'resolve_stream_url' ? { url: 'http://127.0.0.1/direct', source: 'ytdlp_direct' } : null);
    await resolveAudioStreamOutcome(track({ id: 'yt_g4liKAawbvc_3_1732700000000' }), true);
    const direct = calls('resolve_stream_url');
    expect(direct[0]?.[1]).toMatchObject({ videoUrl: 'https://www.youtube.com/watch?v=g4liKAawbvc' });
  });

  it('sends the song so Rust can play the album audio instead of a music video', async () => {
    // Regression: YT Music rows often carry the music video id (björk:
    // lionsong on the björk channel) and the exact-video tier played it, so
    // the track was another version and synced lyrics drifted.
    handler = (cmd) => (cmd === 'resolve_stream_url' ? { url: 'http://127.0.0.1/direct', source: 'ytdlp_direct' } : null);
    await resolveAudioStreamOutcome(
      track({ id: 'yt_MWHpoJT3qK4', t: 'Lionsong', a: 'Björk', durationSec: 365, originalTitle: 'Lionsong', originalArtist: 'Björk' }),
      true,
    );
    expect(calls('resolve_stream_url')[0]?.[1]).toMatchObject({
      videoUrl: 'https://www.youtube.com/watch?v=MWHpoJT3qK4',
      verify: true,
      title: 'Lionsong',
      artist: 'Björk',
      durationSec: 365,
    });
  });
});

describe('no match', () => {
  it('a SoundCloud track whose only id is `id` resolves that exact track', async () => {
    // Regression: `resolveStreamId(track)` read `track.trackId`, which Track
    // does not have, so `trackId: null` went to Rust and the exact track
    // was replaced by a fuzzy search.
    expect(trackStreamId({ id: 'sc_123' })).toBe('sc_123');
    expect(trackStreamId({ id: 'sc_123', sourceTrackId: 'yt_abcdefgh' })).toBe('yt_abcdefgh');
    handler = (cmd) => (cmd === 'resolve_soundcloud_stream' ? 'https://cf-media.sndcdn.com/x.mp3' : null);
    await resolveAudioStreamOutcome(track({ id: 'sc_123' }), true);
    expect(calls('resolve_soundcloud_stream')[0][1]).toMatchObject({ trackId: 'sc_123' });
  });

  it('every tier answering nothing is reported as no-match with the tiers tried', async () => {
    const outcome = await resolveAudioStreamOutcome(track(), true);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('no-match');
    expect(outcome.attempts.map((a) => a.tier)).toEqual(['engine', 'soundcloud', 'preview', 'web']);
  });
});

describe('network / timeout', () => {
  it('a backend call that never answers ends in `timeout` at 30s, not a stuck load', async () => {
    timers.useFakeTimers();
    invokeMock.mockImplementation(() => new Promise(() => {}));
    const pending = resolveAudioStreamOutcome(track(), true);
    await timers.advanceTimersByTimeAsync(30_000);
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('timeout');
    invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => Promise.resolve(handler(cmd, args)));
  });

  it('every tier throwing is reported as `error`', async () => {
    invokeMock.mockImplementation(() => Promise.reject(new Error('connection refused')));
    webResolve.mockRejectedValueOnce(new Error('offline'));
    const outcome = await resolveAudioStreamOutcome(track(), true);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('error');
    invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => Promise.resolve(handler(cmd, args)));
  });
});

describe('downloads', () => {
  it('download resolution uses the playback chain (album-audio swap included)', async () => {
    handler = (cmd) =>
      cmd === 'resolve_audio_stream_detailed' ? { url: 'http://127.0.0.1/full', source: 'fork', quality: '' } : null;
    await expect(resolveDownloadStream(track())).resolves.toBe('http://127.0.0.1/full');
    expect(calls('resolve_audio_stream')).toHaveLength(0);
  });

  it('never downloads a 30-second preview', async () => {
    handler = (cmd) => (cmd === 'resolve_preview_url' ? 'http://127.0.0.1/preview' : null);
    await expect(resolveDownloadStream(track())).resolves.toBeNull();
    expect(calls('resolve_preview_url')).toHaveLength(0);
  });
});

describe('cache corruption / staleness', () => {
  it('evictStreamCache drops the Rust caches under the same key the resolver uses', async () => {
    await evictStreamCache(track({ id: 'yt_abcdefgh', originalTitle: 'Song (Live)' }));
    expect(calls('evict_stream_cache')[0][1]).toEqual({
      title: 'Song (Live)',
      artist: 'Artist',
      trackId: 'yt_abcdefgh',
    });
  });
});
