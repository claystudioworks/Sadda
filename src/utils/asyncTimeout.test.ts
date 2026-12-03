import { describe, expect, it } from 'bun:test';
import { timers } from '../testSupport/fakeTimers';
import { TimeoutError, withTimeout } from './asyncTimeout';

describe('withTimeout', () => {
  it('resolves fast promises untouched', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'fast')).resolves.toBe(42);
  });

  it('rejects with TimeoutError after the budget', async () => {
    timers.useFakeTimers();
    try {
      const pending = withTimeout(new Promise(() => {}), 500, 'stuck');
      const result = pending.catch((error: unknown) => error);
      await timers.advanceTimersByTimeAsync(600);
      expect(await result).toBeInstanceOf(TimeoutError);
    } finally {
      timers.useRealTimers();
    }
  });
});
