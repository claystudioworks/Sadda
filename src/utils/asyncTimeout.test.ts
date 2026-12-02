import { describe, expect, it, vi } from 'vitest';
import { TimeoutError, withTimeout } from './asyncTimeout';

describe('withTimeout', () => {
  it('resolves fast promises untouched', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'fast')).resolves.toBe(42);
  });

  it('rejects with TimeoutError after the budget', async () => {
    vi.useFakeTimers();
    try {
      const pending = withTimeout(new Promise(() => {}), 500, 'stuck');
      const assertion = expect(pending).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(600);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
