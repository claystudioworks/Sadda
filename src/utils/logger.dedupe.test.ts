import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createLogger } from './logger';

// Guard: identical warn/debug lines within the window print once.
describe('logger dedupe', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let debugSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    try {
      localStorage.setItem('sadda_log_level', 'debug');
    } catch { /* noop */ }
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      localStorage.removeItem('sadda_log_level');
    } catch { /* noop */ }
  });

  it('prints the first warn, suppresses the immediate repeat', () => {
    const log = createLogger('DedupeTestA');
    log.warn('same message', { a: 1 });
    log.warn('same message', { a: 1 });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('prints the same message with different payloads', () => {
    const log = createLogger('DedupeTestB');
    log.warn('same message', { a: 1 });
    log.warn('same message', { a: 2 });
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('never dedupes errors', () => {
    const log = createLogger('DedupeTestC');
    log.error('boom');
    log.error('boom');
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it('dedupes debug repeats', () => {
    const log = createLogger('DedupeTestD');
    log.debug('tick');
    log.debug('tick');
    expect(debugSpy).toHaveBeenCalledTimes(1);
  });
});
