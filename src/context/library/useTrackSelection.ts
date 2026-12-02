import React, { useState, useEffect, useCallback } from 'react';

import { Track } from '../../types';

import { usePlayback } from '../PlaybackContext';
import type { LibraryValue } from '../LibraryContext';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function useTrackSelection({ setPlaylists, likedTracks, toggleLike, addTrackToPlaylist }: { setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>>; likedTracks: LibraryValue['likedTracks']; toggleLike: LibraryValue['toggleLike']; addTrackToPlaylist: LibraryValue['addTrackToPlaylist'] }) {
  const { playTrack } = usePlayback();
  const [selectedTrackKeys, setSelectedTrackKeys] = useState<Set<string>>(new Set());
  const [lastSelectedKey, setLastSelectedKey] = useState<string | null>(null);

  const getTrackKey = useCallback((track: Track, index?: number): string => {
    return `${(track.a || '').trim().toLowerCase()}___${(track.t || '').trim().toLowerCase()}___${track.id || ''}___${index ?? 0}`;
  }, []);

  const clearTrackSelection = useCallback(() => {
    setSelectedTrackKeys(new Set());
    setLastSelectedKey(null);
  }, []);

  const selectAllTracks = useCallback((trackList: Track[]) => {
    const allKeys = new Set(trackList.map((t, idx) => getTrackKey(t, idx)));
    setSelectedTrackKeys(allKeys);
    if (trackList[0]) {
      setLastSelectedKey(getTrackKey(trackList[0], 0));
    }
  }, [getTrackKey]);

  const handleTrackClick = useCallback((
    e: React.MouseEvent,
    track: Track,
    trackList: Track[],
    index: number
  ) => {
    const key = getTrackKey(track, index);

    if (e.ctrlKey || e.metaKey) {
      setSelectedTrackKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
      setLastSelectedKey(key);
    } else if (e.shiftKey && lastSelectedKey) {
      const anchorIdx = trackList.findIndex((t, i) => getTrackKey(t, i) === lastSelectedKey);
      if (anchorIdx !== -1) {
        const start = Math.min(anchorIdx, index);
        const end = Math.max(anchorIdx, index);
        const newSelection = new Set(selectedTrackKeys);
        for (let i = start; i <= end; i++) {
          newSelection.add(getTrackKey(trackList[i], i));
        }
        setSelectedTrackKeys(newSelection);
      } else {
        setSelectedTrackKeys(new Set([key]));
        setLastSelectedKey(key);
      }
    } else {
      // Normal single click: Select track and play
      setSelectedTrackKeys(new Set([key]));
      setLastSelectedKey(key);
      playTrack(track, trackList, index);
    }
  }, [getTrackKey, lastSelectedKey, selectedTrackKeys, playTrack]);

  const getSelectedTracks = useCallback((trackList: Track[]): Track[] => {
    if (selectedTrackKeys.size === 0) return [];
    return trackList.filter((t, idx) => selectedTrackKeys.has(getTrackKey(t, idx)));
  }, [selectedTrackKeys, getTrackKey]);

  const addSelectedToPlaylist = useCallback((playlistId: string, trackList: Track[]) => {
    const selected = getSelectedTracks(trackList);
    if (selected.length === 0) return;
    selected.forEach((tr) => addTrackToPlaylist(playlistId, tr));
    clearTrackSelection();
  }, [getSelectedTracks, addTrackToPlaylist, clearTrackSelection]);

  const likeSelectedTracks = useCallback((trackList: Track[]) => {
    const selected = getSelectedTracks(trackList);
    if (selected.length === 0) return;
    selected.forEach((tr) => {
      const isAlreadyLiked = likedTracks.some(
        (t) => (t.t.trim().toLowerCase() === tr.t.trim().toLowerCase() && t.a.trim().toLowerCase() === tr.a.trim().toLowerCase()) ||
          (t.id && tr.id && (t.id.startsWith('yt_') || t.id.startsWith('sc_')) && t.id === tr.id)
      );
      if (!isAlreadyLiked) {
        toggleLike(tr);
      }
    });
    clearTrackSelection();
  }, [getSelectedTracks, likedTracks, toggleLike, clearTrackSelection]);

  const playSelectedTracks = useCallback((trackList: Track[]) => {
    const selected = getSelectedTracks(trackList);
    if (selected.length === 0) return;
    playTrack(selected[0], selected, 0);
  }, [getSelectedTracks, playTrack]);

  const removeSelectedFromPlaylist = useCallback((playlistId: string, trackList: Track[]) => {
    const selectedKeys = new Set(selectedTrackKeys);
    setPlaylists((prev) => prev.map(p => {
      if (p.id === playlistId && p.customTracks) {
        const updatedCustom = p.customTracks.filter((t, idx) => !selectedKeys.has(getTrackKey(t, idx)));
        return { ...p, customTracks: updatedCustom };
      }
      return p;
    }));
    clearTrackSelection();
  }, [selectedTrackKeys, getTrackKey, clearTrackSelection]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (e.key === 'Escape') {
        clearTrackSelection();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [clearTrackSelection]);

  return { selectedTrackKeys, getTrackKey, clearTrackSelection, selectAllTracks, handleTrackClick, getSelectedTracks, addSelectedToPlaylist, likeSelectedTracks, playSelectedTracks, removeSelectedFromPlaylist };
}
