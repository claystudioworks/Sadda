import { describe, expect, it, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import { createLogger, logger } from './logger';

// Guard: identical warn/debug lines within the window print once.
describe('logger dedupe', () => {
  let warnSpy: ReturnType<typeof spyOn>;
  let debugSpy: ReturnType<typeof spyOn>;
  let errorSpy: ReturnType<typeof spyOn>;
  const originalLevel = logger.getLevel();

  beforeEach(() => {
    spyOn(console, 'info').mockImplementation(() => {});
    logger.setLevel('debug');
    warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    debugSpy = spyOn(console, 'debug').mockImplementation(() => {});
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logger.setLevel(originalLevel);
    mock.restore();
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
