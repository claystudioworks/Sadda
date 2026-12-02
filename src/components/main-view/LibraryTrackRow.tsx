import React from 'react';
import type { Track } from '../../types';
import { SFSymbol } from '../icons/SFSymbol';
import { Art } from '../common/Art';
import { useIsTrackSelected } from '../../context/SelectionContext';

/**
 * Self-contained row for the Library's downloaded/local track lists.
 * Lives in its own module so it can be unit-tested without pulling the
 * whole LibraryView (and its darwin-ui barrel) into the jsdom pool.
 */

interface LibraryTrackRowProps {
  track: Track;
  index: number;
  list: Track[];
  listId: string;
  variant: 'downloaded' | 'local';
  isCurrent: boolean;
  onSelect: (e: React.MouseEvent, tr: Track, list: Track[], index: number, listId: string) => void;
  onDragStart?: (e: React.DragEvent, tr: Track, list: Track[], index: number, listId: string) => void;
  onContextMenu: (e: React.MouseEvent, tr: Track) => void;
  onRemove?: (tr: Track) => void;
}

/** Library list row. Memoized and subscribed only to its own selected bit. */
export const LibraryTrackRow = React.memo(function LibraryTrackRow({
  track: tr,
  index: idx,
  list,
  listId,
  variant,
  isCurrent,
  onSelect,
  onDragStart,
  onContextMenu,
  onRemove,
}: LibraryTrackRowProps) {
  const isSelected = useIsTrackSelected(tr, idx, listId);
  const isDownloaded = variant === 'downloaded';
  return (
    <div
      draggable={isDownloaded || undefined}
      onDragStart={onDragStart ? (e) => onDragStart(e, tr, list, idx, listId) : undefined}
      onClick={(e) => onSelect(e, tr, list, idx, listId)}
      onContextMenu={(e) => onContextMenu(e, tr)}
      className={
        isDownloaded
          ? `flex items-center gap-4 py-2.5 px-3 rounded-control cursor-pointer transition-colors ${isSelected ? 'bg-black/[0.08] dark:bg-white/[0.12] ring-1 ring-black/10 dark:ring-white/20 shadow-xs' : isCurrent ? 'bg-surface-active' : 'hover:bg-surface-hover'}`
          : `flex items-center gap-4 py-2.5 px-3 rounded-control cursor-pointer hover:bg-surface-hover ${isCurrent ? 'bg-surface-active' : ''}`
      }
    >
      <span className="w-5 text-sm font-numeral shrink-0 text-ink-faint">
        {idx + 1}
      </span>
      {isDownloaded && tr.coverUrl ? (
        <Art src={tr.coverUrl} alt={tr.t} className="w-9 h-9 rounded-control object-cover shrink-0" />
      ) : (
        <div className="w-9 h-9 rounded-control flex items-center justify-center text-xs shrink-0 bg-surface-hover text-ink-faint">
          <SFSymbol name={isDownloaded ? 'music.note' : 'folder'} className="w-4 h-4" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <p className={`text-sm truncate font-medium ${isCurrent ? 'text-primary' : 'text-ink'}`}>
          {tr.t}
        </p>
        <p className="text-xs truncate text-ink-muted">
          {isDownloaded ? `${tr.a} ${tr.album ? `· ${tr.album}` : ''}` : tr.a}
        </p>
      </div>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${tr.t}`}
          title={`Remove ${tr.t}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(tr);
          }}
          className="h-6 w-6 rounded-full text-xs text-red-400 hover:text-red-500 opacity-60 hover:opacity-100 p-1 flex items-center justify-center cursor-pointer"
        >
          <SFSymbol name="xmark" className="w-3.5 h-3.5" />
        </button>
      )}
      <span className="text-xs font-numeral shrink-0 text-ink-faint">
        {tr.d || '--:--'}
      </span>
    </div>
  );
});
