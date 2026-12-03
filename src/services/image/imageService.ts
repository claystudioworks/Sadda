/**
 * imageService.ts — ONE owner for every image in the app (perf F1).
 *
 * Replaces three overlapping layers that cached the same bytes under
 * different keys: SmartImage's module Maps, backend/audio's imageBase64Cache,
 * and ad-hoc raw <img> fetches with no dedupe at all.
 *
 * - Canonical URL normalization (+ thumbnail size buckets 64/128/300/640) so
 *   equal images share one key.
 * - TanStack Query dedupes in-flight native image requests.
 * - In-memory LRU of data URIs (decoded-image fast path for remounts).
 * - Persistent disk cache in Rust (content-addressed .bin + hot moka),
 *   reached through ONE invoke per URL per session.
 * - No new dependencies. No behavior change for non-image code.
 */
import { LruCache } from '../../lib/lruCache';
import { normalizeLastFmImageUrl } from '../catalogService';
import { createLogger } from '../../utils/logger';
import { fetchTransientQuery, queryClient } from '../queryClient';

const log = createLogger('ImageService');

export type ArtSize = 64 | 128 | 300 | 640;

/** Query params that bust caches but never change the bytes. */
const VOLATILE_PARAMS = new Set([
  't', '_', 'cb', 'cachebuster', 'cache', 'timestamp', 'ts', 'rand', 'r', 'v',
]);

const MAX_MEMORY_IMAGES = 500;

const memoryCache = new LruCache<string>({ max: MAX_MEMORY_IMAGES });
const imageQueryScope = ['media', 'image'] as const;

let hits = 0;
let misses = 0;

/** Dev-panel counters (PERF_DEBUG): hit rate of the single image pipeline. */
export function imageCacheStats(): { hits: number; misses: number; memory: number; inflight: number } {
  return { hits, misses, memory: memoryCache.size, inflight: queryClient.isFetching({ queryKey: imageQueryScope }) };
}

/**
 * Canonical key for an image URL. Returns '' when the URL is a known
 * placeholder (same blocklist SmartImage used — behavior preserved).
 * When `size` is given, provider size hints are rewritten to that bucket so
 * lists never fetch full-size art (no Rust re-encoding needed).
 */
export function normalizeImageUrl(raw?: string, size?: ArtSize): string {
  if (!raw || typeof raw !== 'string') return '';
  let url = normalizeLastFmImageUrl(raw);
  if (!url) return '';
  const s = size ?? 0;
  try {
    // Provider size-bucket rewrites (conservative regexes, fallback = as-is).
    if (s > 0) {
      // iTunes: https://…/100x100bb.jpg -> /300x300bb.jpg
      url = url.replace(/\d+x\d+bb(\.[a-z]+)?$/i, `${s}x${s}bb$1`);
      // Deezer: …/500x500-000000-80-0-0.jpg -> /300x300-…
      url = url.replace(/\/\d+x\d+-/, `/${s}x${s}-`);
      // Last.fm: …/300x300/… -> /64x64/…
      url = url.replace(/\/\d+x\d+\//, `/${s}x${s}/`);
      // Google user content: =s176-c-k-… -> =s64-c-k-… (digits after =s only)
      url = url.replace(/=s\d+/, `=s${s}`);
    }
    const u = new URL(url);
    // Spotify album art uses different file IDs for each resolution.
    // Upgrade known thumbnail variants when a large cover is requested.
    if (
      s === 640 &&
      (u.hostname === 'i.scdn.co' || u.hostname.endsWith('.spotifycdn.com'))
    ) {
      u.pathname = u.pathname.replace(
        /^\/image\/ab67616d(?:00004851|00001e02)([0-9a-f]{24})$/,
        '/image/ab67616d0000b273$1',
      );
    }
    // Drop volatile params + sort the rest for a stable key.
    const kept: Array<[string, string]> = [];
    u.searchParams.forEach((v, k) => {
      if (!VOLATILE_PARAMS.has(k.toLowerCase())) kept.push([k, v]);
    });
    kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    u.search = '';
    for (const [k, v] of kept) u.searchParams.append(k, v);
    return u.toString();
  } catch {
    return url;
  }
}

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function transportFetch(url: string): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const dataUrl = await invoke<string>('fetch_image_base64', { url });
    return dataUrl || null;
  } catch (err) {
    log.debug('transport fetch_image_base64 error:', err);
    return null;
  }
}

/** Synchronous read of an already-cached data URI (or null). */
export function getImageB64(url: string, size?: ArtSize): string | null {
  const key = normalizeImageUrl(url, size);
  if (!key) return null;
  const hit = memoryCache.get(key);
  if (hit !== undefined) {
    hits += 1;
    return hit;
  }
  return null;
}

/**
 * Fetch an image as a data URI through the single pipeline:
 * memory LRU -> shared in-flight -> Rust disk cache (via one invoke).
 * Returns null when unavailable (caller falls back to resolvers/placeholder).
 */
export async function fetchImage(url: string, size?: ArtSize): Promise<string | null> {
  const key = normalizeImageUrl(url, size);
  if (!key || !isTauri()) return null;
  const cached = memoryCache.get(key);
  if (cached !== undefined) {
    hits += 1;
    return cached;
  }
  const load = async () => {
    const existing = memoryCache.get(key);
    if (existing !== undefined) { hits += 1; return existing; }
    misses += 1;
    const bytes = await transportFetch(key);
    if (bytes) memoryCache.set(key, bytes);
    return bytes;
  };
  // Signed art URLs must not appear in Query keys. Cache bytes only in the
  // bounded LRU/Rust pipeline, not in an additional Query cache.
  const digest = await globalThis.crypto?.subtle?.digest('SHA-256', new TextEncoder().encode(key)).catch(() => null);
  const data = digest ? await queryClient.fetchQuery({
    queryKey: [...imageQueryScope, Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')],
    queryFn: load,
    gcTime: 0,
    staleTime: 0,
  }) : await fetchTransientQuery(imageQueryScope, load);
  if (!data && size && normalizeImageUrl(url) !== key) return fetchImage(url);
  return data;
}

/** Legacy alias (SmartImage-era name): identical to fetchImage. */
export const fetchImageB64 = fetchImage;
