import { describe, expect, it, afterEach, mock } from 'bun:test';

// Guards for perf F1: one pipeline — canonical keys, in-flight dedupe,
// per-URL invoke budget, bounded memory.
const invokeMock = mock();

mock.module('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));

import { normalizeImageUrl, fetchImage, getImageB64 } from './imageService';

afterEach(() => {
  try {
    delete (globalThis as Record<string, unknown>).window;
  } catch { /* noop */ }
});

function tauri() {
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
}

describe('imageService (F1)', () => {
  it('drops volatile params so equal images share one key', () => {
    const a = normalizeImageUrl('https://img.test/c.jpg?t=123&_=x&v=2');
    const b = normalizeImageUrl('https://img.test/c.jpg');
    expect(a).toBe(b);
  });

  it('keeps meaningful params and sorts them for stability', () => {
    const a = normalizeImageUrl('https://img.test/c.jpg?b=2&a=1');
    const b = normalizeImageUrl('https://img.test/c.jpg?a=1&b=2');
    expect(a).toBe(b);
    expect(a).toContain('a=1');
  });

  it('rejects known placeholders', () => {
    expect(normalizeImageUrl('https://x.test/default_avatar.png')).toBe('');
    expect(normalizeImageUrl('https://x.test/2a96cbd8b46e442fc41c2b86b821562f.jpg')).toBe('');
    expect(normalizeImageUrl('')).toBe('');
  });

  it('buckets provider size hints (thumbnails 64/128/300/640)', () => {
    expect(normalizeImageUrl('https://is1.mzstatic.com/image/abc/100x100bb.jpg', 300)).toContain('300x300bb');
    expect(normalizeImageUrl('https://cdn-images.dzcdn.net/images/cover/x/500x500-000000-80-0-0.jpg', 128)).toContain('/128x128-');
    // No size requested: original preserved (no upscale risk).
    expect(normalizeImageUrl('https://is1.mzstatic.com/image/abc/100x100bb.jpg')).toContain('100x100bb');
  });

  it('uses the full Spotify album cover for large artwork', () => {
    const small = 'https://i.scdn.co/image/ab67616d00004851c3deb4ba912e7b0a7c160f74';
    const large = 'https://i.scdn.co/image/ab67616d0000b273c3deb4ba912e7b0a7c160f74';
    expect(normalizeImageUrl(small, 640)).toBe(large);
    expect(normalizeImageUrl(small, 64)).toBe(small);
    expect(normalizeImageUrl(small)).toBe(small);
    const otherHost = small.replace('i.scdn.co', 'example.com');
    expect(normalizeImageUrl(otherHost, 640)).toBe(otherHost);
  });

  it('dedupes concurrent mounts into ONE invoke (invoke-count budget)', async () => {
    tauri();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue('data:image/jpeg;base64,AAA');
    const url = 'https://img.test/dedupe/cover.jpg';
    const results = await Promise.all([
      fetchImage(url), fetchImage(url), fetchImage(url), fetchImage(url), fetchImage(url),
    ]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('fetch_image_base64', { url });
    for (const r of results) expect(r).toBe('data:image/jpeg;base64,AAA');
    expect(getImageB64(url)).toBe('data:image/jpeg;base64,AAA');
  });

  it('serves repeat visits from memory with zero invokes', async () => {
    tauri();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue('data:image/jpeg;base64,BBB');
    const url = 'https://img.test/repeat/other.jpg';
    await fetchImage(url);
    await fetchImage(url);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the unbucketed URL when a bucket 404s', async () => {
    tauri();
    invokeMock.mockReset();
    const plain = 'https://is1.mzstatic.com/image/abc/100x100bb.jpg';
    invokeMock.mockImplementation(async (_cmd: string, args: { url: string }) => {
      if (args.url.includes('640x640bb')) return null; // strict CDN
      if (args.url.includes('100x100bb')) return 'data:image/jpeg;base64,CCC';
      return null;
    });
    const out = await fetchImage(plain, 640);
    expect(out).toBe('data:image/jpeg;base64,CCC');
  });
});
