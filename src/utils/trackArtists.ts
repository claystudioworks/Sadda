import type { AlbumTarget, Track } from '../types';

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Resolves which artist a click on `clickedName` means for `track`, with that
 * artist's own platform id when the track carries per-artist ids
 * (`artists` / `artistIds`, aligned by index).
 *
 * Returns null when the click is on the whole credit (or nothing), so callers
 * keep using the track's primary artist and `artistId`.
 */
export function pickTrackArtist(
  track: Track,
  clickedName: string,
): { name: string; id?: string } | null {
  const clicked = clickedName.trim();
  if (!clicked || norm(clicked) === norm(track.a || '')) return null;

  const names = track.artists || [];
  const ids = track.artistIds || [];
  const idx = names.findIndex((n) => norm(n) === norm(clicked));
  if (idx >= 0) {
    return { name: names[idx], id: ids[idx] || undefined };
  }
  // A name we have no link for: never attach another artist's id to it.
  return { name: clicked };
}

/** The platform id for one named artist on a track, if linked. */
export function artistIdForName(track: Track, name: string): string | undefined {
  const picked = pickTrackArtist(track, name);
  return picked ? picked.id : track.artistId;
}

/** Album navigation target for a track, carrying its platform album id when linked. */
export function albumTargetFromTrack(track: Track, albumName?: string): AlbumTarget {
  return {
    id: track.albumId || undefined,
    artist: track.a,
    album: albumName || track.album || '',
  };
}
