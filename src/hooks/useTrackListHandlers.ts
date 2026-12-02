import type React from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import type { Track } from '../types';
import { useStableCallback } from './useStableCallback';

export interface TrackListHandlerOptions {
  /** Queue handed to the player when a row plays (usually the rendered list). */
  playQueue: Track[];
  /** Playlist the rows belong to: enables index-aware context menus. */
  playlistId?: string;
  /**
   * Maps a rendered row index to the track's index in the playlist's stored
   * order. Required whenever the rendered list is sorted or filtered, so
   * context menu actions target the right track.
   */
  toSourceIndex?: (rowIndex: number) => number;
  onInspectArtist?: (artist: string | Track, fallbackTrack?: Track) => void;
  onInspectAlbum?: (artist: string, album: string, albumId?: string) => void;
}

/**
 * Stable (identity-preserving) TrackRow callbacks for one list.
 *
 * Rows are memoized; inline lambdas per row defeat that and re-render every
 * row on every parent render. These handlers never change identity and
 * always see the latest props, so a parent re-render costs O(visible rows
 * whose data changed), not O(list length).
 */
export function useTrackListHandlers({
  playQueue,
  playlistId,
  toSourceIndex,
  onInspectArtist,
  onInspectAlbum,
}: TrackListHandlerOptions) {
  const {
    playTrack,
    toggleLike,
    inspectArtist,
    inspectAlbum,
    openContextMenu,
    openAddToPlaylistPalette,
  } = usePlayerStatic();

  const sourceIndex = (rowIndex: number) => (toSourceIndex ? toSourceIndex(rowIndex) : rowIndex);

  const onPlay = useStableCallback((track: Track, index: number) => {
    // When playing from a list that is not the queue itself (e.g. a "top 5"
    // slice of a longer tab), start at the track's position in that queue.
    const queueIndex = playQueue[index] === track ? index : playQueue.indexOf(track);
    playTrack(track, playQueue, queueIndex >= 0 ? queueIndex : index);
  });
  const onToggleLike = useStableCallback((track: Track) => toggleLike(track));
  const handleInspectArtist = useStableCallback((artist: string | Track, fallbackTrack?: Track) =>
    // Keep the row's track: it carries the artist ids the page should open by.
    onInspectArtist ? onInspectArtist(artist, fallbackTrack) : inspectArtist(artist, fallbackTrack)
  );
  const handleInspectAlbum = useStableCallback((artist: string, album: string, albumId?: string) =>
    onInspectAlbum
      ? onInspectAlbum(artist, album, albumId)
      : inspectAlbum(albumId ? { id: albumId, artist, album } : artist, album)
  );
  const onQuickAdd = useStableCallback((track: Track) => openAddToPlaylistPalette([track]));
  const onContextMenu = useStableCallback((e: React.MouseEvent, track: Track, index: number) =>
    playlistId
      ? openContextMenu(e, 'track', track, { trackIndex: sourceIndex(index), playlistId })
      : openContextMenu(e, 'track', track)
  );
  return {
    onPlay,
    onToggleLike,
    onInspectArtist: handleInspectArtist,
    onInspectAlbum: handleInspectAlbum,
    onQuickAdd,
    onContextMenu,
  };
}
