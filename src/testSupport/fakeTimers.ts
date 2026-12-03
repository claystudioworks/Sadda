import { install } from '@sinonjs/fake-timers';

let clock: ReturnType<typeof install> | undefined;

export const timers = {
  useFakeTimers() {
    clock ??= install({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  },
  useRealTimers() {
    clock?.uninstall();
    clock = undefined;
  },
  advanceTimersByTime(ms: number) {
    if (!clock) throw new Error('Fake timers are not installed');
    clock.tick(ms);
  },
  async advanceTimersByTimeAsync(ms: number) {
    if (!clock) throw new Error('Fake timers are not installed');
    await clock.tickAsync(ms);
  },
};
