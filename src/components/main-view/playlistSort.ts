/**
 * Pure playlist display ordering (search filter + column sort), kept out of
 * the view so it is testable and cheap to memoize.
 */
import type { Track } from '../../types';
import { getTrackTimestamp } from '../../utils/dateUtils';
import { getTrackAlbum } from './trackAlbum';

export type PlaylistSortField = 'custom' | 'title' | 'artist' | 'album' | 'date' | 'duration';

/**
 * Filters + sorts a playlist for display, keeping each row's index in the
 * stored playlist. Sort keys are computed once per track (not per compare).
 */
export function sortAndFilterTracks(
  tracks: readonly Track[],
  query: string,
  field: PlaylistSortField,
  direction: 'asc' | 'desc',
  playlistCreatedAt?: string
): { tracks: Track[]; sourceIndices: number[] } {
  let rows = tracks.map((track, sourceIndex) => ({ track, sourceIndex }));

  const q = query.trim().toLowerCase();
  if (q) {
    rows = rows.filter(({ track: tr }) =>
      (tr.t || '').toLowerCase().includes(q) ||
      (tr.a || '').toLowerCase().includes(q) ||
      (getTrackAlbum(tr) || '').toLowerCase().includes(q)
    );
  }

  if (field !== 'custom') {
    const sortKey = (tr: Track): string | number => {
      switch (field) {
        case 'title': return (tr.t || '').toLowerCase();
        case 'artist': return (tr.a || '').toLowerCase();
        case 'album': return getTrackAlbum(tr).toLowerCase();
        case 'date': return getTrackTimestamp(tr, playlistCreatedAt);
        case 'duration': return tr.durationSec || 0;
      }
    };
    const dir = direction === 'asc' ? 1 : -1;
    rows = rows
      .map((row) => ({ row, key: sortKey(row.track) }))
      .sort((a, b) => (a.key < b.key ? -dir : a.key > b.key ? dir : 0))
      .map(({ row }) => row);
  }

  return { tracks: rows.map((r) => r.track), sourceIndices: rows.map((r) => r.sourceIndex) };
}
