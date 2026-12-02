import React from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';

import { Track, Playlist, ArtistTarget, AlbumTarget } from '../../types';

import type { SharedPlaylistResult } from '../../services/saddaCloud';

import { createLogger } from '../../utils/logger';

import { createSpotifyDragGhost } from '../../utils/dragGhost';

import { useSelectionActions } from '../../context/SelectionContext';

import { USE_UNIFIED_SELECTION } from '../../context/selectionConfig';


const log = createLogger('MainViewActions');

export const formatArtistListeners = (listeners?: string | number) => {
    if (!listeners) return '';
    const str = String(listeners).replace(/followers/i, '').replace(/monthly listeners/i, '').replace(/listeners/i, '').trim();
    const num = Number(str.replace(/,/g, ''));
    return isNaN(num) ? str : num.toLocaleString();
  };

export const renderHighlighted = (text: string, query: string) => {
    if (!query || !query.trim()) return text;
    const q = query.trim().toLowerCase();
    const idx = text.toLowerCase().indexOf(q);
    if (idx === -1) return text;
    const before = text.slice(0, idx);
    const match = text.slice(idx, idx + q.length);
    const after = text.slice(idx + q.length);
    return (
      <>
        {before}
        <mark className="bg-surface-prompt text-primary rounded-[3px] px-px py-0">
          {match}
        </mark>
        {after}
      </>
    );
  };

export { getTrackAlbum } from './trackAlbum';

/** Shared MainView actions used by shell + all extracted views. */
export function useMainViewActions() {
  const { handleTrackClick: legacyHandleTrackClick, openPlaylist, playTrack, currentTrack, queueIndex, inspectArtist, inspectAlbum, t } = usePlayerStatic();
  // Stable actions + point-in-time reads: views using these helpers must not
  // re-render on every selection change.
  const { handleTrackSelect, peek } = useSelectionActions();
  const isPlayingTrack = (tr: Track, idx?: number) => {
    if (!currentTrack) return false;
    const sameTitle = (currentTrack.t || '').trim().toLowerCase() === (tr.t || '').trim().toLowerCase();
    const sameArtist = (currentTrack.a || '').trim().toLowerCase() === (tr.a || '').trim().toLowerCase();
    if (!sameTitle || !sameArtist) return false;
    if (currentTrack.id && tr.id && (tr.id.startsWith('yt_') || tr.id.startsWith('sc_'))) {
      return currentTrack.id === tr.id;
    }
    if (currentTrack.audioUrl && tr.audioUrl) {
      return currentTrack.audioUrl === tr.audioUrl;
    }
    return idx === undefined || queueIndex === idx;
  };
  const logTrackRowClick = (e: React.MouseEvent, tr: Track, list: Track[], index: number, listId: string = 'main_view') => {
    log.debug('Track row click', { track: tr.t, artist: tr.a, index, listId, unified: USE_UNIFIED_SELECTION });
    if (USE_UNIFIED_SELECTION) {
      // Unified path: SelectionContext.rangeSelect-backed, virtualization-safe (computes from listData slice)
      handleTrackSelect(e, tr, index, listId, list, () => {
        playTrack(tr, list, index);
      });
    } else {
      // Legacy revert path — PlayerContext.handleTrackClick (unscoped, index-coupled) — kept for flag revert.
      legacyHandleTrackClick?.(e, tr, list, index);
    }
  };
  const logInspectArtist = (target: string | Track | ArtistTarget, fallbackTrack?: Track) => {
    const artistName = typeof target === 'string' ? target : ('name' in target ? target.name : target.a);
    log.debug('Inspect artist', { artist: artistName });
    inspectArtist(target, fallbackTrack);
  };
  const logInspectAlbum = (
    artistOrTarget: string | AlbumTarget,
    album?: string,
    releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation'
  ) => {
    log.debug('Inspect album', { target: artistOrTarget, album });
    inspectAlbum(artistOrTarget, album, releaseType);
  };
  const logOpenPlaylist = (p: { id: string }) => {
    log.debug('Open playlist', { playlistId: p.id });
    openPlaylist(p.id);
  };
  const handleTrackDragStart = (e: React.DragEvent, track: Track, trackList?: Track[], index: number = 0, listId: string = 'main_view') => {
    const isSelected = peek.isSelected(track, index, listId);
    const selectedTracks = Array.from(peek.getState().tracks.values());
    const selectedCount = selectedTracks.length;
    const count = isSelected && selectedCount > 1 ? selectedCount : 1;
    log.debug('Track drag start', {
      track: track.t,
      count,
    });
    if (isSelected && selectedCount > 1) {
      const payload = JSON.stringify({ type: 'multi-track', tracks: selectedTracks });
      e.dataTransfer.setData('application/json', payload);
      e.dataTransfer.setData('text/plain', payload);
    } else {
      const payload = JSON.stringify({ type: 'track', track });
      e.dataTransfer.setData('application/json', payload);
      e.dataTransfer.setData('text/plain', payload);
    }
    e.dataTransfer.effectAllowed = 'copy';
    try {
      const ghost = createSpotifyDragGhost(track, count);
      e.dataTransfer.setDragImage(ghost, 15, 15);
    } catch {
      // Fallback
    }
  };
  const handleAlbumDragStart = (e: React.DragEvent, album: { artist: string; name: string; coverUrl?: string }) => {
    const payload = JSON.stringify({ type: 'album', album });
    e.dataTransfer.setData('application/json', payload);
    e.dataTransfer.setData('text/plain', payload);
    e.dataTransfer.effectAllowed = 'copy';
    try {
      const ghost = createSpotifyDragGhost({ id: 'alb', t: album.name, a: album.artist, d: '--:--' }, 1);
      e.dataTransfer.setDragImage(ghost, 15, 15);
    } catch {
      // Fallback
    }
  };
  return { logTrackRowClick, logInspectArtist, logInspectAlbum, logOpenPlaylist, handleTrackDragStart, handleAlbumDragStart, isPlayingTrack };
}
