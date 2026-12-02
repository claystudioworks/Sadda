import React, { useRef, useState, useCallback, useEffect } from 'react';
import { usePlayerStatic } from '../../../context/PlayerContext';
import type { ArtistShelf, ArtistShelfItem, Track } from '../../../types';
import { TauriBackendService } from '../../../utils/tauriBackend';
import { stripVlPrefix } from '../../../utils/ytmIds';
import { mixGradientFor } from '../../../utils/mixTones';
import { createLogger } from '../../../utils/logger';
import { Art } from '../../common/Art';
import { SFSymbol } from '../../icons/SFSymbol';

const log = createLogger('ArtistShelves');

/** "Single • 2025" → "Single"; album shelves default to "Album". */
function releaseTypeOf(subtitle: string): 'Album' | 'Single' | 'EP' | undefined {
  const head = subtitle.split('•')[0]?.trim().toLowerCase();
  if (head === 'single') return 'Single';
  if (head === 'ep') return 'EP';
  if (head === 'album') return 'Album';
  return undefined;
}

const ShelfCard: React.FC<{
  item: ArtistShelfItem;
  busy: boolean;
  onOpen: (item: ArtistShelfItem) => void;
}> = ({ item, busy, onOpen }) => {
  const round = item.kind === 'artist';
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      // w-full: a <button> shrink-wraps its content (unlike a div), so without
      // it a large cover sized the card and spilled over its neighbours.
      className={`group w-full flex flex-col text-start min-w-0 cursor-pointer ${round ? 'items-center text-center' : ''}`}
      title={item.title}
    >
      <div
        className={`relative w-full aspect-square overflow-hidden bg-surface shadow-md transition-transform duration-200 group-hover:scale-[1.02] ${
          round ? 'rounded-full' : 'rounded-tile'
        } ${busy ? 'opacity-60' : ''}`}
      >
        <Art src={item.coverUrl} alt={item.title} className="absolute inset-0 w-full h-full object-cover" size={300} />
        {busy && (
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="w-6 h-6 rounded-full border-2 border-white/30 border-t-white animate-spin" />
          </div>
        )}
      </div>
      <p className="mt-3 w-full font-semibold text-sm text-white truncate group-hover:underline">{item.title}</p>
      {item.subtitle && (
        <p className="w-full text-xs text-ink-muted line-clamp-2 mt-0.5 flex items-start gap-1">
          {item.explicit && (
            <span
              aria-label="Explicit"
              className="shrink-0 mt-px inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] bg-neutral-400 text-black text-4xs font-bold leading-none"
            >
              E
            </span>
          )}
          <span className={round ? 'w-full' : ''}>{item.subtitle}</span>
        </p>
      )}
    </button>
  );
};

const ShelfRow: React.FC<{
  shelf: ArtistShelf;
  busyId: string | null;
  onOpen: (item: ArtistShelfItem) => void;
  isRtl: boolean;
}> = ({ shelf, busyId, onOpen, isRtl }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [edges, setEdges] = useState({ start: true, end: false });

  const syncEdges = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const pos = Math.abs(el.scrollLeft);
    setEdges({ start: pos <= 2, end: pos + el.clientWidth >= el.scrollWidth - 2 });
  }, []);

  useEffect(() => {
    syncEdges();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncEdges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncEdges, expanded]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * (isRtl ? -1 : 1) * el.clientWidth * 0.9, behavior: 'smooth' });
  };

  const canScroll = !expanded && !(edges.start && edges.end);
  const arrowCls =
    'w-9 h-9 rounded-full border border-white/15 flex items-center justify-center text-white transition-colors disabled:opacity-30 disabled:cursor-default enabled:hover:bg-white/10 cursor-pointer';

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-2xl font-semibold font-special text-white truncate">{shelf.title}</h2>
        <div className="flex items-center gap-2 shrink-0">
          {shelf.items.length > 6 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="px-4 h-9 rounded-full border border-white/15 text-xs font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {expanded ? (isRtl ? 'أقل' : 'Less') : isRtl ? 'المزيد' : 'More'}
            </button>
          )}
          {canScroll && (
            <>
              <button type="button" aria-label="Previous" disabled={edges.start} onClick={() => page(-1)} className={arrowCls}>
                <SFSymbol name={isRtl ? 'chevron.right' : 'chevron.left'} className="w-3.5 h-3.5" />
              </button>
              <button type="button" aria-label="Next" disabled={edges.end} onClick={() => page(1)} className={arrowCls}>
                <SFSymbol name={isRtl ? 'chevron.left' : 'chevron.right'} className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>
      <div
        ref={scroller}
        onScroll={syncEdges}
        className={
          expanded
            ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-6 gap-y-8'
            : 'grid grid-flow-col auto-cols-[calc((100%-1.5rem)/2)] sm:auto-cols-[calc((100%-3rem)/3)] md:auto-cols-[calc((100%-4.5rem)/4)] lg:auto-cols-[calc((100%-7.5rem)/6)] gap-6 overflow-x-auto scroll-smooth snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
        }
      >
        {shelf.items.map((item, idx) => (
          <div key={`${item.browseId || item.videoId || item.title}_${idx}`} className="snap-start min-w-0">
            <ShelfCard item={item} busy={busyId !== null && busyId === (item.browseId || item.videoId)} onOpen={onOpen} />
          </div>
        ))}
      </div>
    </section>
  );
};

/**
 * YT Music–style artist carousels (Albums, Singles and EPs, Featured on,
 * Playlists by X, Fans might also like, …) in YT's own order and wording.
 */
export const ArtistShelves: React.FC<{ shelves: ArtistShelf[]; artistName: string }> = ({ shelves, artistName }) => {
  const { language, openAlbumPage, openArtistPage, openMix, playTrack, showToast } = usePlayerStatic();
  const isRtl = language === 'ar';
  const [busyId, setBusyId] = useState<string | null>(null);

  const openPlaylist = async (item: ArtistShelfItem) => {
    const raw = item.browseId || item.playlistId;
    if (!raw || busyId) return;
    const listId = stripVlPrefix(raw);
    setBusyId(raw);
    try {
      const tracks = await TauriBackendService.resolveYouTubePlaylist(`https://music.youtube.com/playlist?list=${listId}`);
      if (!tracks || tracks.length === 0) {
        showToast(isRtl ? 'تعذر تحميل هذه القائمة' : 'Could not load this playlist', 'error');
        return;
      }
      openMix({
        id: `ytm_pl_${listId}`,
        title: item.title,
        artistSeed: artistName,
        coverUrl: item.coverUrl || tracks[0]?.coverUrl,
        bgGradient: mixGradientFor(listId),
        description: item.subtitle || `${tracks.length} songs`,
        tracks,
      });
    } catch (err) {
      log.warn('Failed to open artist shelf playlist', err);
      showToast(isRtl ? 'تعذر تحميل هذه القائمة' : 'Could not load this playlist', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const onOpen = (item: ArtistShelfItem) => {
    switch (item.kind) {
      case 'album':
        openAlbumPage({
          id: item.browseId || undefined,
          artist: artistName,
          album: item.title,
          coverUrl: item.coverUrl,
          type: releaseTypeOf(item.subtitle),
        });
        return;
      case 'artist':
        openArtistPage({ id: item.browseId || undefined, name: item.title, avatar: item.coverUrl });
        return;
      case 'playlist':
        void openPlaylist(item);
        return;
      case 'video':
        if (item.videoId) {
          const track: Track = { id: `yt_${item.videoId}`, t: item.title, a: artistName, coverUrl: item.coverUrl };
          playTrack(track, [track], 0);
        }
        return;
      default:
        if (item.browseId?.startsWith('VL') || item.playlistId) void openPlaylist(item);
    }
  };

  return (
    <div className="space-y-12">
      {shelves.map((shelf, idx) => (
        <ShelfRow key={`${shelf.title}_${idx}`} shelf={shelf} busyId={busyId} onOpen={onOpen} isRtl={isRtl} />
      ))}
    </div>
  );
};
