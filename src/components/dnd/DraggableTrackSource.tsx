import React, { useMemo } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { Track } from '../../types';
import { useSelectionActions } from '../../context/SelectionContext';
import { createSpotifyDragGhost } from '../../utils/dragGhost';
import { cn } from '../../lib/utils';

export interface DraggableTrackSourceProps {
  track: Track | null | undefined;
  trackList?: Track[];
  index?: number;
  listId?: string;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode | ((isDragging: boolean) => React.ReactNode);
  as?: React.ElementType;
  style?: React.CSSProperties;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export function useDraggableTrack(options: {
  track: Track | null | undefined;
  trackList?: Track[];
  index?: number;
  listId?: string;
  disabled?: boolean;
}) {
  const { track, index = 0, listId = 'global', disabled = false } = options;
  // Point-in-time reads: a draggable never re-renders because the selection changed.
  const { peek } = useSelectionActions();

  const uniqueId = useMemo(
    () => (track ? `drag_${listId}_${track.id || track.t}_${index}` : 'drag_disabled'),
    [track?.id, track?.t, listId, index]
  );

  // `tracks` resolves when dnd-kit reads it (drag start/end), from the live selection.
  const data = useMemo(
    () => ({
      type: 'tracks' as const,
      get tracks(): Track[] {
        return track ? peek.tracksForDrag(track, index, listId) : [];
      },
      sourceListId: listId,
      sourceIndex: index,
    }),
    [peek, track, index, listId]
  );

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: uniqueId,
    data,
    disabled: disabled || !track,
  });

  const handleDragStart = (e: React.DragEvent) => {
    if (!track) return;
    const tracksToDrag = data.tracks;
    try {
      e.dataTransfer.setData('text/plain', JSON.stringify(tracksToDrag));
      e.dataTransfer.setData('application/json', JSON.stringify(tracksToDrag));
      const ghost = createSpotifyDragGhost(track, tracksToDrag.length);
      e.dataTransfer.setDragImage(ghost, 15, 15);
    } catch { }
  };

  return {
    setNodeRef,
    attributes,
    listeners,
    isDragging,
    handleDragStart,
  };
}

export const DraggableTrackSource: React.FC<DraggableTrackSourceProps> = ({
  track,
  trackList,
  index = 0,
  listId = 'global',
  disabled = false,
  className,
  children,
  as: Component = 'div',
  style,
  onClick,
  onDoubleClick,
  onContextMenu,
}) => {
  const { setNodeRef, attributes, listeners, isDragging, handleDragStart } = useDraggableTrack({
    track,
    trackList,
    index,
    listId,
    disabled,
  });

  if (!track || disabled) {
    return (
      <Component
        className={className}
        style={style}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      >
        {typeof children === 'function' ? children(false) : children}
      </Component>
    );
  }

  return (
    <Component
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      draggable={!disabled}
      onDragStart={handleDragStart}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={cn(className, isDragging && 'opacity-40 cursor-grabbing')}
      style={style}
    >
      {typeof children === 'function' ? children(isDragging) : children}
    </Component>
  );
};
