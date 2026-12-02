/**
 * policy.ts — per-type staleTime/gcTime/persist (perf Batch 4).
 * Single table so every cache in the app answers the same question the
 * same way: "how stale may this be before a background revalidate?"
 */
export type ResourceKind =
  | 'shelf'
  | 'search'
  | 'artist'
  | 'album'
  | 'playlist'
  | 'lyrics'
  | 'stream'
  | 'recs';

export interface ResourcePolicy {
  /** Fresh window: serve sync, no network. */
  staleTime: number;
  /** Persist to SQLite kv_store (survives restarts) when true. */
  persist: boolean;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const RESOURCE_POLICY: Record<ResourceKind, ResourcePolicy> = {
  shelf: { staleTime: 30 * MIN, persist: true },
  search: { staleTime: 5 * MIN, persist: false },
  artist: { staleTime: DAY, persist: true },
  album: { staleTime: DAY, persist: true },
  playlist: { staleTime: 10 * MIN, persist: true },
  lyrics: { staleTime: 7 * DAY, persist: true },
  // Streams own their Rust-side TTL+probe lifecycle; the TS layer only
  // dedupes in-flight resolves for 5 minutes, never persists URLs.
  stream: { staleTime: 5 * MIN, persist: false },
  recs: { staleTime: HOUR, persist: true },
};
