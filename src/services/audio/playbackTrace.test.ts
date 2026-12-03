import { describe, expect, it } from 'bun:test';
import type { Track } from '../../types';
import { beginPlaybackTrace, reportPlaybackFailure, traceEvent } from './playbackTrace';

const track = (id: string): Track =>
  ({ id, t: `Song ${id}`, a: 'Artist', durationSec: 200 }) as unknown as Track;

describe('playback failure report: resolve timeout', () => {
  it('names the tier that started but never answered', () => {
    const t = track('sc_1');
    beginPlaybackTrace(t);
    traceEvent('resolve:start', 'Resolving audio stream', undefined, t);
    traceEvent('resolve:tier', 'soundcloud started', { tier: 'soundcloud' }, t);

    const report = reportPlaybackFailure('resolve-timeout', undefined, t);

    expect(report?.likelyCause).toContain('"soundcloud" tier was still waiting');
  });

  it('falls back to the general message when every started tier answered', () => {
    const t = track('sc_2');
    beginPlaybackTrace(t);
    traceEvent('resolve:tier', 'soundcloud started', { tier: 'soundcloud' }, t);
    traceEvent('resolve:attempt', 'soundcloud → no-match', { tier: 'soundcloud', result: 'no-match' }, t);

    const report = reportPlaybackFailure('resolve-timeout', undefined, t);

    expect(report?.likelyCause).toMatch(/^Source resolution took longer than the deadline/);
  });
});
