/**
 * SonoraShelves.tsx — TSX port of `sonora/crates/views/src/shared/shelves.rs` for the
 * Sadda home page.
 *
 * The rail mechanics are the ported part: a heading with paging arrows that show only while
 * the cards overflow, a sideways snap rail, a pending skeleton of three shelves, and the
 * same overflow-only-this-axis scrolling. The cards reuse the visuals the old HomeSection
 * already used — `SmartImage` for tracks, the playlist-card markup for everything
 * playlist-shaped — so no new design language is introduced.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';

import type { OpenContextMenu, Track } from '../../types';
import type { SonoraHomeItem, SonoraSection } from '../../services/sonoraHome';
import { isSyntheticSonoraCard, isTrackItem, resolveSonoraAction } from '../../services/sonoraHome';
import { SFSymbol } from '../icons/SFSymbol';
import { Art } from '../common/Art';
import { StationCard } from '../StationCard';

/** Tile width for every rail card (the rail equivalent of `CardGrid::layout(width).card`). */
const TILE = 'w-36 sm:w-40';
/** How many shelves the skeleton stands in for (Rust's `PENDING: usize = 3`). */
const PENDING_SHELVES = 3;

export interface SonoraShelvesProps {
  sections: SonoraSection[];
  /** While the first lot is on its way: three shelves of tile skeletons. */
  pending?: boolean;
  language?: string;
  palette: string[];
  handleTrackDragStart: (
    e: React.DragEvent,
    track: Track,
    trackList?: Track[],
    index?: number,
    listId?: string
  ) => void;
  logTrackRowClick: (
    e: React.MouseEvent,
    tr: Track,
    list: Track[],
    index: number,
    listId?: string
  ) => void;
  logOpenPlaylist: (p: { id: string }) => void;
  openContextMenu: OpenContextMenu;
  onActivate: (item: SonoraHomeItem) => void;
}

/** What one rail reports about its own overflow, so the arrows only exist when needed. */
interface RailOverflow {
  overflowing: boolean;
  atStart: boolean;
  atEnd: boolean;
}

function useRailOverflow(railRef: React.RefObject<HTMLDivElement | null>): RailOverflow {
  const [overflow, setOverflow] = useState<RailOverflow>({ overflowing: false, atStart: true, atEnd: true });

  const sync = useCallback(() => {
    const rail = railRef.current;
    if (!rail) {
      return;
    }
    const max = rail.scrollWidth - rail.clientWidth;
    setOverflow({
      overflowing: max > 1,
      atStart: rail.scrollLeft <= 1,
      atEnd: max <= 1 || rail.scrollLeft >= max - 1,
    });
  }, [railRef]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) {
      return;
    }
    sync();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    observer?.observe(rail);
    rail.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    return () => {
      observer?.disconnect();
      rail.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
    };
  }, [railRef, sync]);

  return overflow;
}

interface SonoraRailProps {
  section: SonoraSection;
  sectionIndex: number;
  language: string;
  palette: string[];
  handleTrackDragStart: SonoraShelvesProps['handleTrackDragStart'];
  logTrackRowClick: SonoraShelvesProps['logTrackRowClick'];
  logOpenPlaylist: SonoraShelvesProps['logOpenPlaylist'];
  openContextMenu: OpenContextMenu;
  onActivate: SonoraShelvesProps['onActivate'];
}

const SonoraRail: React.FC<SonoraRailProps> = ({
  section,
  sectionIndex,
  language,
  palette,
  handleTrackDragStart,
  logTrackRowClick,
  logOpenPlaylist,
  openContextMenu,
  onActivate,
}) => {
  const isAr = language === 'ar';
  const railRef = useRef<HTMLDivElement | null>(null);
  const { overflowing, atStart, atEnd } = useRailOverflow(railRef);
  const heading = isAr && section.titleAr ? section.titleAr : section.title;
  const listId = `sonora_shelf_${sectionIndex}`;
  const tracks = section.items.filter(isTrackItem);
  const trackPlaces = new Map<Track, number>();
  tracks.forEach((track, index) => trackPlaces.set(track, index));

  const pageBy = useCallback(
    (direction: 1 | -1) => {
      const rail = railRef.current;
      if (!rail) {
        return;
      }
      rail.scrollBy({ left: direction * rail.clientWidth, behavior: 'smooth' });
    },
    [railRef]
  );

  const arrow = (forward: boolean) => (
    <button
      type="button"
      aria-label={forward ? (isAr ? 'التالي' : 'Next') : isAr ? 'السابق' : 'Previous'}
      disabled={forward ? atEnd : atStart}
      onClick={() => pageBy(forward ? 1 : -1)}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors disabled:cursor-default disabled:opacity-30 border-line text-ink bg-surface-hover"
    >
      <SFSymbol name={forward ? 'chevron.right' : 'chevron.left'} className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <h2 className="text-2xl font-semibold font-special text-ink">
          {heading}
        </h2>
        {overflowing && (
          <div className="flex flex-none items-center gap-1">
            {arrow(false)}
            {arrow(true)}
          </div>
        )}
      </div>

      <div
        ref={railRef}
        role="region"
        aria-label={heading}
        tabIndex={0}
        className="flex gap-4 overflow-x-auto overflow-y-hidden scrollbar-thin snap-x snap-proximity pb-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 rounded"
      >
        {section.items.map((item, index) => {
          const textFont = isAr ? 'font-text-ar' : 'font-text';

          if (isTrackItem(item)) {
            const place = trackPlaces.get(item) ?? 0;
            return (
              <div
                key={`track_${item.id ?? `${item.a}_${item.t}`}_${index}`}
                draggable
                onDragStart={(e) => handleTrackDragStart(e, item, tracks, place, listId)}
                onClick={(e) => logTrackRowClick(e, item, tracks, place, listId)}
                onContextMenu={(e) => openContextMenu(e, 'track', item)}
                className={`${TILE} snap-start shrink-0 cursor-pointer group flex flex-col select-none relative`}
              >
                <div className="w-full aspect-square rounded overflow-hidden mb-2 shadow-md bg-surface-hover shrink-0 relative flex items-center justify-center pointer-events-none select-none">
                  <Art
                    src={item.coverUrl}
                    alt={item.t}
                    title={item.t}
                    artist={item.a}
                    album={item.album}
                    fallbackLetter={item.t.slice(0, 1).toUpperCase()}
                    fallbackColor={palette[index % palette.length]}
                    className="w-full h-full object-cover"
                  />
                </div>
                <p className={`font-semibold text-xs sm:text-sm truncate text-ink ${textFont}`}>
                  {item.t}
                </p>
                <p className="text-2xs sm:text-xs truncate mt-0.5 font-normal text-ink-muted">
                  {item.a}
                </p>
              </div>
            );
          }

          const synthetic = isSyntheticSonoraCard(item.id);
          // Stations use the same collage card as the Radio page, sized to
          // the shelf's tile height (1.6:1 next to the square tiles).
          const action = synthetic ? resolveSonoraAction(item) : null;
          const handleCardContextMenu = (e: React.MouseEvent) => {
            if (action?.kind === 'openAlbum') {
              openContextMenu(e, 'album', {
                id: action.album.albumId,
                name: action.album.title,
                artist: action.album.artist,
                coverUrl: action.album.coverUrl,
              });
            } else if (action?.kind === 'inspectArtist') {
              openContextMenu(e, 'artist', { name: action.artist, imageUrl: item.coverUrl });
            } else if (action?.kind === 'openMix') {
              openContextMenu(e, 'mix', action.mix);
            } else if (!synthetic) {
              openContextMenu(e, 'playlist', item);
            }
          };
          if (action?.kind === 'openStation') {
            return (
              <div key={`station_${item.id}_${index}`} className="w-[232px] sm:w-64 snap-start shrink-0">
                <StationCard station={action.station} onClick={() => onActivate(item)} />
              </div>
            );
          }
          const title = isAr && item.titleAr ? item.titleAr : item.title;
          const desc = isAr && item.descAr ? item.descAr : item.desc;
          return (
            <div
              key={`playlist_${item.id}_${index}`}
              onClick={() => (synthetic ? onActivate(item) : logOpenPlaylist(item))}
              onContextMenu={handleCardContextMenu}
              className={`${TILE} snap-start shrink-0 cursor-pointer group flex flex-col select-none`}
            >
              <div className="w-full aspect-square rounded overflow-hidden mb-2 shadow-md bg-surface-hover flex items-center justify-center">
                {item.coverUrl ? (
                  <Art src={item.coverUrl} alt={item.title} className="w-full h-full object-cover" size={300} />
                ) : (
                  <div
                    className="w-full h-full flex items-center justify-center font-semibold text-2xl"
                    style={{ background: palette[index % palette.length], color: '#F5F4F0' }}
                  >
                    {item.title.slice(0, 1).toUpperCase()}
                  </div>
                )}
              </div>
              <p className={`font-semibold text-xs sm:text-sm truncate text-ink ${textFont}`}>
                {title}
              </p>
              <p className="text-2xs sm:text-xs truncate mt-0.5 font-normal text-ink-muted">
                {desc}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const SonoraShelvesPending: React.FC = () => (
  <div className="space-y-8">
    {Array.from({ length: PENDING_SHELVES }, (_, shelf) => (
      <div key={shelf} className="space-y-3">
        <div className="h-7 w-40 rounded-control skeleton" />
        <div className="flex gap-4 overflow-hidden">
          {Array.from({ length: 6 }, (_, tile) => (
            <div key={tile} className={`${TILE} shrink-0`}>
              <div className="w-full aspect-square rounded-control skeleton" />
              <div className="mt-2 h-3.5 w-3/4 rounded skeleton" />
              <div className="mt-1.5 h-3 w-1/2 rounded skeleton" />
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
);

export const SonoraShelves: React.FC<SonoraShelvesProps> = ({
  sections,
  pending = false,
  language = 'en',
  palette,
  handleTrackDragStart,
  logTrackRowClick,
  logOpenPlaylist,
  openContextMenu,
  onActivate,
}) => {
  if (pending) {
    return <SonoraShelvesPending />;
  }

  return (
    <div className="space-y-8">
      {sections.map((section, sectionIndex) => (
        <SonoraRail
          key={`${section.title}_${sectionIndex}`}
          section={section}
          sectionIndex={sectionIndex}
          language={language}
          palette={palette}
          handleTrackDragStart={handleTrackDragStart}
          logTrackRowClick={logTrackRowClick}
          logOpenPlaylist={logOpenPlaylist}
          openContextMenu={openContextMenu}
          onActivate={onActivate}
        />
      ))}
    </div>
  );
};
