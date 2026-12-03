import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { AudioCacheService } from './audioCache';

/**
 * The blob cache holds 15 tracks; buffering the 16th evicts the oldest and
 * revokes its blob URL. `getCachedUrl` must then fall back to the original
 * stream URL — handing the <audio> element a revoked `blob:` URL makes
 * playback of the revisited track fail.
 */
describe('AudioCacheService eviction must not leave revoked blob URLs in the url cache', () => {
  const MAX_BLOB_CACHE_SIZE = 15; // keep in sync with AudioCacheService
  const created: string[] = [];
  const revoked: string[] = [];
  const originalFetch = globalThis.fetch;
  // Node's URL has no createObjectURL/revokeObjectURL; stub them like a browser.
  type BlobUrlHost = { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void };
  const urlCtor = URL as unknown as BlobUrlHost;

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    let n = 0;
    urlCtor.createObjectURL = (_b: Blob) => {
      const u = `blob:mock-${n++}`;
      created.push(u);
      return u;
    };
    urlCtor.revokeObjectURL = (u: string) => { revoked.push(u); };
    globalThis.fetch = mock(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(['audio-bytes']),
    })) as unknown as typeof fetch;
  });

  afterEach(() => {
    delete urlCtor.createObjectURL;
    delete urlCtor.revokeObjectURL;
    globalThis.fetch = originalFetch;
  });

  it('getCachedUrl falls back to the stream URL after the blob was evicted and revoked', async () => {
    for (let i = 0; i <= MAX_BLOB_CACHE_SIZE; i++) {
      const url = await AudioCacheService.getOrBufferAudio(
        `Title ${i}`,
        `Artist ${i}`,
        `https://cdn.example.com/audio-${i}.mp3`,
        `id-${i}`
      );
      expect(url.startsWith('blob:')).toBe(true);
    }

    // Track 0 was evicted while buffering track 15 and its blob URL revoked.
    expect(revoked).toContain(created[0]);

    // The evicted entry must not serve that dead URL anymore...
    const evictedUrl = AudioCacheService.getCachedUrl('Title 0', 'Artist 0', 'id-0');
    expect(evictedUrl).toBe('https://cdn.example.com/audio-0.mp3');

    // ...while live entries still hand out their blob URL.
    const liveUrl = AudioCacheService.getCachedUrl('Title 15', 'Artist 15', 'id-15');
    expect(liveUrl).toBe(created[created.length - 1]);
  });
});
