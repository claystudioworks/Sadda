import { afterEach, describe, expect, it, mock } from 'bun:test';
import {
  DRIFT_TOLERANCE_SEC,
  anchorFromMedia,
  extrapolatePosition,
  getPositionSnapshot,
  publishPosition,
  resetPositionClockForTests,
  subscribePosition,
} from './positionClock';

afterEach(() => resetPositionClockForTests());

describe('extrapolatePosition', () => {
  it('advances by elapsed wall time times rate while playing', () => {
    const s = { position: 10, timestamp: 1000, rate: 1.5, playing: true, duration: 0 };
    expect(extrapolatePosition(s, 3000)).toBeCloseTo(13);
  });

  it('stays put while paused', () => {
    const s = { position: 10, timestamp: 1000, rate: 1, playing: false, duration: 0 };
    expect(extrapolatePosition(s, 99_000)).toBe(10);
  });

  it('clamps to the duration when known', () => {
    const s = { position: 179, timestamp: 0, rate: 1, playing: true, duration: 180 };
    expect(extrapolatePosition(s, 5000)).toBe(180);
  });
});

describe('publishPosition', () => {
  it('notifies on transitions but not on in-tolerance re-anchors', () => {
    const listener = mock();
    subscribePosition(listener);

    publishPosition({ position: 5, playing: true }, 0);
    expect(listener).toHaveBeenCalledTimes(1);

    // timeupdate-style re-anchor matching the extrapolated position: silent.
    publishPosition({ position: 6.05, playing: true }, 1000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getPositionSnapshot().position).toBeCloseTo(6.05);

    // Seek: jump beyond tolerance notifies.
    publishPosition({ position: 60, playing: true }, 1100);
    expect(listener).toHaveBeenCalledTimes(2);

    // Pause freezes at the extrapolated position and notifies.
    publishPosition({ playing: false }, 2100);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(getPositionSnapshot().position).toBeCloseTo(61);
  });

  it('notifies on duration change only', () => {
    const listener = mock();
    subscribePosition(listener);
    publishPosition({ duration: 200 }, 0);
    publishPosition({ duration: 200 }, 10);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('sanitizes non-finite input', () => {
    publishPosition({ position: Number.NaN, duration: Number.POSITIVE_INFINITY, rate: 0 }, 0);
    expect(getPositionSnapshot()).toMatchObject({ position: 0, duration: 0, rate: 1 });
  });

  it('treats drift just under the tolerance as silent', () => {
    const listener = mock();
    publishPosition({ position: 0, playing: false }, 0);
    subscribePosition(listener);
    publishPosition({ position: DRIFT_TOLERANCE_SEC - 0.01 }, 0);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('anchorFromMedia', () => {
  const media = (over: Partial<HTMLMediaElement>): HTMLMediaElement =>
    ({ currentTime: 0, playbackRate: 1, paused: false, ended: false, seeking: false, readyState: 4, ...over }) as HTMLMediaElement;

  it('marks a playing element with enough data as advancing', () => {
    anchorFromMedia(media({ currentTime: 42.5 }));
    expect(getPositionSnapshot()).toMatchObject({ position: 42.5, playing: true });
  });

  it('freezes while buffering, seeking or paused', () => {
    anchorFromMedia(media({ readyState: 2 }));
    expect(getPositionSnapshot().playing).toBe(false);
    anchorFromMedia(media({ seeking: true }));
    expect(getPositionSnapshot().playing).toBe(false);
    anchorFromMedia(media({ paused: true }));
    expect(getPositionSnapshot().playing).toBe(false);
  });
});
