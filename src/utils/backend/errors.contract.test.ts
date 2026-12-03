import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { BACKEND_ERROR_CODES } from './errors';

/** The wire codes, read straight from the Rust source so the two cannot drift. */
function rustCodes(): string[] {
  const errorRs = readFileSync(new URL('../../../src-tauri/src/error.rs', import.meta.url), 'utf8');
  const block = /pub const ALL_CODES: \[&str; \d+\] = \[([\s\S]*?)\];/.exec(errorRs);
  if (!block) throw new Error('ALL_CODES not found in error.rs');
  return [...block[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
}

describe('backend error codes', () => {
  it('match src-tauri/src/error.rs exactly (same codes, same order)', () => {
    expect(rustCodes()).toEqual([...BACKEND_ERROR_CODES]);
  });
});
