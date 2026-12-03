import { describe, expect, it } from 'bun:test';
import {
  MAX_RECOVERY_ATTEMPTS,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  classifyMediaFailure,
  planRecovery,
  tierFamily,
} from './playbackFailure';

// Regression tests for the play-time half of the failure taxonomy
// (docs/PLAYBACK_FAILURES.md): what happens after a URL already resolved.

const ytm = { source: 'fork', tier: 'engine' as const };
const soundcloud = { source: 'soundcloud', tier: 'soundcloud' as const };

describe('PO token expiry / expired URL / 403 at play time', () => {
  // Chromium reports an HTTP 403 on open as SRC_NOT_SUPPORTED ("Format error").
  const failure = classifyMediaFailure({
    code: MEDIA_ERR_SRC_NOT_SUPPORTED,
    message: 'MEDIA_ELEMENT_ERROR: Format error',
    stream: ytm,
  });

  it('is classed as a rejected URL', () => {
    expect(failure).toBe('url-rejected');
  });

  it('first refreshes the same source (fresh URL, fresh token)', () => {
    expect(planRecovery({ failure, attempt: 0, stream: ytm })).toEqual({ action: 'refresh', excludeTiers: [] });
  });

  it('then falls back past YouTube to the next source', () => {
    const step = planRecovery({ failure, attempt: 1, stream: ytm });
    expect(step.action).toBe('fallback');
    expect(step.excludeTiers).toEqual(expect.arrayContaining(['direct', 'engine']));
    expect(step.excludeTiers).not.toContain('soundcloud');
  });
});

describe('SoundCloud client_id rotation at play time', () => {
  it('falls back past SoundCloud after the refresh did not help', () => {
    const failure = classifyMediaFailure({ code: MEDIA_ERR_SRC_NOT_SUPPORTED, stream: soundcloud });
    expect(failure).toBe('url-rejected');
    expect(planRecovery({ failure, attempt: 0, stream: soundcloud }).action).toBe('refresh');
    const step = planRecovery({ failure, attempt: 1, stream: soundcloud, excluded: ['direct', 'engine'] });
    expect(step).toEqual({ action: 'fallback', excludeTiers: ['direct', 'engine', 'soundcloud'] });
  });
});

describe('network / timeout', () => {
  it('MEDIA_ERR_NETWORK and synthetic errors are network failures', () => {
    expect(classifyMediaFailure({ code: MEDIA_ERR_NETWORK, stream: ytm })).toBe('network');
    expect(classifyMediaFailure({ code: null, stream: ytm })).toBe('network');
  });

  it('a buffering stall is its own class and refreshes first', () => {
    const failure = classifyMediaFailure({ code: null, stream: ytm, stalled: true });
    expect(failure).toBe('stall');
    expect(planRecovery({ failure, attempt: 0, stream: ytm }).action).toBe('refresh');
  });
});

describe('codec / decoder', () => {
  it('a decode error skips the refresh: the same source has the same encoding', () => {
    const failure = classifyMediaFailure({ code: MEDIA_ERR_DECODE, stream: soundcloud });
    expect(failure).toBe('codec');
    expect(planRecovery({ failure, attempt: 0, stream: soundcloud })).toEqual({
      action: 'fallback',
      excludeTiers: ['soundcloud'],
    });
  });

  it('recognises demuxer messages behind SRC_NOT_SUPPORTED (e.g. an HLS playlist)', () => {
    expect(
      classifyMediaFailure({
        code: MEDIA_ERR_SRC_NOT_SUPPORTED,
        message: 'DEMUXER_ERROR_NO_SUPPORTED_STREAMS: FFmpegDemuxer: no supported streams',
        stream: soundcloud,
      }),
    ).toBe('codec');
  });
});

describe('cache corruption / staleness', () => {
  it('a failing cached URL or progressive file is a cache failure, whatever the code', () => {
    expect(classifyMediaFailure({ code: MEDIA_ERR_DECODE, stream: { source: 'progressive', tier: 'engine' } })).toBe('cache');
    expect(classifyMediaFailure({ code: MEDIA_ERR_SRC_NOT_SUPPORTED, stream: { source: 'cache', tier: 'cache' } })).toBe('cache');
  });

  it('refreshes (evict + re-resolve) instead of dropping the source', () => {
    const step = planRecovery({ failure: 'cache', attempt: 0, stream: { source: 'cache', tier: 'cache' } });
    expect(step).toEqual({ action: 'refresh', excludeTiers: [] });
  });
});

describe('no match left / bounded recovery', () => {
  it('gives up once every tier is excluded', () => {
    const step = planRecovery({
      failure: 'network',
      attempt: 1,
      stream: { source: 'other', tier: 'web' },
      excluded: ['direct', 'engine', 'soundcloud', 'preview'],
    });
    expect(step.action).toBe('give-up');
  });

  it(`gives up after ${MAX_RECOVERY_ATTEMPTS} attempts, so recovery cannot loop`, () => {
    expect(planRecovery({ failure: 'network', attempt: MAX_RECOVERY_ATTEMPTS, stream: ytm }).action).toBe('give-up');
  });

  it('an unknown tier cannot be excluded, so it refreshes until the cap', () => {
    expect(tierFamily(undefined)).toEqual([]);
    expect(planRecovery({ failure: 'network', attempt: 2, stream: null }).action).toBe('refresh');
  });
});
