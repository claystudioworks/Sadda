/**
 * AudioCacheService
 * 
 * High-performance, bit-exact (lossless) audio stream & buffer caching system.
 * - Prevents redundant API lookups for resolved track streams.
 * - Buffers audio as raw binary Blobs served via local `blob:` URLs for 0-latency repeats.
 * - Retains original audio quality with zero re-encoding or compression artifacts.
 * - Employs LRU memory management to keep system memory clean.
 */

import { createLogger } from '../utils/logger';
import { LruCache } from '../lib/lruCache';
import { makeStreamCacheKey } from '../utils/streamKey';

const log = createLogger('AudioCache');

interface CachedStream {
  url: string;
  blobUrl?: string;
  timestamp: number;
}

export class AudioCacheService {
  // Shared LRU+TTL implementation (lib/lruCache.ts): 1 h TTL, 200-entry hard
  // bound, blob URLs revoked on eviction (was: hand-rolled Map eviction).
  private static urlCache = new LruCache<CachedStream>({
    max: 200,
    ttlMs: 60 * 60 * 1000,
    onEvict: (key, item) => {
      if (item.blobUrl) {
        try { URL.revokeObjectURL(item.blobUrl); } catch { /* noop */ }
      }
      try { AudioCacheService.blobCache.delete(key); } catch { /* noop */ }
    },
  });
  private static blobCache = new Map<string, { blobUrl: string; timestamp: number }>();
  private static MAX_BLOB_CACHE_SIZE = 15; // Retain max 15 recent tracks in RAM
  private static URL_CACHE_TTL_MS = 60 * 60 * 1000; // 1 Hour TTL for resolved URLs

  // Perf F2: the canonical stream-cache key (shared spec with Rust
  // `make_inflight_key`). `id` must be the RESOLVED id
  // (sourceTrackId || trackId) — callers pass it pre-resolved via
  // `resolveStreamId` so prefetch and resolve warm/read the same key.
  // (Memory-only cache: the old `:::` scheme needs no migration.)
  private static getTrackKey(title: string, artist: string, id?: string, coverUrl?: string): string {
    void coverUrl;
    return makeStreamCacheKey({ title, artist, trackId: id });
  }

  private static MAX_URL_CACHE_SIZE = 200; // hard bound: station payloads + streams must not grow forever

  /**
   * Retrieve cached URL (Blob URL or direct stream URL) if available and not expired.
   */
  static getCachedUrl(title: string, artist: string, id?: string, coverUrl?: string): string | null {
    const key = this.getTrackKey(title, artist, id, coverUrl);
    // LruCache handles TTL + LRU promotion on every get.
    const item = this.urlCache.get(key);
    if (!item) return null;
    log.debug('Cache HIT', key);
    return item.blobUrl || item.url;
  }

  /**
   * Store a resolved stream URL into the URL cache.
   */
  static setCachedUrl(title: string, artist: string, url: string, id?: string, coverUrl?: string): void {
    const key = this.getTrackKey(title, artist, id, coverUrl);
    const existing = this.urlCache.get(key);

    // LruCache evicts the least-recently-used entry past its bound automatically.
    this.urlCache.set(key, {
      url,
      blobUrl: existing?.blobUrl,
      timestamp: Date.now(),
    });
  }

  /**
   * Losslessly pre-buffer audio stream into a local Blob URL for instant replay.
   */
  static async getOrBufferAudio(title: string, artist: string, streamUrl: string, id?: string, coverUrl?: string): Promise<string> {
    const key = this.getTrackKey(title, artist, id, coverUrl);

    // 1. Return cached Blob URL if already buffered
    const cachedBlob = this.blobCache.get(key);
    if (cachedBlob) {
      cachedBlob.timestamp = Date.now();
      log.debug('Returning cached blob', key);
      return cachedBlob.blobUrl;
    }

    // 2. Skip Blob conversion for live streams, proxies, playlists, or local file URLs
    if (
      !streamUrl ||
      streamUrl.startsWith('blob:') ||
      streamUrl.startsWith('file:') ||
      streamUrl.includes('127.0.0.1') ||
      streamUrl.includes('localhost') ||
      streamUrl.includes('/proxy') ||
      streamUrl.includes('googlevideo.com') ||
      streamUrl.includes('sndcdn.com') ||
      streamUrl.includes('.m3u8') ||
      streamUrl.includes('.mpd') ||
      streamUrl.includes('.pls') ||
      streamUrl.includes('.m3u')
    ) {
      log.debug('Skipped buffering (skip-list URL)', key, streamUrl);
      return streamUrl;
    }

    try {
      // 3. Lossless fetch of raw audio binary data
      const response = await fetch(streamUrl);
      if (!response.ok) {
        log.warn('Buffering response not ok', key, response.status);
        return streamUrl;
      }

      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);

      // 4. Update caches
      this.blobCache.set(key, { blobUrl, timestamp: Date.now() });
      // Hard bound: evict oldest buffered tracks (revoking their blob URLs).
      while (this.blobCache.size > this.MAX_BLOB_CACHE_SIZE) {
        const oldestKey = this.blobCache.keys().next().value;
        if (oldestKey === undefined || oldestKey === key) break;
        const evicted = this.blobCache.get(oldestKey);
        this.blobCache.delete(oldestKey);
        if (evicted?.blobUrl) { try { URL.revokeObjectURL(evicted.blobUrl); } catch { /* noop */ } }
        // The urlCache entry must stop serving the now-revoked blob URL,
        // exactly like evictOldBlobs() does — otherwise getCachedUrl hands
        // the <audio> element a dead object URL on the next revisit.
        const urlItem = this.urlCache.get(oldestKey);
        if (urlItem) urlItem.blobUrl = undefined;
      }
      // Pass id/coverUrl through so setCachedUrl writes under the SAME key
      // (otherwise it defaults to `artist:::title` and the blob URL below
      // would never attach to the actual id/cover-based cache entry).
      this.setCachedUrl(title, artist, streamUrl, id, coverUrl);

      const urlItem = this.urlCache.get(key);
      if (urlItem) {
        urlItem.blobUrl = blobUrl;
      }

      this.evictOldBlobs();
      return blobUrl;
    } catch (err) {
      log.warn('Lossless buffer failed, using original stream URL', key, err);
      return streamUrl;
    }
  }

  /**
   * Evict oldest cached audio blobs using LRU policy when cache size limit is reached.
   */
  private static evictOldBlobs(): void {
    if (this.blobCache.size <= this.MAX_BLOB_CACHE_SIZE) return;

    const entries = Array.from(this.blobCache.entries()).sort(
      (a, b) => a[1].timestamp - b[1].timestamp
    );

    const toRemoveCount = this.blobCache.size - this.MAX_BLOB_CACHE_SIZE;
    for (let i = 0; i < toRemoveCount; i++) {
      const [key, item] = entries[i];
      try {
        URL.revokeObjectURL(item.blobUrl);
      } catch (e) {}
      this.blobCache.delete(key);

      const urlItem = this.urlCache.get(key);
      if (urlItem) {
        urlItem.blobUrl = undefined;
      }
    }
    log.info('Evicted old blobs from cache', toRemoveCount);
  }

  /**
   * Evict from BOTH caches when a stream is known-dead (V3 probe-aware).
   * Called from <audio>.onerror so a dead googlevideo URL doesn't loop forever
   * in front of the Rust probe+evict path.
   */
  static evictDeadUrl(title: string, artist: string, id?: string, coverUrl?: string): void {
    // Perf F2: one canonical key — the id-vs-title alternate-key hack is gone
    // because prefetch and resolve now share the key builder.
    const key = this.getTrackKey(title, artist, id, coverUrl);
    const item = this.urlCache.get(key);
    if (item?.blobUrl) { try { URL.revokeObjectURL(item.blobUrl); } catch {} }
    this.blobCache.delete(key);
    this.urlCache.delete(key);
    log.info('Evicted dead URL from AudioCache', key);
  }

  /**
   * Clear cache entry for a specific track
   */
  static clearTrackCache(title: string, artist: string, id?: string, coverUrl?: string): void {
    const key = this.getTrackKey(title, artist, id, coverUrl);
    const item = this.blobCache.get(key);
    if (item) {
      try {
        URL.revokeObjectURL(item.blobUrl);
      } catch (e) {}
      this.blobCache.delete(key);
    }
    this.urlCache.delete(key);
    log.info('Cleared track cache', key);
  }

  /**
   * Flush all cached streams and revoke Blob object URLs.
   */
  static clearCache(): void {
    const blobCount = this.blobCache.size;
    this.blobCache.forEach((item) => {
      try {
        URL.revokeObjectURL(item.blobUrl);
      } catch (e) {}
    });
    this.blobCache.clear();
    this.urlCache.clear();
    log.info('Cleared all cache', blobCount);
  }
}
