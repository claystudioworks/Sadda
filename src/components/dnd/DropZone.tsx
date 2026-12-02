import React, { useState, useCallback } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { motion } from 'framer-motion';
import { cn } from '../../lib/utils';
import { Track } from '../../types';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useSelectionActions } from '../../context/SelectionContext';
import { createLogger } from '../../utils/logger';

const log = createLogger('DropZone');

export interface DropZoneProps {
  id: string;
  data?: Record<string, any>;
  disabled?: boolean;
  children: React.ReactNode | ((isOver: boolean) => React.ReactNode);
  className?: string;
  activeClassName?: string;
  glassHover?: boolean;
  onDropTracks?: (tracks: Track[]) => void;
}

export function extractTracksFromDragEvent(e: React.DragEvent): Track[] {
  try {
    const raw = e.dataTransfer.getData('application/json') || e.dataTransfer.getData('text/plain');
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (data.type === 'tracks' && Array.isArray(data.tracks)) {
      return data.tracks;
    }
    if (data.type === 'multi-track' && Array.isArray(data.tracks)) {
      return data.tracks;
    }
    if (data.type === 'track' && data.track) {
      return [data.track];
    }
    if (data.type === 'album' && data.album) {
      return [
        {
          id: `alb_${Date.now()}`,
          t: data.album.name,
          a: data.album.artist,
          d: '--:--',
          coverUrl: data.album.coverUrl,
          album: data.album.name,
        },
      ];
    }
    if (Array.isArray(data)) return data;
    if (data.t && data.a) return [data];
  } catch (err) {
    log.warn('Failed to parse drag payload', err);
  }
  return [];
}

export const DropZone: React.FC<DropZoneProps> = ({
  id,
  data,
  disabled = false,
  children,
  className,
  activeClassName,
  glassHover = true,
  onDropTracks,
}) => {
  const { isOver: dndIsOver, setNodeRef } = useDroppable({
    id,
    data,
    disabled,
  });

  const [html5IsOver, setHtml5IsOver] = useState(false);
  const dragCounterRef = React.useRef(0);
  const isOver = dndIsOver || html5IsOver;

  const {
    playlists,
    addTracksToPlaylist,
    bulkAddLikedTracks,
    toggleLike,
    addToQueue,
    queue,
    showToast,
    openCreatePlaylistModal,
    language,
  } = usePlayerStatic();

  const { clearSelection } = useSelectionActions();
  const isAr = language === 'ar';

  const handleDragEnter = useCallback(
    (e: React.DragEvent) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current += 1;
      if (dragCounterRef.current === 1) {
        setHtml5IsOver(true);
      }
    },
    [disabled]
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      if (!html5IsOver) {
        setHtml5IsOver(true);
      }
    },
    [disabled, html5IsOver]
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setHtml5IsOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setHtml5IsOver(false);

      const tracksToAdd = extractTracksFromDragEvent(e);
      if (!tracksToAdd || tracksToAdd.length === 0) return;

      if (onDropTracks) {
        onDropTracks(tracksToAdd);
        clearSelection();
        return;
      }

      // Handle playlist target — folders hold no audible tracks
      if (id.startsWith('playlist_')) {
        const playlistId = id.replace('playlist_', '');

        const folderTarget = playlists.find((p) => p.id === playlistId);
        if (folderTarget?.isFolder) {
          log.warn('Refused track drop onto folder', { playlistId });
          clearSelection();
          return;
        }

        if (playlistId === 'liked_songs') {
          log.info('Drop tracks onto Liked Songs', { count: tracksToAdd.length });
          if (bulkAddLikedTracks) {
            bulkAddLikedTracks(tracksToAdd);
          } else {
            tracksToAdd.forEach((tr) => toggleLike(tr));
          }
          clearSelection();
          return;
        }

        log.info('Drop tracks onto playlist', { playlistId, count: tracksToAdd.length });
        addTracksToPlaylist(playlistId, tracksToAdd);
        clearSelection();
        return;
      }

      // Target: Create Playlist
      if (id === 'create_playlist' || id === 'create_playlist_zone') {
        log.info('Drop tracks onto Create Playlist', { count: tracksToAdd.length });
        openCreatePlaylistModal?.({ initialTracks: tracksToAdd });
        clearSelection();
        return;
      }

      // Target: Queue Panel — skip slots already queued (no duplicates)
      if (id === 'queue_panel' || id === 'queue_drop_zone') {
        log.info('Drop tracks onto Queue', { count: tracksToAdd.length });
        const queuedSlots = new Set((queue || []).map((q) => (q as unknown as { queueSlotId?: string }).queueSlotId).filter(Boolean));
        const fresh = tracksToAdd.filter((tr) => {
          const slot = (tr as unknown as { queueSlotId?: string }).queueSlotId;
          return !slot || !queuedSlots.has(slot);
        });
        fresh.forEach((tr) => addToQueue?.(tr));
        clearSelection();
        if (fresh.length === 0) return;
        const message = isAr
          ? `تمت إضافة ${fresh.length} مقطع إلى قائمة الانتظار`
          : `Added ${fresh.length} track${fresh.length > 1 ? 's' : ''} to Queue`;
        showToast(message, { duration: 3000 });
        return;
      }
    },
    [
      addTracksToPlaylist,
      addToQueue,
      bulkAddLikedTracks,
      clearSelection,
      disabled,
      id,
      isAr,
      onDropTracks,
      openCreatePlaylistModal,
      playlists,
      queue,
      showToast,
      toggleLike,
    ]
  );

  return (
    <div
      ref={setNodeRef}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn('relative', className, isOver && activeClassName)}
    >
      {typeof children === 'function' ? children(isOver) : children}
    </div>
  );
};
