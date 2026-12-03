import { Art } from '../common/Art';
import React, { useId, useLayoutEffect, useRef, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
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

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  const optionPrefix = useId();
  const listId = `${optionPrefix}-list`;
  const newPlaylistId = `${optionPrefix}-new`;
  const [query, setQuery] = useState('');
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActivePlaylistId(null);
      pressedBackdrop.current = false;
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) return;
    // Native modal behavior makes the background inert and restores prior focus on close.
    dialog.showModal();
    inputRef.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, [isOpen]);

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

  const activeIndex = filteredPlaylists.findIndex((playlist) => playlist.id === activePlaylistId) + 1;
  const activeId = activeIndex === 0
    ? newPlaylistId
    : `${optionPrefix}-playlist-${filteredPlaylists[activeIndex - 1].id}`;

  useLayoutEffect(() => {
    if (!isOpen) return;
    const activeOption = document.getElementById(activeId);
    if (activeOption && listRef.current?.contains(activeOption)) {
      activeOption.scrollIntoView({ block: 'nearest' });
    }
  }, [activeId, isOpen]);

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

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = filteredPlaylists.length + 1;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (activeIndex + step + count) % count;
      setActivePlaylistId(next === 0 ? null : filteredPlaylists[next - 1].id);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (activeIndex === 0) handleCreateNewPlaylist();
      else handleAddToPlaylist(filteredPlaylists[activeIndex - 1].id);
    }
  };

  const previewTrack = effectiveTracks[0];

  return (
    <dialog
      ref={dialogRef}
      aria-label={isAr ? 'إضافة إلى قائمة تشغيل' : 'Add to playlist'}
      className="fixed inset-0 m-0 h-full w-full max-h-none max-w-none items-center justify-center overflow-hidden bg-transparent p-0 text-ink open:flex backdrop:bg-transparent"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        // Let the browser cancel the dialog without clearing the app's selection.
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onPointerDownCapture={(event) => {
        pressedBackdrop.current = event.target === backdropRef.current && event.button === 0;
      }}
    >
      {isOpen && (
        <motion.div
          ref={backdropRef}
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={dialogBackdropTransition}
          className="absolute inset-0 bg-black/75 backdrop-blur-md"
          onClick={() => {
            if (pressedBackdrop.current) onClose();
          }}
        />
      )}
      {isOpen && (
        <motion.div
          initial={dialogPanel.initial}
          animate={dialogPanel.animate}
          transition={dialogPanel.transition}
          className="relative h-fit w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-2xl shadow-overlay flex flex-col max-h-[82vh] bg-surface text-ink backdrop-blur-[30px]"
        >
          {/* Header / Search Input */}
          <div className="p-4 border-b flex items-center gap-3 border-line">
            <SFSymbol name="magnifyingglass" className="w-5 h-5 text-ink-faint shrink-0" />
            <input
              ref={inputRef}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeId}
              aria-label={isAr ? 'البحث عن قائمة تشغيل' : 'Search playlists'}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActivePlaylistId(null);
                if (listRef.current) listRef.current.scrollTop = 0;
              }}
              onKeyDown={handleSearchKeyDown}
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
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            onMouseDown={(event) => {
              // Clicking an option shouldn't move DOM focus out of the combobox.
              if (event.button === 0 && (event.target as Element).closest('[role="option"]')) {
                event.preventDefault();
              }
            }}
            aria-label={isAr ? 'قوائم التشغيل' : 'Playlists'}
            className="overflow-y-auto p-2 space-y-1 max-h-72 scrollbar-thin"
          >
            {/* Option 0: Create New Playlist */}
            <div
              role="option"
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
            </div>

            {/* Playlists Items */}
            {filteredPlaylists.map((pl) => {
              const itemId = `${optionPrefix}-playlist-${pl.id}`;
              const isHighlighted = itemId === activeId;
              const title = isAr && pl.titleAr ? pl.titleAr : pl.title;
              const trackCount = pl.customTracks?.length || pl.tracks?.length || 0;

              return (
                <div
                  role="option"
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
                </div>
              );
            })}
          </div>
        </motion.div>
      )}
    </dialog>
  );
};
