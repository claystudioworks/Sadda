import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { timers } from '../../testSupport/fakeTimers';
import { BUFFER_WATCHDOG_MS, RESOLVE_WATCHDOG_MS, createLoadWatchdog } from './loadWatchdog';

// The spinner guarantee (#11): no load phase can outlive its limit.

describe('load watchdog', () => {
  beforeEach(() => { timers.useFakeTimers(); });
  afterEach(() => { timers.useRealTimers(); });

  it('fires for a resolve that never settles, after the resolver deadline', () => {
    const onTimeout = mock();
    const wd = createLoadWatchdog(onTimeout);
    wd.arm('resolving');
    timers.advanceTimersByTime(30_000);
    expect(onTimeout).not.toHaveBeenCalled();
    timers.advanceTimersByTime(RESOLVE_WATCHDOG_MS - 30_000);
    expect(onTimeout).toHaveBeenCalledWith('resolving');
  });

  it('fires for buffering that never reaches `playing`', () => {
    const onTimeout = mock();
    const wd = createLoadWatchdog(onTimeout);
    wd.arm('buffering');
    timers.advanceTimersByTime(BUFFER_WATCHDOG_MS);
    expect(onTimeout).toHaveBeenCalledWith('buffering');
  });

  it('every phase change restarts the clock; idle disarms it', () => {
    const onTimeout = mock();
    const wd = createLoadWatchdog(onTimeout, { resolving: 1_000, buffering: 500 });
    wd.arm('resolving');
    timers.advanceTimersByTime(900);
    wd.arm('buffering'); // resolved in time
    timers.advanceTimersByTime(400);
    wd.arm('buffering'); // `progress`: data still arriving
    timers.advanceTimersByTime(400);
    wd.arm('idle'); // `playing`
    timers.advanceTimersByTime(10_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('fires once per arm', () => {
    const onTimeout = mock();
    const wd = createLoadWatchdog(onTimeout, { resolving: 100, buffering: 100 });
    wd.arm('resolving');
    timers.advanceTimersByTime(1_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});
