import { useCallback } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { RecommendedStation } from '../services/recommendationEngine';

/**
 * Opens a recommended radio station as a real playlist page (the same
 * playlist detail view used for user playlists) — exactly like Sadda Picks.
 *
 * Station ids are deterministic per seed artist, so each station keeps one
 * stable sidebar entry; clicking again refreshes it with the latest
 * generated track list.
 */
export function useOpenStation() {
  const { playlists, createPlaylist, updatePlaylist, openPlaylist } = usePlayerStatic();

  return useCallback(
    (station: RecommendedStation) => {
      const existing = playlists.find((p) => p.id === station.id);
      if (existing) {
        updatePlaylist(station.id, {
          title: station.title,
          desc: station.subtitle,
          coverUrl: station.images[0] || existing.coverUrl,
          customTracks: station.tracks,
        });
        openPlaylist(station.id);
      } else {
        createPlaylist({
          id: station.id,
          title: station.title,
          desc: station.subtitle,
          coverUrl: station.images[0] || '',
          initialCustomTracks: station.tracks,
        });
      }
    },
    [playlists, createPlaylist, updatePlaylist, openPlaylist]
  );
}
