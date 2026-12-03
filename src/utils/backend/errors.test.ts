import { describe, expect, it } from 'bun:test';
import { asBackendError, backendErrorMessage, BACKEND_ERROR_CODES, hasBackendCode, isBackendError } from './errors';

describe('asBackendError', () => {
  it('passes a typed error from Rust through unchanged', () => {
    expect(asBackendError({ code: 'network', detail: 'dns failure' })).toEqual({ code: 'network', detail: 'dns failure' });
  });

  it('treats an unknown code, a plain string, an Error and junk as internal', () => {
    expect(asBackendError({ code: 'from_the_future', detail: 'x' }).code).toBe('internal');
    expect(asBackendError('boom')).toEqual({ code: 'internal', detail: 'boom' });
    expect(asBackendError(new Error('bang'))).toEqual({ code: 'internal', detail: 'bang' });
    expect(asBackendError(undefined)).toEqual({ code: 'internal', detail: '' });
    expect(asBackendError(null).code).toBe('internal');
  });

  it('keeps a missing detail as an empty string', () => {
    expect(asBackendError({ code: 'timeout' })).toEqual({ code: 'timeout', detail: '' });
  });
});

describe('isBackendError / hasBackendCode', () => {
  it('recognises only known codes', () => {
    expect(isBackendError({ code: 'auth', detail: '' })).toBe(true);
    expect(isBackendError({ code: 'nope' })).toBe(false);
    expect(isBackendError('auth')).toBe(false);
  });

  it('branches on code, never on the message text', () => {
    const expired = { code: 'stream_expired', detail: 'some wording that may change' };
    expect(hasBackendCode(expired, 'stream_expired', 'network')).toBe(true);
    expect(hasBackendCode(expired, 'network')).toBe(false);
    // The legacy string "stream expired: ..." is NOT parsed into a code.
    expect(hasBackendCode('stream expired: 403', 'stream_expired')).toBe(false);
  });
});

describe('backendErrorMessage', () => {
  it('has an English and Arabic sentence for every code and never leaks the detail', () => {
    for (const code of BACKEND_ERROR_CODES) {
      const err = { code, detail: 'SECRET-DETAIL' };
      expect(backendErrorMessage(err, 'en')).not.toContain('SECRET-DETAIL');
      expect(backendErrorMessage(err, 'en').length).toBeGreaterThan(0);
      expect(backendErrorMessage(err, 'ar').length).toBeGreaterThan(0);
    }
  });
});
