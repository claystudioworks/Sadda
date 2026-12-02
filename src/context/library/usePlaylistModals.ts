import { useState, useCallback } from 'react';

import { Track, Playlist } from '../../types';

export function usePlaylistModals() {
  // ── Playlist modal state ─────────────────────────────────────────────────
  const [isPlaylistModalOpen, setIsPlaylistModalOpen] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [pendingInitialTracks, setPendingInitialTracks] = useState<Track[] | null>(null);

  const openCreatePlaylistModal = useCallback((options?: { initialTracks?: Track[] }) => {
    setEditingPlaylist(null);
    setPendingInitialTracks(options?.initialTracks && options.initialTracks.length > 0 ? [...options.initialTracks] : null);
    setIsPlaylistModalOpen(true);
  }, []);

  const openEditPlaylistModal = useCallback((playlist: Playlist) => {
    setEditingPlaylist(playlist);
    setPendingInitialTracks(null);
    setIsPlaylistModalOpen(true);
  }, []);

  const closePlaylistModal = useCallback(() => {
    setIsPlaylistModalOpen(false);
    setPendingInitialTracks(null);
  }, []);

  return { isPlaylistModalOpen, editingPlaylist, pendingInitialTracks, openCreatePlaylistModal, openEditPlaylistModal, closePlaylistModal };
}
