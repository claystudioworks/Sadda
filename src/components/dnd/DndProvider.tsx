import React, { useState, useCallback } from 'react';
import {
  DndContext,
  DragOverlay,
  useSensor,
  useSensors,
  PointerSensor,
  KeyboardSensor,
  type DragStartEvent,
  type DragEndEvent,
  type Modifier,
  pointerWithin,
  closestCenter,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { motion, AnimatePresence } from 'framer-motion';
import { Track } from '../../types';
import { useLibrary } from '../../context/LibraryContext';
import { useQueue } from '../../context/QueueContext';
import { useUI } from '../../context/UIContext';
import { useSelectionActions } from '../../context/SelectionContext';
import { SFSymbol } from '../icons/SFSymbol';
import { createLogger } from '../../utils/logger';

const log = createLogger('DndProvider');

export interface DragTrackData {
  type: 'tracks';
  tracks: Track[];
  sourceListId?: string;
  sourceIndex?: number;
}

export interface DragReorderData {
  type: 'reorder';
  track: Track;
  playlistId: string;
  index: number;
}

export type ActiveDragPayload = DragTrackData | DragReorderData;

/**
 * Modifier that fixes the drag overlay position directly at the cursor,
 * regardless of whether the user clicked on the left, center, or right of a wide track row.
 */
const snapToCursor: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  if (!activatorEvent || !activeNodeRect) {
    return transform;
  }

  const clientX =
    'clientX' in activatorEvent
      ? (activatorEvent as MouseEvent).clientX
      : (activatorEvent as TouchEvent).touches?.[0]?.clientX;
  const clientY =
    'clientY' in activatorEvent
      ? (activatorEvent as MouseEvent).clientY
      : (activatorEvent as TouchEvent).touches?.[0]?.clientY;

  if (clientX === undefined || clientY === undefined) {
    return transform;
  }

  const clickOffsetX = clientX - activeNodeRect.left;
  const clickOffsetY = clientY - activeNodeRect.top;

  return {
    ...transform,
    x: transform.x + clickOffsetX - 16,
    y: transform.y + clickOffsetY - 16,
  };
};

export const AppDndProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { playlists, addTracksToPlaylist, reorderPlaylistTracks, openCreatePlaylistModal } = useLibrary();
  const { addToQueue, queue, reorderQueue } = useQueue();
  const { showToast, language } = useUI();

  const { clearSelection } = useSelectionActions();
  const [activePayload, setActivePayload] = useState<ActiveDragPayload | null>(null);

  // 5px pointer activation distance ensures single clicks, double clicks, and context menus are instant
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as ActiveDragPayload | undefined;
    if (data) {
      log.debug('Drag start', { type: data.type });
      setActivePayload(data);
    }
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActivePayload(null);

      if (!over) {
        log.debug('Drag ended with no drop target');
        return;
      }

      const activeData = active.data.current as ActiveDragPayload | undefined;
      const overData = over.data.current as Record<string, any> | undefined;
      const overId = String(over.id);

      if (!activeData) return;

      const isAr = language === 'ar';

      // ─── Case 1: In-Playlist Reordering ──────────────────────────────────────
      if (activeData.type === 'reorder' && (overData?.type === 'reorder' || overData?.type === 'reorder-item')) {
        const fromIndex = activeData.index;
        const toIndex = typeof overData.index === 'number' ? overData.index : undefined;
        const playlistId = activeData.playlistId;

        if (fromIndex !== undefined && toIndex !== undefined && fromIndex !== toIndex && playlistId) {
          log.info('Reorder track within playlist', { playlistId, fromIndex, toIndex });
          reorderPlaylistTracks?.(playlistId, fromIndex, toIndex);
        }
        return;
      }

      // ─── Case 2: Multi-Track / Single Track Drag to Target ────────────────────
      if (activeData.type === 'tracks') {
        const tracksToAdd = activeData.tracks;
        if (!tracksToAdd || tracksToAdd.length === 0) return;

        // Target: Existing Playlist (Sidebar item) — folders hold no tracks
        if (overId.startsWith('playlist_')) {
          const playlistId = overId.replace('playlist_', '');
          const targetPlaylist = playlists.find((p) => p.id === playlistId);
          if (targetPlaylist?.isFolder) {
            log.warn('Refused track drop onto folder', { playlistId });
            clearSelection();
            return;
          }

          log.info('Drop tracks onto playlist', { playlistId, count: tracksToAdd.length });

          addTracksToPlaylist(playlistId, tracksToAdd);
          clearSelection();
          return;
        }

        // Target: Create Playlist Drop Zone
        if (overId === 'create_playlist' || overId === 'create_playlist_zone') {
          log.info('Drop tracks onto Create Playlist', { count: tracksToAdd.length });
          openCreatePlaylistModal?.({ initialTracks: tracksToAdd });
          clearSelection();
          return;
        }

        // Target: Queue Panel Drop Zone — reordering queue rows must not duplicate them
        if (overId === 'queue_panel' || overId === 'queue_drop_zone') {
          log.info('Drop tracks onto Queue', { count: tracksToAdd.length });
          // Queue-internal move: reorder instead of re-adding (fixes duplicate-on-drop).
          if (activeData.sourceListId === 'queue_panel' && typeof activeData.sourceIndex === 'number') {
            const from = activeData.sourceIndex;
            const to = Math.max(0, queue.length - 1);
            if (tracksToAdd.length === 1 && from !== to) {
              reorderQueue(from, to);
              showToast(isAr ? 'تم نقل المقطع داخل قائمة الانتظار' : 'Moved within Queue', 'info');
            }
            clearSelection();
            return;
          }
          // External tracks: skip slots already queued (idempotent, no duplicates).
          const queuedSlots = new Set(queue.map((q) => (q as unknown as { queueSlotId?: string }).queueSlotId).filter(Boolean));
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
      }
    },
    [
      addToQueue,
      addTracksToPlaylist,
      clearSelection,
      language,
      openCreatePlaylistModal,
      playlists,
      queue,
      reorderPlaylistTracks,
      reorderQueue,
      showToast,
    ]
  );

  // Active preview data
  const firstTrack = activePayload?.type === 'tracks'
    ? activePayload.tracks[0]
    : activePayload?.type === 'reorder'
    ? activePayload.track
    : null;

  const totalCount = activePayload?.type === 'tracks' ? activePayload.tracks.length : 1;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {children}

      {/* Floating Spotify-Style Drag Pill */}
      <DragOverlay modifiers={[snapToCursor]} dropAnimation={null}>
        {activePayload && firstTrack && (
          <motion.div
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            className={`pointer-events-none select-none z-50 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control shadow-2xl border cursor-grabbing ${language === 'ar' ? 'font-text-ar' : 'font-text'}`}
            style={{
              background: '#282828',
              borderColor: 'rgba(255, 255, 255, 0.12)',
              color: '#FFFFFF',
              boxShadow: '0 10px 24px rgba(0, 0, 0, 0.7), 0 2px 6px rgba(0, 0, 0, 0.4)',
              fontSize: '0.75rem',
              fontWeight: language === 'ar' ? '700' : '600',
              letterSpacing: '-0.01em',
              whiteSpace: 'nowrap',
            }}
          >
            <span>
              {firstTrack.t} • {firstTrack.a}
            </span>

            {totalCount > 1 && (
              <span
                className="shrink-0 text-3xs font-semibold px-1.5 py-0.5 rounded-full ms-1"
                style={{
                  background: '#007AFF',
                  color: '#FFFFFF',
                }}
              >
                +{totalCount}
              </span>
            )}
          </motion.div>
        )}
      </DragOverlay>
    </DndContext>
  );
};
