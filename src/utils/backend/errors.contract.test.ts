import { describe, expect, it } from 'vitest';
import errorRs from '../../../src-tauri/src/error.rs?raw';
import { BACKEND_ERROR_CODES } from './errors';

/** The wire codes, read straight from the Rust source so the two cannot drift. */
function rustCodes(): string[] {
  const block = /pub const ALL_CODES: \[&str; \d+\] = \[([\s\S]*?)\];/.exec(errorRs);
  if (!block) throw new Error('ALL_CODES not found in error.rs');
  return [...block[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
}

describe('backend error codes', () => {
  it('match src-tauri/src/error.rs exactly (same codes, same order)', () => {
    expect([...BACKEND_ERROR_CODES]).toEqual(rustCodes());
  });
});
