import React, { useState, useCallback } from 'react';

import { Track } from '../../types';


import type { LibraryValue } from '../LibraryContext';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function usePlaylistTracks({ playlists, setPlaylists, likedTracks, setLikedTracks, pushUndo }: { playlists: LibraryValue['playlists']; setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>>; likedTracks: LibraryValue['likedTracks']; setLikedTracks: React.Dispatch<React.SetStateAction<LibraryValue['likedTracks']>>; pushUndo: LibraryValue['pushUndo'] }) {
  const [copiedTracks, setCopiedTracks] = useState<Track[]>([]);

  const copyTracks = useCallback((tracks: Track[]) => {
    setCopiedTracks(tracks);
  }, []);

  const addTracksToPlaylist = useCallback((
    playlistId: string,
    tracks: Track[]
  ): { addedCount: number; skippedCount: number; addedTrackIds: string[]; undo: () => void } => {
    if (!tracks || tracks.length === 0) {
      return { addedCount: 0, skippedCount: 0, addedTrackIds: [], undo: () => { } };
    }

    const tracksWithIds = tracks.map((tr, idx) => ({
      ...tr,
      id: tr.id || `tr_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      dateAdded: tr.dateAdded || new Date().toISOString(),
    }));

    if (playlistId === 'liked_songs') {
      const addedTrackIds: string[] = [];
      const toAdd: Track[] = [];
      let skippedCount = 0;

      tracksWithIds.forEach((tr) => {
        const exists = likedTracks.some(
          (t) =>
            (t.t.trim().toLowerCase() === tr.t.trim().toLowerCase() &&
              t.a.trim().toLowerCase() === tr.a.trim().toLowerCase()) ||
            (t.id && tr.id && (t.id.startsWith('yt_') || t.id.startsWith('sc_')) && t.id === tr.id)
        );
        if (!exists) {
          toAdd.push(tr);
          if (tr.id) addedTrackIds.push(tr.id);
        } else {
          skippedCount++;
        }
      });

      if (toAdd.length > 0) {
        setLikedTracks((prev) => [...toAdd, ...prev]);
      }

      const undo = () => {
        setLikedTracks((prev) => prev.filter((t) => !addedTrackIds.includes(t.id || '')));
      };

      return { addedCount: toAdd.length, skippedCount, addedTrackIds, undo };
    }

    const target = playlists.find((p) => p.id === playlistId);
    // Folders hold no audible tracks - refuse writes so picker/drag targets
    // can never vanish tracks into invisible folder customTracks.
    if (target?.isFolder) {
      return { addedCount: 0, skippedCount: tracks.length, addedTrackIds: [], undo: () => { } };
    }
    const custom = target?.customTracks || [];
    const toAdd: Track[] = [];
    let skippedCount = 0;
    tracksWithIds.forEach((tr) => {
      const exists = custom.some(
        (t) =>
          (t.t.trim().toLowerCase() === tr.t.trim().toLowerCase() &&
            t.a.trim().toLowerCase() === tr.a.trim().toLowerCase()) ||
          (t.id && tr.id && (t.id.startsWith('yt_') || t.id.startsWith('sc_')) && t.id === tr.id)
      );
      if (!exists) {
        toAdd.push(tr);
      } else {
        skippedCount++;
      }
    });
    const addedTrackIds: string[] = toAdd.map((t) => t.id || '').filter(Boolean);
    const addedCount = toAdd.length;

    if (toAdd.length > 0) {
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id === playlistId) {
            const prevCustom = p.customTracks || [];
            const fresh = toAdd.filter(
              (tr) =>
                !prevCustom.some(
                  (t) =>
                    (t.t.trim().toLowerCase() === tr.t.trim().toLowerCase() &&
                      t.a.trim().toLowerCase() === tr.a.trim().toLowerCase()) ||
                    (t.id && tr.id && (t.id.startsWith('yt_') || t.id.startsWith('sc_')) && t.id === tr.id)
                )
            );
            if (fresh.length === 0) return p;
            return {
              ...p,
              customTracks: [...prevCustom, ...fresh],
            };
          }
          return p;
        })
      );
    }

    const undo = () => {
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id === playlistId && p.customTracks) {
            return {
              ...p,
              customTracks: p.customTracks.filter((t) => !addedTrackIds.includes(t.id || '')),
            };
          }
          return p;
        })
      );
    };

    if (addedCount > 0) {
      pushUndo(undo, 'add_tracks');
    }

    return { addedCount, skippedCount, addedTrackIds, undo };
  }, [likedTracks, playlists, pushUndo]);
  const addTrackToPlaylist = useCallback((playlistId: string, track: Track) => {
    addTracksToPlaylist(playlistId, [track]);
  }, [addTracksToPlaylist]);


  const reorderPlaylistTracks = useCallback((playlistId: string, fromIndex: number, toIndex: number, skipUndo = false) => {
    if (fromIndex === toIndex) return;
    setPlaylists((prev) =>
      prev.map((p) => {
        if (p.id === playlistId) {
          if (p.customTracks && p.customTracks.length > 0) {
            const list = [...p.customTracks];
            const [moved] = list.splice(fromIndex, 1);
            if (moved) list.splice(toIndex, 0, moved);
            return { ...p, customTracks: list };
          } else if (p.tracks && p.tracks.length > 0) {
            const list = [...p.tracks];
            const [moved] = list.splice(fromIndex, 1);
            if (moved !== undefined) list.splice(toIndex, 0, moved);
            return { ...p, tracks: list };
          }
        }
        return p;
      })
    );

    if (!skipUndo) {
      pushUndo(() => reorderPlaylistTracks(playlistId, toIndex, fromIndex, true), 'reorder_tracks');
    }
  }, [pushUndo]);

  const removeTrackFromPlaylist = useCallback((playlistId: string, trackIndex: number) => {
    setPlaylists((prev) => prev.map(p => {
      if (p.id === playlistId) {
        if (p.customTracks && p.customTracks.length > 0) {
          const updatedCustom = p.customTracks.filter((_, idx) => idx !== trackIndex);
          return { ...p, customTracks: updatedCustom };
        } else {
          const updatedTracks = p.tracks.filter((_, idx) => idx !== trackIndex);
          return { ...p, tracks: updatedTracks };
        }
      }
      return p;
    }));
    log.info('Track removed from playlist', { playlistId, trackIndex, trackCount: playlists.find(p => p.id === playlistId)?.customTracks?.length ?? 0 });
  }, [playlists]);

  const removeTracksFromPlaylist = useCallback((playlistId: string, trackIndices: number[]) => {
    const indexSet = new Set(trackIndices);
    let removedTracks: { index: number; track: Track | number }[] = [];

    setPlaylists((prev) =>
      prev.map((p) => {
        if (p.id === playlistId) {
          if (p.customTracks && p.customTracks.length > 0) {
            removedTracks = p.customTracks
              .map((tr, idx) => ({ index: idx, track: tr }))
              .filter((item) => indexSet.has(item.index));
            const updatedCustom = p.customTracks.filter((_, idx) => !indexSet.has(idx));
            return { ...p, customTracks: updatedCustom };
          } else if (p.tracks && p.tracks.length > 0) {
            const updatedTracks = p.tracks.filter((_, idx) => !indexSet.has(idx));
            return { ...p, tracks: updatedTracks };
          }
        }
        return p;
      })
    );

    const undo = () => {
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id === playlistId && p.customTracks) {
            const restored = [...p.customTracks];
            removedTracks.forEach(({ index, track }) => {
              restored.splice(Math.min(index, restored.length), 0, track as Track);
            });
            return { ...p, customTracks: restored };
          }
          return p;
        })
      );
    };

    if (indexSet.size > 0) {
      pushUndo(undo, 'remove_tracks');
    }

    return { removedCount: indexSet.size, undo };
  }, [pushUndo]);

  // ── Multi-track selection (legacy fallback; unified path is SelectionContext) ──

  return { copiedTracks, copyTracks, addTracksToPlaylist, addTrackToPlaylist, reorderPlaylistTracks, removeTrackFromPlaylist, removeTracksFromPlaylist };
}
