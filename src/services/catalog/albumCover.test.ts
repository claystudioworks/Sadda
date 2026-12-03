import { describe, it, expect } from 'bun:test';
import { applyAlbumCoverToTracks } from './albumCover';
import type { AlbumPageData } from '../../types';

const page = (coverUrl: string, trackCovers: Array<string | undefined>): AlbumPageData => ({
  name: 'Vulnicura',
  artist: 'Björk',
  coverUrl,
  tracks: trackCovers.map((c, i) => ({ id: `yt_vid${i}`, t: `Track ${i}`, a: 'Björk', coverUrl: c })),
} as AlbumPageData);

describe('applyAlbumCoverToTracks', () => {
  it('replaces per-track music-video thumbnails with the album cover', () => {
    const out = applyAlbumCoverToTracks(page('https://lh3.googleusercontent.com/album=w544-h544', [
      'https://i.ytimg.com/vi/vid0/hqdefault.jpg',
      undefined,
    ]));
    expect(out.tracks.map(t => t.coverUrl)).toEqual([
      'https://lh3.googleusercontent.com/album=w544-h544',
      'https://lh3.googleusercontent.com/album=w544-h544',
    ]);
  });

  it('keeps track covers when the album has no cover', () => {
    const out = applyAlbumCoverToTracks(page('', ['https://i.ytimg.com/vi/vid0/hqdefault.jpg']));
    expect(out.tracks[0].coverUrl).toBe('https://i.ytimg.com/vi/vid0/hqdefault.jpg');
  });

  it('returns the same object when nothing changes', () => {
    const p = page('https://x/cover.jpg', ['https://x/cover.jpg']);
    expect(applyAlbumCoverToTracks(p)).toBe(p);
  });
});
