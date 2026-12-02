import { Art } from '../common/Art';
import React, { useId, useLayoutEffect, useRef, useMemo } from 'react';
import {
  Combobox, ComboboxItem, ComboboxList, Dialog,
  useComboboxStore, useDialogStore, useStoreState,
} from '@ariakit/react';
import { motion, AnimatePresence } from 'framer-motion';
import { Track } from '../../types';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useSelection } from '../../context/SelectionContext';
import { usePlatform } from '../../hooks/usePlatform';
import { SFSymbol } from '../icons/SFSymbol';
import { dialogBackdropTransition, dialogPanel } from '../../lib/animation-config';

export interface AddToPlaylistPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  targetTracks?: Track[];
}

export const AddToPlaylistPalette: React.FC<AddToPlaylistPaletteProps> = ({
  isOpen,
  onClose,
  targetTracks,
}) => {
  const {
    playlists,
    addTracksToPlaylist,
    openCreatePlaylistModal,
    currentTrack,
    language,
  } = usePlayerStatic();
  const { selectedTracks, clearSelection } = useSelection();
  const { isMac } = usePlatform();

  const inputRef = useRef<HTMLInputElement>(null);
  const optionPrefix = useId();
  const newPlaylistId = `${optionPrefix}-new`;
  const dialog = useDialogStore({
    open: isOpen,
    setOpen(open) {
      if (!open) onClose();
    },
  });
  const mounted = useStoreState(dialog, 'mounted');
  const combobox = useComboboxStore({
    open: isOpen,
    defaultActiveId: newPlaylistId,
    includesBaseElement: false,
    focusLoop: true,
    resetValueOnHide: true,
  });
  const query = useStoreState(combobox, 'value');
  const activeId = useStoreState(combobox, 'activeId');

  // Keep New playlist as the first action after the results change.
  useLayoutEffect(() => {
    if (isOpen) combobox.setActiveId(newPlaylistId);
  }, [combobox, isOpen, newPlaylistId, query]);

  const isAr = language === 'ar';

  // Determine which tracks to add
  const effectiveTracks = useMemo(() => {
    if (targetTracks && targetTracks.length > 0) return targetTracks;
    if (selectedTracks && selectedTracks.length > 0) return selectedTracks;
    if (currentTrack) return [currentTrack];
    return [];
  }, [targetTracks, selectedTracks, currentTrack]);

  // Filter playlists — folders hold no audible tracks, never offer them as targets
  const filteredPlaylists = useMemo(() => {
    const nonFolders = playlists.filter((p) => !p.isFolder);
    if (!query.trim()) return nonFolders;
    const q = query.toLowerCase().trim();
    return nonFolders.filter((p) => {
      const title = (p.title || '').toLowerCase();
      const titleAr = (p.titleAr || '').toLowerCase();
      return title.includes(q) || titleAr.includes(q);
    });
  }, [playlists, query]);

  // Handle Add to Existing Playlist
  const handleAddToPlaylist = (playlistId: string) => {
    if (effectiveTracks.length === 0) return;

    addTracksToPlaylist(playlistId, effectiveTracks);
    clearSelection();
    onClose();
  };

  // Handle Create New Playlist with tracks
  const handleCreateNewPlaylist = () => {
    onClose();
    openCreatePlaylistModal({ initialTracks: effectiveTracks });
  };

  const previewTrack = effectiveTracks[0];

  return (
    <AnimatePresence>
      {mounted && (
        <Dialog
          store={dialog}
          alwaysVisible
          initialFocus={inputRef}
          aria-label={isAr ? 'إضافة إلى قائمة تشغيل' : 'Add to playlist'}
          backdrop={
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={dialogBackdropTransition}
              className="fixed inset-0 z-modal bg-black/75 backdrop-blur-md"
            />
          }
          render={
            <motion.div
              initial={dialogPanel.initial}
              animate={dialogPanel.animate}
              exit={dialogPanel.exit}
              transition={dialogPanel.transition}
            />
          }
          className="fixed inset-0 m-auto h-fit w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-2xl shadow-overlay flex flex-col max-h-[82vh] z-modal bg-surface text-ink backdrop-blur-[30px]"
        >
          {/* Header / Search Input */}
          <div className="p-4 border-b flex items-center gap-3 border-line">
            <SFSymbol name="magnifyingglass" className="w-5 h-5 text-ink-faint shrink-0" />
            <Combobox
              store={combobox}
              ref={inputRef}
              aria-label={isAr ? 'البحث عن قائمة تشغيل' : 'Search playlists'}
              autoComplete="off"
              placeholder={isAr ? 'البحث عن قائمة تشغيل...' : 'Add to playlist... (type to search)'}
              className="w-full bg-transparent text-sm font-medium outline-none text-ink placeholder-ink-faint"
            />
            <span className="text-2xs font-mono text-ink-muted bg-black/5 dark:bg-white/10 px-2 py-0.5 rounded-control shrink-0">
              {isMac ? '⌘B' : 'Ctrl+B'}
            </span>
          </div>

          {/* Selected tracks summary info */}
          <div className="px-4 py-2.5 bg-black/[0.02] dark:bg-white/[0.02] border-b flex items-center justify-between text-xs text-ink-muted border-line">
            <div className="flex items-center gap-2 min-w-0">
              {previewTrack?.coverUrl && (
                <Art
                  src={previewTrack.coverUrl}
                  alt=""
                  className="w-5 h-5 rounded object-cover shrink-0"
                />
              )}
              <span className="truncate">
                {effectiveTracks.length > 0
                  ? isAr
                    ? `إضافة ${effectiveTracks.length} مقطع (${previewTrack?.t || ''})`
                    : `Adding ${effectiveTracks.length} track${effectiveTracks.length > 1 ? 's' : ''} (${previewTrack?.t || ''})`
                  : isAr
                    ? 'لا توجد مقاطع محددة'
                    : 'No tracks selected'}
              </span>
            </div>
            <span className="text-2xs text-ink-faint shrink-0">
              {isAr ? 'اضغط Enter للتحديد' : 'Press Enter to select'}
            </span>
          </div>

          {/* Playlists List & Actions */}
          <ComboboxList
            store={combobox}
            alwaysVisible
            aria-label={isAr ? 'قوائم التشغيل' : 'Playlists'}
            className="overflow-y-auto p-2 space-y-1 max-h-72 scrollbar-thin"
          >
            {/* Option 0: Create New Playlist */}
            <ComboboxItem
              id={newPlaylistId}
              aria-selected={activeId === newPlaylistId}
              onClick={handleCreateNewPlaylist}
              className={`flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition-colors text-sm ${
                activeId === newPlaylistId
                  ? 'bg-primary text-white font-medium shadow-sm'
                  : 'text-primary hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-8 h-8 rounded-control shrink-0 flex items-center justify-center ${
                    activeId === newPlaylistId
                      ? 'bg-white/20 text-white'
                      : 'bg-primary/10 text-primary'
                  }`}
                >
                  <SFSymbol name="plus" className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="truncate font-semibold">
                    {isAr ? 'إنشاء قائمة تشغيل جديدة' : 'New playlist'}
                  </p>
                  <p className={`text-xs truncate ${activeId === newPlaylistId ? 'text-white/80' : 'text-ink-faint'}`}>
                    {isAr ? 'إنشاء قائمة وإضافة المقاطع إليها' : 'Create playlist with these tracks'}
                  </p>
                </div>
              </div>
              <SFSymbol
                name="chevron.right"
                className={`w-3.5 h-3.5 shrink-0 ms-2 ${activeId === newPlaylistId ? 'text-white' : 'text-primary'}`}
              />
            </ComboboxItem>

            {/* Playlists Items */}
            {filteredPlaylists.map((pl) => {
              const itemId = `${optionPrefix}-playlist-${pl.id}`;
              const isHighlighted = itemId === activeId;
              const title = isAr && pl.titleAr ? pl.titleAr : pl.title;
              const trackCount = pl.customTracks?.length || pl.tracks?.length || 0;

              return (
                <ComboboxItem
                  key={pl.id}
                  id={itemId}
                  aria-selected={isHighlighted}
                  onClick={() => handleAddToPlaylist(pl.id)}
                  className={`flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition-colors text-sm ${
                    isHighlighted
                      ? 'bg-primary text-white font-medium shadow-sm'
                      : 'text-ink hover:bg-black/5 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-control overflow-hidden bg-surface-hover shrink-0 flex items-center justify-center">
                      {pl.coverUrl ? (
                        <Art src={pl.coverUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <SFSymbol
                          name="music.note"
                          className={`w-4 h-4 ${isHighlighted ? 'text-white' : 'text-ink-faint'}`}
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-medium">{title}</p>
                      <p className={`text-xs truncate ${isHighlighted ? 'text-white/80' : 'text-ink-faint'}`}>
                        {trackCount} {isAr ? 'مقطع' : 'tracks'}
                      </p>
                    </div>
                  </div>

                  <SFSymbol
                    name="plus.circle"
                    className={`w-4 h-4 shrink-0 ms-2 ${isHighlighted ? 'text-white' : 'text-ink-faint'}`}
                  />
                </ComboboxItem>
              );
            })}
          </ComboboxList>
        </Dialog>
      )}
    </AnimatePresence>
  );
};
