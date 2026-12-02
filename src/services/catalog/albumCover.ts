import type { AlbumPageData } from '../../types';

/**
 * Every track on an album page shares the album's artwork.
 *
 * YT Music album rows usually carry no thumbnail of their own, so the backends
 * fall back to `i.ytimg.com/vi/<videoId>/…` — a frame of the music video. Left
 * as-is, the player bar / MediaSession / MPRIS show that frame while the page
 * header shows the real cover. Stamp the album cover onto each track instead.
 */
export function applyAlbumCoverToTracks(page: AlbumPageData): AlbumPageData {
  const cover = page.coverUrl?.trim();
  if (!cover || !Array.isArray(page.tracks)) return page;
  if (page.tracks.every(t => t.coverUrl === cover)) return page;
  return {
    ...page,
    tracks: page.tracks.map(t => (t.coverUrl === cover ? t : { ...t, coverUrl: cover })),
  };
}
