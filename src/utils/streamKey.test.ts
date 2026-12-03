import { describe, expect, it } from 'bun:test';
import { makeStreamCacheKey, resolveStreamId } from './streamKey';

// Perf F2: these vectors are MIRRORED in Rust (`stream_key_vectors`,
// src-tauri/src/lib.rs). Change both together — drift fails a test.
describe('makeStreamCacheKey (F2, mirrored in Rust)', () => {
  it('prefers an explicit track id', () => {
    expect(makeStreamCacheKey({ title: 'Song', artist: 'Artist', trackId: 'yt_ABC123' })).toBe('id::yt_abc123');
  });

  it('prefers sourceTrackId over trackId (the prefetch/resolve mismatch)', () => {
    expect(
      makeStreamCacheKey({ title: 'Song', artist: 'Artist', trackId: 'sp_x', sourceTrackId: 'yt_Z9' })
    ).toBe('id::yt_z9');
  });

  it('falls back to artist::title when ids are empty', () => {
    expect(makeStreamCacheKey({ title: ' Song ', artist: ' Artist ', trackId: '  ' })).toBe('artist::song');
    expect(makeStreamCacheKey({ title: 'Song', artist: 'Artist' })).toBe('artist::song');
  });

  it('handles empty everything deterministically', () => {
    expect(makeStreamCacheKey({})).toBe('::');
  });
});

describe('resolveStreamId', () => {
  it('returns sourceTrackId first, then trackId, else null', () => {
    expect(resolveStreamId({ trackId: 'a', sourceTrackId: 'b' })).toBe('b');
    expect(resolveStreamId({ trackId: 'a' })).toBe('a');
    expect(resolveStreamId({ trackId: '  ' })).toBeNull();
    expect(resolveStreamId({})).toBeNull();
  });
});
