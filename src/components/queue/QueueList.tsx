/**
 * QueueList — the "Up Next" rows of the queue panel.
 *
 * Split out of QueuePanel because that panel subscribes to the playback
 * clock (for lyrics) and re-renders on every tick; with the rows inline, a
 * 5k-track queue reconciled 5k draggable rows per tick while music played.
 * Here the list is memoized (clock ticks never reach it) and virtualized
 * against the panel's own scroller.
 */
import React from 'react';
import type { Language, Track } from '../../types';
import { Art } from '../common/Art';
import { VirtualList } from '../common/VirtualList';
import { DraggableTrackSource } from '../dnd/DraggableTrackSource';
import { SFSymbol } from '../icons/SFSymbol';

/** h-[71px] rows separated by space-y-1 (4px). */
const QUEUE_ROW_HEIGHT = 71;
const QUEUE_ROW_GAP = 4;

export interface QueueListHandlers {
  onPlay: (track: Track, index: number) => void;
  onContextMenu: (e: React.MouseEvent, track: Track, index: number) => void;
}

interface QueueListProps extends QueueListHandlers {
  queue: Track[];
  queueIndex: number;
  language: Language;
  scrollRef: React.RefObject<HTMLElement | null>;
}

export const QueueList = React.memo(function QueueList({ queue, queueIndex, language, scrollRef, ...handlers }: QueueListProps) {
  return (
    <VirtualList
      items={queue}
      rowHeight={QUEUE_ROW_HEIGHT}
      gap={QUEUE_ROW_GAP}
      scrollRef={scrollRef}
      getKey={(tr, i) => tr.queueSlotId || `idx_${i}`}
      renderItem={(tr, i) => (
        <QueueRow
          track={tr}
          index={i}
          queue={queue}
          isCurrent={i === queueIndex}
          isUserQueued={i > queueIndex && !!tr.queuedByUser}
          language={language}
          {...handlers}
        />
      )}
    />
  );
});

interface QueueRowProps extends QueueListHandlers {
  track: Track;
  index: number;
  queue: Track[];
  isCurrent: boolean;
  /** Upcoming track added via Add to queue / Play next (Spotify "Next in queue"). */
  isUserQueued: boolean;
  language: Language;
}

const QueueRow = React.memo(function QueueRow({
  track: tr,
  index: i,
  queue,
  isCurrent,
  isUserQueued,
  language,
  onPlay,
  onContextMenu,
}: QueueRowProps) {
  return (
    <DraggableTrackSource
      track={tr}
      trackList={queue}
      index={i}
      listId="queue_panel"
      onClick={() => onPlay(tr, i)}
      onContextMenu={(e) => onContextMenu(e, tr, i)}
      className={`group/qrow flex items-center gap-3 px-3 h-[71px] rounded-control cursor-pointer text-sm transition-colors hover:bg-base-200 ${
        isCurrent ? 'bg-base-300 font-semibold text-primary' : 'text-ink-muted'
      }`}
    >
      <div className="w-14 h-14 rounded-control overflow-hidden shrink-0 relative bg-surface">
        <Art
          src={tr.coverUrl}
          alt={tr.t}
          title={tr.t}
          artist={tr.a}
          album={tr.album}
          fallbackLetter={tr.t.slice(0, 1).toUpperCase()}
          className="w-full h-full object-cover"
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-ink">
          {tr.t}
        </p>
        <p className="truncate text-xs text-ink-faint">
          {isUserQueued && (
            <span className="me-1.5 rounded px-1 py-px text-2xs font-semibold text-primary bg-primary/10 align-middle">
              {language === 'ar' ? 'في قائمة الانتظار' : 'In queue'}
            </span>
          )}
          {tr.a}
        </p>
      </div>
      <span className="text-xs font-numeral shrink-0 text-ink-faint">
        {tr.d || '--:--'}
      </span>
    </DraggableTrackSource>
  );
});

/** Jam "Shared Queue" rows use a fixed height for virtualization. */
const JAM_ROW_HEIGHT = 44;

interface JamQueueListProps {
  queue: Track[];
  queueIndex: number;
  scrollRef: React.RefObject<HTMLElement | null>;
  onPlay: (track: Track, index: number) => void;
}

/** Same isolation as QueueList: memoized and virtualized, so clock ticks in the panel skip it. */
export const JamQueueList = React.memo(function JamQueueList({ queue, queueIndex, scrollRef, onPlay }: JamQueueListProps) {
  return (
    <VirtualList
      items={queue}
      rowHeight={JAM_ROW_HEIGHT}
      gap={QUEUE_ROW_GAP}
      scrollRef={scrollRef}
      getKey={(tr, i) => tr.queueSlotId || `jam_q_${i}_${tr.t}`}
      renderItem={(tr, i) => {
        const isCurrent = i === queueIndex;
        return (
          <div
            onClick={() => onPlay(tr, i)}
            style={{ height: JAM_ROW_HEIGHT }}
            className={`flex items-center gap-2.5 px-2 rounded-control cursor-pointer transition-colors text-xs hover:bg-surface-hover ${
              isCurrent ? 'bg-surface-active' : ''
            }`}
          >
            {tr.coverUrl ? (
              <Art
                src={tr.coverUrl}
                alt={tr.t}
                artist={tr.a}
                title={tr.t}
                className="w-8 h-8 rounded-control object-cover shrink-0"
                size={64}
              />
            ) : (
              <div
                className="w-8 h-8 rounded-control flex items-center justify-center shrink-0 text-3xs font-semibold bg-surface-hover text-ink-faint"
              >
                <SFSymbol name="music.note.list" className="w-3.5 h-3.5" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className={`truncate text-sm leading-tight font-medium ${isCurrent ? 'text-primary' : 'text-ink'}`}>
                {tr.t}
              </p>
              <p className="truncate text-xs leading-tight text-ink-faint">
                {tr.a}
              </p>
            </div>
            <span className="text-xs font-numeral shrink-0 text-ink-faint">
              {tr.d || '--:--'}
            </span>
          </div>
        );
      }}
    />
  );
});
