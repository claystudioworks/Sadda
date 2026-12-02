import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUFFER_WATCHDOG_MS, RESOLVE_WATCHDOG_MS, createLoadWatchdog } from './loadWatchdog';

// The spinner guarantee (#11): no load phase can outlive its limit.

describe('load watchdog', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('fires for a resolve that never settles, after the resolver deadline', () => {
    const onTimeout = vi.fn();
    const wd = createLoadWatchdog(onTimeout);
    wd.arm('resolving');
    vi.advanceTimersByTime(30_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RESOLVE_WATCHDOG_MS - 30_000);
    expect(onTimeout).toHaveBeenCalledWith('resolving');
  });

  it('fires for buffering that never reaches `playing`', () => {
    const onTimeout = vi.fn();
    const wd = createLoadWatchdog(onTimeout);
    wd.arm('buffering');
    vi.advanceTimersByTime(BUFFER_WATCHDOG_MS);
    expect(onTimeout).toHaveBeenCalledWith('buffering');
  });

  it('every phase change restarts the clock; idle disarms it', () => {
    const onTimeout = vi.fn();
    const wd = createLoadWatchdog(onTimeout, { resolving: 1_000, buffering: 500 });
    wd.arm('resolving');
    vi.advanceTimersByTime(900);
    wd.arm('buffering'); // resolved in time
    vi.advanceTimersByTime(400);
    wd.arm('buffering'); // `progress`: data still arriving
    vi.advanceTimersByTime(400);
    wd.arm('idle'); // `playing`
    vi.advanceTimersByTime(10_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('fires once per arm', () => {
    const onTimeout = vi.fn();
    const wd = createLoadWatchdog(onTimeout, { resolving: 100, buffering: 100 });
    wd.arm('resolving');
    vi.advanceTimersByTime(1_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});
