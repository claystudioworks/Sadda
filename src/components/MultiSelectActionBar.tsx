import { Art } from './common/Art';
import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Track, Playlist } from '../types';
import { SFSymbol } from './icons/SFSymbol';
import { createLogger } from '../utils/logger';
import { popoverUp } from '../lib/animation-config';
import { useSelection } from '../context/SelectionContext';

const log = createLogger('MultiSelectActionBar');

export interface MultiSelectActionBarProps {
  playTrack: (track: Track, queue: Track[], index?: number) => void;
  toggleLike: (track: Track) => void;
  playlists: Playlist[];
  addTracksToPlaylist: (playlistId: string, tracks: Track[]) => void;
  activePlaylist?: Playlist | null;
  isPlaylistView?: boolean;
  onRemoveFromPlaylist?: (trackIds: Set<string>) => void;
  onEditMetadata?: (selectedTracks: Track[]) => void;
  language?: 'en' | 'ar';
}

/**
 * Subscribes to the selection itself so its parent (MainView) does not
 * re-render — and re-render every view under it — on each row click.
 */
export const MultiSelectActionBar: React.FC<MultiSelectActionBarProps> = ({
  playTrack,
  playlists,
  addTracksToPlaylist,
  activePlaylist,
  isPlaylistView = false,
  onRemoveFromPlaylist,
  onEditMetadata,
  language = 'en',
}) => {
  const { selectedTracks, selectedCount, clearSelection } = useSelection();
  const [showPlaylistMenu, setShowPlaylistMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close playlist popover on outside click
  useEffect(() => {
    if (!showPlaylistMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowPlaylistMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPlaylistMenu]);

  if (selectedCount <= 1) {
    return null;
  }

  const handlePlayAll = () => {
    log.debug('Action-bar play', { count: selectedCount });
    if (selectedTracks.length > 0) {
      playTrack(selectedTracks[0], selectedTracks, 0);
    }
  };


  const handleAddToPlaylist = (playlistId: string) => {
    log.debug('Action-bar add-to-playlist', { playlistId, count: selectedCount });
    addTracksToPlaylist(playlistId, selectedTracks);
    setShowPlaylistMenu(false);
    clearSelection();
  };

  const handleRemove = () => {
    log.debug('Action-bar remove', { count: selectedCount });
    if (onRemoveFromPlaylist) {
      const ids = new Set(selectedTracks.map((t) => t.id || `${t.t}_${t.a}`));
      onRemoveFromPlaylist(ids);
    }
    clearSelection();
  };

  const availablePlaylists = playlists.filter(
    (p) => p.id !== 'liked_songs' && p.id !== 'downloaded_tracks'
  );

  return (
    <AnimatePresence>
      <motion.div
        key="multi-select-action-bar"
        initial={{ opacity: 0, y: 24, scale: 0.92, filter: 'blur(8px)' }}
        animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
        exit={{ opacity: 0, y: 16, scale: 0.94, filter: 'blur(6px)' }}
        transition={{ type: 'spring', stiffness: 420, damping: 28, mass: 0.6 }}
        className="fixed bottom-20 sm:bottom-22 left-1/2 -translate-x-1/2 z-50 flex items-center gap-1.5 p-1.5 ps-3.5 pe-1.5 rounded-2xl backdrop-blur-2xl bg-surface-prompt/95 border border-line text-ink shadow-popover select-none max-w-[92vw]"
      >
        {/* Track Count Indicator */}
        <div className="flex items-center gap-1.5 pr-2.5 border-r border-line shrink-0">
          <span className="text-xs font-semibold whitespace-nowrap tracking-tight text-ink">
            {language === 'ar'
              ? `${selectedCount} أغاني محددة`
              : `${selectedCount} tracks selected`}
          </span>
        </div>

        {/* Action Buttons Group */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Play Button */}
          <button
            type="button"
            onClick={handlePlayAll}
            className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-xl bg-surface-active hover:bg-surface-hover active:scale-97 transition text-xs font-semibold text-ink cursor-pointer"
          >
            <SFSymbol name="play.fill" className="w-3 h-3 fill-current" />
            <span>{language === 'ar' ? 'تشغيل' : 'Play'}</span>
          </button>



          {/* Edit Metadata Button */}
          {onEditMetadata && (
            <button
              type="button"
              onClick={() => onEditMetadata(selectedTracks)}
              className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-xl bg-surface-hover hover:bg-surface-active active:scale-97 transition text-xs font-medium text-ink hover:text-ink cursor-pointer"
            >
              <SFSymbol name="pencil" className="w-3 h-3 text-ink-muted" />
              <span>{language === 'ar' ? 'تعديل البيانات' : 'Edit Info'}</span>
            </button>
          )}

          {/* Playlist Popover */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setShowPlaylistMenu((prev) => !prev)}
              className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-xl bg-surface-hover hover:bg-surface-active active:scale-97 transition text-xs font-medium text-ink hover:text-ink cursor-pointer"
            >
              <SFSymbol name="plus" className="w-3 h-3 text-ink-muted" />
              <span>{language === 'ar' ? 'قائمة' : 'Playlist'}</span>
            </button>

            <AnimatePresence>
              {showPlaylistMenu && (
                <motion.div
                  initial={popoverUp.initial}
                  animate={popoverUp.animate}
                  exit={popoverUp.exit}
                  transition={popoverUp.transition}
                  className="absolute bottom-full mb-2.5 left-1/2 -translate-x-1/2 w-60 ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl bg-surface-prompt/95 text-ink space-y-0.5 overflow-hidden z-50 shadow-popover"
                >
                  <div className="px-2.5 py-1 text-2xs font-semibold text-ink-muted border-b border-line mb-1 flex items-center justify-between">
                    <span>{language === 'ar' ? 'إضافة إلى قائمة تشغيل' : 'Add to Playlist'}</span>
                    <span className="text-3xs text-ink-faint">{availablePlaylists.length}</span>
                  </div>
                  <div className="max-h-52 overflow-y-auto custom-scrollbar space-y-0.5 pe-0.5">
                    {availablePlaylists.length === 0 ? (
                      <div className="p-3 text-center text-xs text-ink-muted">
                        {language === 'ar' ? 'لا توجد قوائم تشغيل مخصصة' : 'No custom playlists created'}
                      </div>
                    ) : (
                      availablePlaylists.map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => handleAddToPlaylist(pl.id)}
                          className="w-full text-start px-2.5 py-1.5 rounded-xl hover:bg-surface-hover active:scale-98 transition flex items-center gap-2.5 truncate text-xs cursor-pointer group text-ink hover:text-ink"
                        >
                          {pl.coverUrl ? (
                            <Art src={pl.coverUrl} alt={pl.title} className="w-5 h-5 rounded object-cover shrink-0" />
                          ) : (
                            <div className="w-5 h-5 rounded bg-surface-hover flex items-center justify-center shrink-0">
                              <SFSymbol name="music.note.list" className="w-3 h-3 text-ink-muted group-hover:text-ink" />
                            </div>
                          )}
                          <span className="truncate flex-1 font-medium">
                            {language === 'ar' && pl.titleAr ? pl.titleAr : pl.title}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Remove from Playlist Button (when inside a custom playlist view) */}
          {isPlaylistView && activePlaylist && (
            <button
              type="button"
              onClick={handleRemove}
              className="inline-flex items-center gap-1.5 h-7.5 px-2.5 rounded-xl bg-danger/10 hover:bg-danger/20 active:scale-97 transition text-xs font-medium text-danger cursor-pointer"
            >
              <SFSymbol name="trash" className="w-3 h-3 text-danger" />
              <span>{language === 'ar' ? 'إزالة' : 'Remove'}</span>
            </button>
          )}
        </div>

        {/* Clear / Close Button */}
        <button
          type="button"
          onClick={clearSelection}
          className="w-6.5 h-6.5 rounded-xl flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover active:scale-[0.95] transition cursor-pointer shrink-0"
          title={language === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
          aria-label={language === 'ar' ? 'إلغاء التحديد' : 'Clear selection'}
        >
          <SFSymbol name="xmark" className="w-3 h-3" strokeWidth={2.5} />
        </button>
      </motion.div>
    </AnimatePresence>
  );
};
