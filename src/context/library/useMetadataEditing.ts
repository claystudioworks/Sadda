import React, { useState, useEffect, useRef, useCallback } from 'react';

import { Track } from '../../types';

import { usePlayback } from '../PlaybackContext';
import { useQueue } from '../QueueContext';
import type { LibraryValue } from '../LibraryContext';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function useMetadataEditing({ playlists, setPlaylists, recentlyPlayed, setRecentlyPlayed, likedTracks, setLikedTracks, pushUndo, downloadedTracks, setDownloadedTracks }: { playlists: LibraryValue['playlists']; setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>>; recentlyPlayed: LibraryValue['recentlyPlayed']; setRecentlyPlayed: React.Dispatch<React.SetStateAction<LibraryValue['recentlyPlayed']>>; likedTracks: LibraryValue['likedTracks']; setLikedTracks: React.Dispatch<React.SetStateAction<LibraryValue['likedTracks']>>; pushUndo: LibraryValue['pushUndo']; downloadedTracks: LibraryValue['downloadedTracks']; setDownloadedTracks: React.Dispatch<React.SetStateAction<LibraryValue['downloadedTracks']>> }) {
  const { currentTrack, isPlaying, setCurrentTrack, syncDiscordPresence } = usePlayback();
  const { setQueue, queue } = useQueue();
  const [editMetadataModalState, setEditMetadataModalState] = useState<{ isOpen: boolean; tracks: Track[]; playlistId?: string | null }>({
    isOpen: false,
    tracks: [],
    playlistId: null,
  });

  const openEditMetadataModal = useCallback((tracks: Track[] | Track, playlistId?: string | null) => {
    const list = Array.isArray(tracks) ? tracks : [tracks];
    if (list.length > 0) {
      setEditMetadataModalState({ isOpen: true, tracks: list, playlistId: playlistId || null });
    }
  }, []);

  const closeEditMetadataModal = useCallback(() => {
    setEditMetadataModalState({ isOpen: false, tracks: [], playlistId: null });
  }, []);

  const updateTrackMetadata = useCallback((
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string },
    playlistId?: string | null
  ) => {
    const effectivePlaylistId = playlistId || editMetadataModalState.playlistId || null;
    const matchId = targetTrack.id || `${targetTrack.t}_${targetTrack.a}`;
    const isMatch = (t: Track) => {
      const currentId = t.id || `${t.t}_${t.a}`;
      return currentId === matchId || t.id === targetTrack.id || (t.t === targetTrack.t && t.a === targetTrack.a);
    };

    const updateSingle = (t: Track): Track => {
      if (!isMatch(t)) return t;
      return {
        ...t,
        t: updates.title !== undefined && updates.title.trim() !== '' ? updates.title.trim() : t.t,
        a: updates.artist !== undefined && updates.artist.trim() !== '' ? updates.artist.trim() : t.a,
        album: updates.album !== undefined ? updates.album.trim() || undefined : t.album,
        coverUrl: updates.coverUrl !== undefined ? updates.coverUrl.trim() || undefined : t.coverUrl,
        originalTitle: t.originalTitle || t.t,
        originalArtist: t.originalArtist || t.a,
        originalAlbum: t.originalAlbum || t.album,
        sourceTrackId: t.sourceTrackId || t.id,
        isUserEdited: true,
      };
    };

    const snapPlaylists = playlists.map((pl) => ({ ...pl, customTracks: pl.customTracks ? [...pl.customTracks] : undefined }));
    const snapLiked = [...likedTracks];
    const snapQueue = [...queue];
    const snapDownloaded = [...downloadedTracks];
    const snapRecent = [...recentlyPlayed];
    const snapCurrent = currentTrack ? { ...currentTrack } : null;

    if (effectivePlaylistId) {
      setPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === effectivePlaylistId
            ? { ...pl, customTracks: pl.customTracks?.map(updateSingle) || pl.customTracks }
            : pl
        )
      );
      log.info('[EditMetadata] playlist-scoped single', { playlistId: effectivePlaylistId, matchId, updates });
    } else {
      setPlaylists((prev) =>
        prev.map((pl) => ({
          ...pl,
          customTracks: pl.customTracks?.map(updateSingle),
        }))
      );
      setLikedTracks((prev) => prev.map(updateSingle));
      setDownloadedTracks((prev) => prev.map(updateSingle));
      setRecentlyPlayed((prev) => prev.map(updateSingle));
      setQueue((prev) => prev.map(updateSingle));
      log.info('[EditMetadata] global single', { matchId, updates });
    }

    if (effectivePlaylistId) {
      setLikedTracks((prev) => prev.map(updateSingle));
      setQueue((prev) => prev.map(updateSingle));
      setDownloadedTracks((prev) => prev.map(updateSingle));
    }

    if (currentTrack && isMatch(currentTrack)) {
      const updated = updateSingle(currentTrack);
      setCurrentTrack(updated);
      currentTrackRef.current = updated;
      syncDiscordPresence(updated, isPlaying);
    }

    pushUndo(() => {
      setPlaylists(snapPlaylists);
      setLikedTracks(snapLiked);
      setQueue(snapQueue);
      setDownloadedTracks(snapDownloaded);
      setRecentlyPlayed(snapRecent);
      if (snapCurrent) {
        setCurrentTrack(snapCurrent);
        currentTrackRef.current = snapCurrent;
      }
    }, 'edit_metadata');
     
  }, [currentTrack, isPlaying, playlists, likedTracks, queue, downloadedTracks, recentlyPlayed, editMetadataModalState.playlistId, pushUndo]);

  const currentTrackRef = useRef<Track | null>(null);
  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);

  const batchUpdateTracksMetadata = useCallback((
    targetTracks: Track[],
    updates: { artist?: string; album?: string },
    playlistId?: string | null
  ) => {
    const effectivePlaylistId = playlistId || editMetadataModalState.playlistId || null;
    const targetIdSet = new Set(targetTracks.map((t) => t.id || `${t.t}_${t.a}`));
    const isBatchMatch = (t: Track) => {
      const currentId = t.id || `${t.t}_${t.a}`;
      return targetIdSet.has(currentId) || targetTracks.some((tgt) => tgt.id && tgt.id === t.id) || targetTracks.some((tgt) => tgt.t === t.t && tgt.a === t.a);
    };

    const updateMatch = (t: Track): Track => {
      if (!isBatchMatch(t)) return t;
      return {
        ...t,
        a: updates.artist !== undefined && updates.artist.trim() !== '' ? updates.artist.trim() : t.a,
        album: updates.album !== undefined ? updates.album.trim() || undefined : t.album,
        originalTitle: t.originalTitle || t.t,
        originalArtist: t.originalArtist || t.a,
        originalAlbum: t.originalAlbum || t.album,
        sourceTrackId: t.sourceTrackId || t.id,
        isUserEdited: true,
      };
    };

    const snapPlaylists = playlists.map((pl) => ({ ...pl, customTracks: pl.customTracks ? [...pl.customTracks] : undefined }));
    const snapLiked = [...likedTracks];
    const snapQueue = [...queue];
    const snapDownloaded = [...downloadedTracks];
    const snapRecent = [...recentlyPlayed];
    const snapCurrent = currentTrack ? { ...currentTrack } : null;

    if (effectivePlaylistId) {
      setPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === effectivePlaylistId
            ? { ...pl, customTracks: pl.customTracks?.map(updateMatch) || pl.customTracks }
            : pl
        )
      );
      log.info('[EditMetadata] playlist-scoped batch', { playlistId: effectivePlaylistId, count: targetTracks.length, updates });
    } else {
      setPlaylists((prev) =>
        prev.map((pl) => ({
          ...pl,
          customTracks: pl.customTracks?.map(updateMatch),
        }))
      );
      setLikedTracks((prev) => prev.map(updateMatch));
      setDownloadedTracks((prev) => prev.map(updateMatch));
      setRecentlyPlayed((prev) => prev.map(updateMatch));
      setQueue((prev) => prev.map(updateMatch));
      log.info('[EditMetadata] global batch', { count: targetTracks.length, updates });
    }

    if (effectivePlaylistId) {
      setLikedTracks((prev) => prev.map(updateMatch));
      setQueue((prev) => prev.map(updateMatch));
      setDownloadedTracks((prev) => prev.map(updateMatch));
    }

    if (
      currentTrack &&
      (targetIdSet.has(currentTrack.id || `${currentTrack.t}_${currentTrack.a}`) ||
        targetTracks.some((tgt) => tgt.id && tgt.id === currentTrack.id) ||
        targetTracks.some((tgt) => tgt.t === currentTrack.t && tgt.a === currentTrack.a))
    ) {
      const updated = updateMatch(currentTrack);
      setCurrentTrack(updated);
      currentTrackRef.current = updated;
      syncDiscordPresence(updated, isPlaying);
    }

    pushUndo(() => {
      setPlaylists(snapPlaylists);
      setLikedTracks(snapLiked);
      setQueue(snapQueue);
      setDownloadedTracks(snapDownloaded);
      setRecentlyPlayed(snapRecent);
      if (snapCurrent) {
        setCurrentTrack(snapCurrent);
        currentTrackRef.current = snapCurrent;
      }
    }, 'batch_edit_metadata');
     
  }, [currentTrack, isPlaying, playlists, likedTracks, queue, downloadedTracks, recentlyPlayed, editMetadataModalState.playlistId, pushUndo]);

  const updatePlaylistTrackMetadata = useCallback((
    playlistId: string,
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string }
  ) => {
    updateTrackMetadata(targetTrack, updates, playlistId);
  }, [updateTrackMetadata]);

  // ── Sync (SoundCloud / Spotify likes) ───────────────────────────────────

  return { editMetadataModalState, openEditMetadataModal, closeEditMetadataModal, updateTrackMetadata, batchUpdateTracksMetadata, updatePlaylistTrackMetadata };
}
