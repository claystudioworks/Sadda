/**
 * entityStore.ts — normalized entity store (Batch 4).
 * Tracks/albums/artists keyed by canonical id (utils/identity), so an
 * entity fetched by search, a playlist, and an album page is stored and
 * rendered ONCE. Bounded LRU per map; field merge prefers defined values.
 */
import { LruCache } from '../../lib/lruCache';
import { getTrackEntityKey, getArtistKey, getAlbumKey } from '../../utils/identity';
import type { Track } from '../../types';

const MAX_ENTITIES = 2000;

function merge<T extends Record<string, unknown>>(prev: T, next: Partial<T>): T {
  const out: Record<string, unknown> = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out as T;
}

class EntityMap<T extends Record<string, unknown>> {
  private cache = new LruCache<T>({ max: MAX_ENTITIES });
  upsert(key: string, value: Partial<T>): T {
    const prev = this.cache.get(key);
    const merged = prev ? merge(prev, value) : (value as T);
    this.cache.set(key, merged);
    return merged;
  }
  get(key: string): T | undefined {
    return this.cache.get(key);
  }
  clear(): void {
    this.cache.clear();
  }
  get size(): number {
    return this.cache.size;
  }
}

const tracks = new EntityMap<Track & Record<string, unknown>>();
const albums = new EntityMap<Record<string, unknown>>();
const artists = new EntityMap<Record<string, unknown>>();

export function upsertTrack(t: Partial<Track> & { id?: string; t?: string; a?: string }): Track {
  const key = getTrackEntityKey({ id: t.id ?? '', t: t.t ?? '', a: t.a ?? '' });
  return tracks.upsert(key, t as Track & Record<string, unknown>) as Track;
}

export function getTrack(id: string): Track | undefined {
  return tracks.get(id.toLowerCase().startsWith('id:') ? id.toLowerCase() : `id:${id.toLowerCase()}`);
}

export function entityStats(): { tracks: number; albums: number; artists: number } {
  return { tracks: tracks.size, albums: albums.size, artists: artists.size };
}

/** Test-only reset (isolates unit tests; never called in prod). */
export function resetEntityStoreForTests(): void {
  tracks.clear();
  albums.clear();
  artists.clear();
}
