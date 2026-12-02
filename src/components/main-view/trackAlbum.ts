import type { Track } from '../../types';

/** Album label for display/sorting; singles without an album read "<Artist> Single". */
export const getTrackAlbum = (tr: Track): string => {
  if (tr.album && tr.album.trim()) return tr.album;
  return tr.a ? `${tr.a} Single` : 'Unknown Album';
};
