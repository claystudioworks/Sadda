/**
 * Canonical stream-cache key (perf F2).
 *
 * SPEC shared with Rust `make_inflight_key` (src-tauri/src/lib.rs) — keep the
 * two implementations identical. `streamKey.test.ts` and the Rust
 * `stream_key_vectors` test pin the SAME vectors; drift fails a test.
 *
 * - resolved id (`sourceTrackId || trackId`), trimmed, non-empty
 *   → `id::<lowercased-id>`
 * - otherwise → `<artist>::<title>` (trimmed, lowercased)
 *
 * NOTE: TS trims artist/title; Rust trims only the id check. The pinned
 * vectors use trimmed names, where both sides agree exactly.
 */
export interface StreamKeyInput {
  title?: string | null;
  artist?: string | null;
  trackId?: string | null;
  sourceTrackId?: string | null;
}

/** Resolved id for a track: the source id wins over the local id. */
export function resolveStreamId(track: Pick<StreamKeyInput, 'trackId' | 'sourceTrackId'>): string | null {
  const tid = (track.sourceTrackId || track.trackId || '').trim();
  return tid || null;
}

export function makeStreamCacheKey(input: StreamKeyInput): string {
  const tid = (input.sourceTrackId || input.trackId || '').trim();
  if (tid) return `id::${tid.toLowerCase()}`;
  const artist = (input.artist || '').trim().toLowerCase();
  const title = (input.title || '').trim().toLowerCase();
  return `${artist}::${title}`;
}
