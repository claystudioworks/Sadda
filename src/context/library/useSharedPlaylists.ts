import React, { useCallback } from 'react';

import { Track, Playlist } from '../../types';

import { SharedPlaylistResult } from '../../services/saddaCloud';


import type { LibraryValue } from '../LibraryContext';

export function useSharedPlaylists({ setPlaylists }: { setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>> }) {

  // ── Library bridge (playback scrobbling, navigation shared playlists) ────
  const ensureSharedPlaylist = useCallback((shared: SharedPlaylistResult): string | null => {
    const sharedId = `shared_${shared.id}`;
    const nowIso = new Date().toISOString();
    setPlaylists((prev) => {
      const existing = prev.find((p) => p.id === sharedId);
      const mappedTracks: Track[] = (shared.tracks || []).map((tr, idx) => ({
        ...tr,
        id: tr.id || `sh_${shared.id}_${idx}`,
        dateAdded: tr.dateAdded || nowIso,
      }));
      if (existing) {
        return prev.map((p) =>
          p.id === sharedId
            ? {
                ...p,
                title: shared.title || p.title,
                desc: shared.description || p.desc,
                coverUrl: shared.coverUrl || p.coverUrl,
                customTracks: mappedTracks,
              }
            : p
        );
      }
      const newPl: Playlist = {
        id: sharedId,
        title: shared.title || 'Sadda Playlist',
        titleAr: shared.title || 'قائمة sadda',
        desc:
          shared.description ||
          (shared.ownerUsername ? `Shared by @${shared.ownerUsername}` : 'Shared with you on sadda'),
        descAr: '',
        coverUrl: shared.coverUrl || '',
        isPublic: false,
        tracks: [],
        customTracks: mappedTracks,
        createdAt: new Date().toISOString(),
        author: shared.ownerUsername ? `@${shared.ownerUsername}` : undefined,
      };
      return [...prev, newPl];
    });
    return sharedId;
  }, []);

  return { ensureSharedPlaylist };
}
