import React, { useCallback, useMemo } from 'react';
import { useDraggable, type DraggableAttributes, type DraggableSyntheticListeners } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Language, Track } from '../types';
import { useIsTrackSelected, useSelectionActions } from '../context/SelectionContext';
import { shouldPlayTrackOnClick } from '../context/selection/trackClick';
import { showToast } from '../context/library/toast';
import { SFSymbol } from './icons/SFSymbol';
import { cn } from '../lib/utils';
import { createSpotifyDragGhost } from '../utils/dragGhost';
import { Art } from './common/Art';
import { splitArtistNames } from '../utils/artistFilter';
import { formatLastPlayed } from '../hooks/useTrackListeningStats';

/** Row height in px (h-14). Virtualized lists use it as their size estimate. */
export const TRACK_ROW_HEIGHT = 56;

export interface TrackRowProps {
  track: Track;
  index: number;
  listId: string;
  trackList: Track[];
  isPlaying?: boolean;
  isCurrentTrack?: boolean;
  isLiked?: boolean;
  isSortable?: boolean;
  playlistId?: string;
  showCover?: boolean;
  showArtist?: boolean;
  showAlbum?: boolean;
  showDuration?: boolean;
  showTrackNumber?: boolean;
  compact?: boolean;
  /** Sonora-style per-song listening info (Songs listing). */
  showListens?: boolean;
  onInspectContributor?: (contributor: NonNullable<Track['addedBy']>) => void;
  playCount?: number;
  lastPlayedMs?: number | null;
  /** Locale for the listens column (rows read no app context, so it is passed in). */
  language?: Language;
  onQuickAdd?: (track: Track) => void;
  onPlay?: (track: Track, index: number) => void;
  onToggleLike?: (track: Track) => void;
  onInspectArtist?: (artist: string | Track, fallbackTrack?: Track) => void;
  /** `albumId` is the platform album id when the track links one (opens by id, not name). */
  onInspectAlbum?: (artist: string, album: string, albumId?: string) => void;
  onContextMenu?: (e: React.MouseEvent, track: Track, index: number) => void;
  className?: string;
}

interface DndBinding {
  setNodeRef: (node: HTMLElement | null) => void;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  style?: React.CSSProperties;
  isDragging: boolean;
  sortableDragging: boolean;
  sortableOver: boolean;
}

/** Sortable id shared by TrackRow and the SortableContext `items` that contains it. */
export function trackSortableId(scopeId: string, track: Track, index: number): string {
  return `sortable_${scopeId}_${track.id || `${track.t}_${track.a}`}_${index}`;
}

/**
 * Drag payload whose `tracks` resolve from the selection store when dnd-kit
 * reads them (drag start/end), so rows never subscribe to the full selection
 * just to know what a drag would carry.
 */
function useTracksDragData(track: Track, index: number, listId: string) {
  const { peek } = useSelectionActions();
  return useMemo(
    () => ({
      type: 'tracks' as const,
      get tracks() {
        return peek.tracksForDrag(track, index, listId);
      },
      sourceListId: listId,
      sourceIndex: index,
    }),
    [peek, track, index, listId]
  );
}

const DraggableTrackRow: React.FC<TrackRowProps> = (props) => {
  const { track, index, listId } = props;
  const data = useTracksDragData(track, index, listId);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `track_${listId}_${track.id || ''}_${index}`,
    data,
  });
  return (
    <TrackRowBody
      {...props}
      dnd={{ setNodeRef, attributes, listeners, isDragging, sortableDragging: false, sortableOver: false }}
    />
  );
};

/** In-playlist reordering. Mounted only for sortable lists, so plain lists pay for one dnd hook, not two. */
const SortableTrackRow: React.FC<TrackRowProps> = (props) => {
  const { track, index, listId, playlistId } = props;
  const sortable = useSortable({
    id: trackSortableId(playlistId || listId, track, index),
    data: {
      type: 'reorder',
      track,
      playlistId: playlistId || '',
      index,
    },
  });
  return (
    <TrackRowBody
      {...props}
      dnd={{
        setNodeRef: sortable.setNodeRef,
        attributes: sortable.attributes,
        listeners: sortable.listeners,
        style: {
          transform: CSS.Translate.toString(sortable.transform),
          transition: sortable.transition,
          zIndex: sortable.isDragging ? 50 : undefined,
          opacity: sortable.isDragging ? 0.4 : undefined,
        },
        isDragging: false,
        sortableDragging: sortable.isDragging,
        sortableOver: sortable.isOver,
      }}
    />
  );
};

const EXPLICIT_RE = /\b(explicit|\[e\]|\(e\))\b/i;
const EXPLICIT_BRACKET_RE = /\[Explicit\]/i;
const EXPLICIT_STRIP_RE = /\s*(\[explicit\]|\(explicit\)|\b\[e\]\b|\b\(e\)\b)/gi;

const TrackRowBody: React.FC<TrackRowProps & { dnd: DndBinding }> = ({
  track,
  index,
  listId,
  trackList,
  // `isPlaying` stays in the props contract (callers pass it).
  isCurrentTrack = false,
  isLiked = false,
  isSortable = false,
  showCover = true,
  showArtist = true,
  showAlbum = true,
  showDuration = true,
  showTrackNumber = true,
  showListens = false,
  onInspectContributor,
  playCount,
  lastPlayedMs,
  language = 'en',
  onPlay,
  onToggleLike,
  onInspectArtist,
  onInspectAlbum,
  onContextMenu,
  className,
  dnd,
}) => {
  const { handleTrackSelect, setSelectedTracksDirectly, peek } = useSelectionActions();
  const isSelected = useIsTrackSelected(track, index, listId);

  // A plain click selects and plays; modifier clicks keep multi-selection behavior.
  const handleClick = (e: React.MouseEvent) => {
    handleTrackSelect(e, track, index, listId, trackList,
      shouldPlayTrackOnClick(e.detail) ? () => onPlay?.(track, index) : undefined);
  };

  // Native drag (e.g. dragging the cover image): select the row and set the ghost.
  const handleNativeDragStart = useCallback(
    (e: React.DragEvent) => {
      if (!peek.isSelected(track, index, listId)) {
        setSelectedTracksDirectly([track], listId);
      }
      try {
        const ghost = createSpotifyDragGhost(track, peek.tracksForDrag(track, index, listId).length);
        e.dataTransfer.setDragImage(ghost, 15, 15);
      } catch {
        // Ignore
      }
    },
    [peek, track, index, listId, setSelectedTracksDirectly]
  );

  // Multi-artist extraction
  const artistList = useMemo(() => {
    if (track.artists && track.artists.length > 0) {
      return track.artists;
    }
    if (track.a) {
      return splitArtistNames(track.a);
    }
    return [];
  }, [track.artists, track.a]);

  const isExplicit = useMemo(
    () => Boolean(track.explicit || EXPLICIT_RE.test(track.t) || EXPLICIT_BRACKET_RE.test(track.t)),
    [track.explicit, track.t]
  );

  const cleanTitle = useMemo(() => track.t.replace(EXPLICIT_STRIP_RE, '').trim(), [track.t]);

  return (
    <div
      ref={dnd.setNodeRef}
      style={dnd.style}
      {...dnd.attributes}
      {...dnd.listeners}
      onDragStart={handleNativeDragStart}
      onClick={handleClick}
      onContextMenu={(e) => onContextMenu?.(e, track, index)}
      className={cn(
        'group relative flex items-center px-3 h-14 rounded-control select-none transition-colors duration-150 cursor-pointer text-sm [content-visibility:auto] [contain-intrinsic-size:auto_3.5rem]',
        isSelected
          ? 'bg-black/[0.08] dark:bg-white/[0.12] ring-1 ring-black/10 dark:ring-white/15 shadow-2xs'
          : isCurrentTrack
            ? 'bg-black/[0.04] dark:bg-white/[0.05]'
            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]',
        dnd.isDragging && 'opacity-40 scale-[0.99]',
        dnd.sortableDragging && 'ring-2 ring-link bg-link/15 dark:bg-link/20 shadow-lg',
        dnd.sortableOver && isSortable && 'border-t-2 border-link shadow-[0_-2px_8px_rgba(0,122,255,0.4)]',
        className
      )}
    >
      {/* 1. Song Column: Artwork/Index + Title + Explicit Badge (fills ~40% width) */}
      <div className="flex items-center gap-3 min-w-0 flex-[2_2_0%] pe-4">
        {/* Cover Artwork or Index Number */}
        {showCover ? (
          <div className="relative w-10 h-10 rounded overflow-hidden bg-surface-hover shrink-0 shadow-sm group/artwork transition-colors duration-300">
            <Art
              src={track.coverUrl}
              artist={track.a}
              title={track.t}
              album={track.album}
              alt=""
              className="w-full h-full object-cover"
            />
            {onPlay && (
              <button
                type="button"
                aria-label={`Play ${track.t} by ${track.a}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onPlay(track, index);
                }}
                className="absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 group-hover/artwork:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
              >
                <SFSymbol name="play.fill" className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : showTrackNumber ? (
          <div className="shrink-0 flex items-center justify-start min-w-[20px]">
            {isCurrentTrack ? (
              <span className="text-primary flex items-center justify-start min-w-[20px]">
                <SFSymbol name="play.fill" className="w-3.5 h-3.5" />
              </span>
            ) : (
              <>
                <span className="track-number group-hover:hidden">{index + 1}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPlay?.(track, index);
                  }}
                  className="hidden group-hover:flex items-center justify-start min-w-[20px] text-ink hover:text-primary transition-colors cursor-pointer"
                  title="Play track"
                  aria-label={`Play ${track.t} by ${track.a}`}
                >
                  <SFSymbol name="play.fill" className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        ) : null}

        {/* Title & Explicit Badge */}
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <p
            className={cn(
              'track-title truncate leading-snug',
              isCurrentTrack && 'text-primary dark:text-[#FA2D48]'
            )}
          >
            {cleanTitle}
          </p>
          {isExplicit && (
            <span
              className="shrink-0 text-2xs font-semibold px-1 py-0.5 rounded-control bg-neutral-700/80 text-neutral-300 uppercase leading-none"
              title="Explicit"
            >
              E
            </span>
          )}
        </div>
      </div>

      {/* 2. Artist Column: Clean Text Column (fills ~25% width) */}
      {showArtist && (
        <div className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden sm:block">
          <div className="truncate text-xs text-ink-muted">
            {artistList.length <= 1 ? (
              <span
                onClick={(e) => {
                  if (onInspectArtist) {
                    e.stopPropagation();
                    onInspectArtist(track.a, track);
                  }
                }}
                className="truncate hover:underline hover:text-ink transition-colors cursor-pointer inline-block"
              >
                {track.a || '—'}
              </span>
            ) : (
              <span className="truncate">
                {artistList.map((art, idx) => (
                  <React.Fragment key={idx}>
                    <span
                      onClick={(e) => {
                        if (onInspectArtist) {
                          e.stopPropagation();
                          onInspectArtist(art, track);
                        }
                      }}
                      className="hover:underline hover:text-ink transition-colors cursor-pointer"
                    >
                      {art}
                    </span>
                    {idx < artistList.length - 1 && (
                      <span className="text-ink-faint">, </span>
                    )}
                  </React.Fragment>
                ))}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 3. Album Column: Clean Text Column (fills ~25% width) */}
      {showAlbum && (
        <div className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden md:block">
          <span
            onClick={(e) => {
              if (onInspectAlbum && track.album) {
                e.stopPropagation();
                onInspectAlbum(track.a, track.album, track.albumId);
              }
            }}
            className="truncate text-xs font-display-medium text-ink-muted hover:underline hover:text-ink transition-colors cursor-pointer block"
          >
            {track.album || '—'}
          </span>
        </div>
      )}

      {onInspectContributor && (
        <div className="w-20 sm:w-28 md:w-36 shrink-0 pe-3 min-w-0">
          {track.addedBy && (
            <button
              type="button"
              title={track.addedBy.name}
              className="flex max-w-full items-center gap-1.5 text-start text-xs text-ink-muted hover:text-link hover:underline"
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (track.addedBy) onInspectContributor(track.addedBy);
              }}
            >
              {track.addedBy.avatarUrl && (
                <Art src={track.addedBy.avatarUrl} alt="" className="size-5 rounded-full object-cover shrink-0" />
              )}
              <span className="truncate">{track.addedBy.name}</span>
            </button>
          )}
        </div>
      )}

      {/* 4. Listened Column (Sonora-style): plays + last-played, Songs listing only */}
      {showListens && (
        <div className="w-24 shrink-0 pe-4 hidden lg:block text-end">
          <div
            className="text-xs font-numeral tabular-nums truncate text-ink-muted"
            title={
              playCount && playCount > 0 && lastPlayedMs
                ? new Date(lastPlayedMs).toLocaleString(
                    language === 'ar' ? 'ar-EG' : 'en-US',
                    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                  )
                : undefined
            }
          >
            {playCount && playCount > 0 ? playCount.toLocaleString('en-US') : '—'}
          </div>
          <div
            className="text-3xs tabular-nums truncate text-ink-faint"
          >
            {playCount && playCount > 0
              ? formatLastPlayed(lastPlayedMs, language === 'ar' ? 'ar' : 'en')
              : language === 'ar'
                ? 'لم تُستمع بعد'
                : 'Unplayed'}
          </div>
        </div>
      )}

      {/* 5. Time & Menu Column: Right-aligned Duration + Actions (fills ~10-15% width) */}
      <div className="w-28 shrink-0 flex items-center justify-end gap-1.5 text-end pe-1">
        {/* Favorite star — always visible when liked, reveal on hover otherwise */}
        {onToggleLike && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleLike(track);
              try {
                showToast(
                  isLiked ? `Removed "${track.t}" from Liked` : `Saved "${track.t}" to Liked Songs`,
                  isLiked ? 'info' : 'success'
                );
              } catch { /* toast is best-effort */ }
            }}
            className={cn(
              'hit-expand ak-frame ak-frame-control/1 transition cursor-pointer',
              isLiked
                ? 'opacity-100 text-primary'
                : 'opacity-0 group-hover:opacity-100 text-ink-muted hover:text-primary'
            )}
            title={isLiked ? 'Remove from Liked' : 'Save to Liked Songs'}
            aria-label={isLiked ? `Remove ${track.t} from Liked` : `Save ${track.t} to Liked Songs`}
            aria-pressed={isLiked}
          >
            <SFSymbol name="liked-songs-star" className="w-3.5 h-3.5" />
          </button>
        )}

        {showDuration && (
          <span className="text-xs font-mono text-ink-muted tabular-nums">
            {track.d || '--:--'}
          </span>
        )}

        {onContextMenu && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu(e, track, index);
            }}
            className="opacity-0 group-hover:opacity-100 text-ink-muted hover:text-ink transition-opacity ak-frame ak-frame-control/1 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            title="More options"
            aria-label={`More options for ${track.t}`}
          >
            <SFSymbol name="ellipsis" className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};

const TrackRowInner: React.FC<TrackRowProps> = (props) =>
  props.isSortable ? <SortableTrackRow {...props} /> : <DraggableTrackRow {...props} />;

/**
 * Rows re-render only when their own data or callbacks change. Selection is
 * subscribed per row (useIsTrackSelected) and rows read no app-wide context,
 * so toasts, menus and playback changes elsewhere never touch them. Parents
 * should pass stable callbacks (see useTrackListHandlers).
 */
function trackRowEqual(prev: TrackRowProps, next: TrackRowProps): boolean {
  return (
    prev.track === next.track &&
    prev.index === next.index &&
    prev.listId === next.listId &&
    prev.trackList === next.trackList &&
    prev.isPlaying === next.isPlaying &&
    prev.isCurrentTrack === next.isCurrentTrack &&
    prev.isLiked === next.isLiked &&
    prev.isSortable === next.isSortable &&
    prev.playlistId === next.playlistId &&
    prev.showCover === next.showCover &&
    prev.showArtist === next.showArtist &&
    prev.showAlbum === next.showAlbum &&
    prev.showDuration === next.showDuration &&
    prev.showTrackNumber === next.showTrackNumber &&
    prev.compact === next.compact &&
    prev.showListens === next.showListens &&
    prev.onInspectContributor === next.onInspectContributor &&
    prev.playCount === next.playCount &&
    prev.lastPlayedMs === next.lastPlayedMs &&
    prev.language === next.language &&
    prev.className === next.className &&
    prev.onQuickAdd === next.onQuickAdd &&
    prev.onPlay === next.onPlay &&
    prev.onToggleLike === next.onToggleLike &&
    prev.onInspectArtist === next.onInspectArtist &&
    prev.onInspectAlbum === next.onInspectAlbum &&
    prev.onContextMenu === next.onContextMenu
  );
}

export const TrackRow: React.FC<TrackRowProps> = React.memo(TrackRowInner, trackRowEqual);
