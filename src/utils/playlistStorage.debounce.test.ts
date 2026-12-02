import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createDebouncedWriter } from './playlistStorage';

// Guard for perf F12: rapid mutations coalesce; flush/cancel behave.
describe('createDebouncedWriter (F12)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid schedules into one trailing write', () => {
    const write = vi.fn();
    const w = createDebouncedWriter<string>(write, 800);
    w.schedule('a');
    w.schedule('b');
    w.schedule('c');
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('c');
  });

  it('flush writes pending immediately and cancels the timer', () => {
    const write = vi.fn();
    const w = createDebouncedWriter<string>(write, 800);
    w.schedule('a');
    w.flush();
    expect(write).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('flush with nothing pending is a noop', () => {
    const write = vi.fn();
    const w = createDebouncedWriter<string>(write, 800);
    w.flush();
    expect(write).not.toHaveBeenCalled();
  });

  it('cancel drops the pending write', () => {
    const write = vi.fn();
    const w = createDebouncedWriter<string>(write, 800);
    w.schedule('a');
    w.cancel();
    vi.advanceTimersByTime(5000);
    expect(write).not.toHaveBeenCalled();
  });

  it('delayMs <= 0 writes synchronously (test/legacy path)', () => {
    const write = vi.fn();
    const w = createDebouncedWriter<string>(write, 0);
    w.schedule('a');
    expect(write).toHaveBeenCalledTimes(1);
  });
});
