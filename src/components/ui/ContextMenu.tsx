import { Art } from '../common/Art';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../../lib/utils';
import { getDuration, popoverTransition } from '../../lib/animation-config';
import { SFSymbol } from '../icons/SFSymbol';
import { Track, Playlist } from '../../types';
import { usePlayerStatic } from '../../context/PlayerContext';
import { createLogger } from '../../utils/logger';
import {
  getTrackSource,
  getTrackExternalUrl,
  getSourceBadgeLabel,
  isTrackFromRealAlbum,
  isSoundCloudTrack,
  isSoundCloudUnresolvedCreator,
} from '../../utils/trackSource';
import {
  getPinnedPlaylistIds,
  togglePinnedPlaylist,
} from '../../utils/playlistStorage';

import { useSelection } from '../../context/SelectionContext';

// ============================================================================
import { TrackMenu } from './context-menu/TrackMenu';
import { PlaylistMenu } from './context-menu/PlaylistMenu';
import { AlbumMenu } from './context-menu/AlbumMenu';
import { ArtistMenu } from './context-menu/ArtistMenu';
import type { ContextMenuState, AlbumContextData, ArtistContextData } from './context-menu/types';
export type { ContextMenuState, AlbumContextData, ArtistContextData } from './context-menu/types';
import { ContextMenuRoot, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuShortcut, ContextMenuContext } from './context-menu/primitives';
import { useOptionalUser } from '../../context/UserContext';
import { promptFolderName } from './folderPrompt';
export interface AppContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export const AppContextMenu: React.FC<AppContextMenuProps> = ({ menu, onClose }) => {
  const log = createLogger('AppContextMenu');
  const {
    playTrack,
    playPlaylist,
    openMix,
    queue,
    setQueue,
    addToQueue,
    addTracksToQueue,
    insertNext,
    insertNextTracks,
    removeFromQueue,
    toggleLike,
    likedTrackIds,
    playlists,
    addTrackToPlaylist,
    addTracksToPlaylist,
    inspectArtist,
    inspectAlbum,
    openArtistPage,
    openAlbumPage,
    openTrackPage,
    currentView,
    activePlaylistId,
    openSoundCloudUserProfile,
    openEditPlaylistModal,
    openCreatePlaylistModal,
    deletePlaylist,
    copyPlaylistLink,
    togglePlaylistPrivacy,
    createPlaylistFolder,
    movePlaylistToFolder,
    deletePlaylistFolder,
    renamePlaylistFolder,
    removeTrackFromPlaylist,
    language,
    downloadTrack,
    downloadSelectedTracks,
    startTrackRadio,
    openEditMetadataModal,
    showToast,
    requestConfirm,
  } = usePlayerStatic();
  const { selectedTracks, selectedCount, clearSelection } = useSelection();
  const userContext = useOptionalUser();
  const user = userContext?.user;
  const toggleArtistFollow = userContext?.toggleArtistFollow;

  const menuRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const frame = requestAnimationFrame(() => menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [menu]);
  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') || []);
    if (!items.length) return;
    e.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
      : e.key === 'ArrowDown' ? (index + 1) % items.length
      : (index - 1 + items.length) % items.length;
    items[next].focus();
  };
  const submenuRef = React.useRef<HTMLDivElement>(null);
  const [showPlaylistsSubmenu, setShowPlaylistsSubmenu] = React.useState(false);
  const [showFolderSubmenu, setShowFolderSubmenu] = React.useState(false);
  const folderSubmenuRef = React.useRef<HTMLDivElement>(null);
  const folderTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [folderCoords, setFolderCoords] = React.useState<{ x: number; y: number } | null>(null);
  const [submenuCoords, setSubmenuCoords] = React.useState<{ x: number; y: number } | null>(null);
  const submenuTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedMessage, setCopiedMessage] = React.useState(false);

  const menuWidth = 288;
  const submenuWidth = 288;
  const padding = 12;
  const submenuX = (leftEdge: number, rightEdge: number, width: number, preferLeft: boolean) => {
    const edgePadding = 8;
    const gap = 4;
    const left = leftEdge - width - gap;
    const right = rightEdge + gap;
    const preferred = preferLeft ? left : right;
    const alternate = preferLeft ? right : left;
    const fits = (x: number) => x >= edgePadding && x + width <= window.innerWidth - edgePadding;
    const x = fits(preferred) ? preferred : fits(alternate) ? alternate
      : window.innerWidth - rightEdge >= leftEdge ? right : left;
    return Math.max(edgePadding, Math.min(x, window.innerWidth - width - edgePadding));
  };

  // Dynamic coordinates with smart viewport bounds and vertical flipping
  const [coords, setCoords] = React.useState<{ x: number; y: number; origin: string }>({
    x: 0,
    y: 0,
    origin: 'top left'
  });

  const calculateSubmenuPosition = () => {
    const isAr = language === 'ar';
    const subWidth = Math.min(submenuWidth, window.innerWidth - 16);
    const submenuPadding = 8;
    // Estimate height from playlist items if ref isn't rendered yet (36px per item + header)
    const estimatedHeight = Math.min(288, (playlists?.length || 0) * 36 + 52);
    const subHeight = submenuRef.current ? submenuRef.current.offsetHeight : estimatedHeight;
    // Use logical coords from main menu (coords.x / coords.y) and known dimensions.
    // Avoids getBoundingClientRect on the Framer Motion transformed submenu button
    // which mixes visual (scale-transformed) coordinates with fixed CSS positioning.
    const TRIGGER_OFFSET_Y = 195;

    const x = submenuX(coords.x, coords.x + menuWidth, subWidth, isAr);

    let y = coords.y + TRIGGER_OFFSET_Y;
    y = Math.max(submenuPadding, Math.min(y, window.innerHeight - subHeight - submenuPadding));
    setSubmenuCoords({ x, y });
  };

  React.useLayoutEffect(() => {
    if (showPlaylistsSubmenu && submenuRef.current) {
      const h = submenuRef.current.offsetHeight;
      const submenuPadding = 8;
      const TRIGGER_OFFSET_Y = 195;
      const y = Math.max(submenuPadding, Math.min(coords.y + TRIGGER_OFFSET_Y, window.innerHeight - h - submenuPadding));
      setSubmenuCoords((prev) => {
        if (!prev) return prev;
        return Math.abs(prev.y - y) > 1 ? { ...prev, y } : prev;
      });
    }
  }, [showPlaylistsSubmenu, coords.y]);

  const scheduleSubmenuClose = () => {
    if (submenuTimerRef.current) {
      clearTimeout(submenuTimerRef.current);
    }
    submenuTimerRef.current = setTimeout(() => {
      setShowPlaylistsSubmenu(false);
    }, 180);
  };

  const handleSubmenuEnter = () => {
    if (submenuTimerRef.current) {
      clearTimeout(submenuTimerRef.current);
      submenuTimerRef.current = null;
    }
    calculateSubmenuPosition();
    setShowPlaylistsSubmenu(true);
  };

  const handleSubmenuLeave = () => {
    if (submenuTimerRef.current) {
      clearTimeout(submenuTimerRef.current);
    }
    submenuTimerRef.current = setTimeout(() => {
      setShowPlaylistsSubmenu(false);
    }, 240);
  };

  const closeFolderSubmenuSoon = () => {
    if (folderTimerRef.current) clearTimeout(folderTimerRef.current);
    folderTimerRef.current = setTimeout(() => setShowFolderSubmenu(false), 220);
  };
  const openFolderSubmenu = (e: React.MouseEvent) => {
    if (folderTimerRef.current) clearTimeout(folderTimerRef.current);
    const rect = e.currentTarget.getBoundingClientRect();
    const width = Math.min(submenuWidth, window.innerWidth - 16);
    const height = Math.min(288, (playlists.filter((p) => p.isFolder).length + 2) * 36);
    const x = submenuX(rect.left, rect.right, width, language === 'ar');
    setFolderCoords({ x, y: Math.max(8, Math.min(rect.top, window.innerHeight - height - 8)) });
    setShowFolderSubmenu(true);
  };

  React.useEffect(() => {
    if (menu) {
      setShowPlaylistsSubmenu(false);
      setShowFolderSubmenu(false);
    }
  }, [menu]);

  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        (!submenuRef.current || !submenuRef.current.contains(target)) &&
        (!folderSubmenuRef.current || !folderSubmenuRef.current.contains(target))
      ) {
        onClose();
      }
    };
    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (
        target &&
        (menuRef.current?.contains(target) || submenuRef.current?.contains(target) || folderSubmenuRef.current?.contains(target))
      ) {
        // Scrolled inside the context menu or playlist submenu -> Do not close
        return;
      }
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    if (menu) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('scroll', handleScroll, true);
      document.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('scroll', handleScroll, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, onClose]);

  // Calculate smart initial and refined position
  React.useLayoutEffect(() => {
    if (!menu) return;

    const isMulti = selectedCount > 1 && Boolean(menu?.track && selectedTracks.some(t => (t.id && t.id === menu.track?.id) || (t.t === menu.track?.t && t.a === menu.track?.a)));

    const estimatedHeight =
      menu.type === 'track'
        ? (isMulti ? 420 : 500)
        : menu.type === 'album'
          ? 260
          : menu.type === 'artist'
            ? 220
            : 180;

    const initialX = Math.max(padding, Math.min(menu.x, window.innerWidth - menuWidth - padding));
    let initialY = menu.y;
    let originY = 'top';

    // If initial estimate overflows bottom viewport
    if (menu.y + estimatedHeight > window.innerHeight - padding) {
      if (menu.y - estimatedHeight >= padding) {
        // Fits above the click location
        initialY = menu.y - estimatedHeight;
        originY = 'bottom';
      } else {
        // Clamp to bottom with margin
        initialY = Math.max(padding, window.innerHeight - estimatedHeight - padding);
        originY = menu.y > window.innerHeight / 2 ? 'bottom' : 'top';
      }
    }

    const originX = language === 'ar' ? 'right' : (initialX < menu.x ? 'right' : 'left');

    setCoords({
      x: initialX,
      y: initialY,
      origin: `${originY} ${originX}`
    });

    // Refine with exact measured DOM dimensions if already mounted
    if (menuRef.current) {
      const rect = menuRef.current.getBoundingClientRect();
      const actualHeight = rect.height;
      const actualWidth = rect.width || menuWidth;

      const refinedX = Math.max(padding, Math.min(menu.x, window.innerWidth - actualWidth - padding));
      let refinedY = menu.y;
      let refOriginY = 'top';

      if (menu.y + actualHeight > window.innerHeight - padding) {
        if (menu.y - actualHeight >= padding) {
          refinedY = menu.y - actualHeight;
          refOriginY = 'bottom';
        } else {
          refinedY = Math.max(padding, window.innerHeight - actualHeight - padding);
          refOriginY = menu.y > window.innerHeight / 2 ? 'bottom' : 'top';
        }
      }

      const refOriginX = language === 'ar' ? 'right' : (refinedX < menu.x ? 'right' : 'left');

      setCoords({
        x: refinedX,
        y: refinedY,
        origin: `${refOriginY} ${refOriginX}`
      });
    }
  }, [menu, selectedCount, language, menuWidth]);

  const isMulti = Boolean(
    selectedCount > 1 &&
    menu?.track &&
    selectedTracks.some((t) => (t.id && t.id === menu.track?.id) || (t.t === menu.track?.t && t.a === menu.track?.a))
  );




  // Playlists eligible as track targets — folders hold no audible tracks.
  const trackTargetPlaylists = React.useMemo(() => (playlists || []).filter((p) => !p.isFolder), [playlists]);
  // Remove-from-playlist context: explicit menu payload wins, else fall back to
  // the currently open playlist view.


  return createPortal(
    <ContextMenuContext.Provider
      value={{
        open: Boolean(menu),
        onOpenChange: (isOpen) => {
          if (!isOpen) onClose();
        },
        position: { x: coords.x, y: coords.y },
        setPosition: () => { },
      }}
    >
      <AnimatePresence>
        {menu && (
          <motion.div
            key={`app-context-menu-${menu.x}-${menu.y}`}
            ref={menuRef}
            data-context-menu-content
            role="menu"
            onKeyDown={handleMenuKeyDown}
            initial={{ opacity: 0, scale: 0.94, y: coords.origin.startsWith('bottom') ? 6 : -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: coords.origin.startsWith('bottom') ? 6 : -6 }}
            transition={popoverTransition}
            className="fixed z-menu w-72 max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] overflow-y-auto custom-scrollbar ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl ak-frame-border text-sm select-none bg-surface-prompt/95 border-line text-ink shadow-popover [&_[role=menuitem]]:py-2.5 [&_[role=menuitem]]:text-sm"
            style={{
              top: `${coords.y}px`,
              left: `${coords.x}px`,
              transformOrigin: coords.origin,
            }}
          >
            {copiedMessage ? (
              <div className="p-3 text-center font-medium text-link flex items-center justify-center gap-2">
                <SFSymbol name="checkmark.circle.fill" className="w-4 h-4 text-success" />
                <span>{language === 'ar' ? 'تم النسخ' : 'Copied'}</span>
              </div>
            ) : menu.type === 'track' && menu.track ? (
              <TrackMenu menu={menu} onClose={onClose} showPlaylistsSubmenu={showPlaylistsSubmenu} setShowPlaylistsSubmenu={setShowPlaylistsSubmenu} scheduleSubmenuClose={scheduleSubmenuClose} handleSubmenuEnter={handleSubmenuEnter} handleSubmenuLeave={handleSubmenuLeave} isMulti={isMulti} setCopiedMessage={setCopiedMessage} />
            ) : menu.type === 'playlist' && menu.playlist ? (
              <PlaylistMenu menu={menu} onClose={onClose} folderSubmenuOpen={showFolderSubmenu} openFolderSubmenu={openFolderSubmenu} closeFolderSubmenuSoon={closeFolderSubmenuSoon} />
            ) : menu.type === 'mix' && menu.mix ? (
              <div className="space-y-0.5">
                <div className="px-2.5 py-1.5 border-b border-line mb-1 font-semibold truncate text-ink">{menu.mix.title}</div>
                <ContextMenuItem icon={<SFSymbol name="play.fill" className="w-4 h-4 text-ink-muted" />}
                  onSelect={() => { openMix(menu.mix!); onClose(); }}>
                  {language === 'ar' ? 'فتح الميكس' : 'Open Mix'}
                </ContextMenuItem>
                <ContextMenuItem icon={<SFSymbol name="text.badge.plus" className="w-4 h-4 text-ink-muted" />}
                  disabled={menu.mix.tracks.length === 0}
                  onSelect={() => { addTracksToQueue(menu.mix!.tracks); onClose(); }}>
                  {language === 'ar' ? 'إضافة إلى قائمة الانتظار' : 'Add to Queue'}
                </ContextMenuItem>
              </div>
            ) : menu.type === 'album' && menu.album ? (
              <AlbumMenu menu={menu} onClose={onClose} setCopiedMessage={setCopiedMessage} />
            ) : menu.type === 'artist' && menu.artist ? (
              <ArtistMenu menu={menu} onClose={onClose} setCopiedMessage={setCopiedMessage} />
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {menu?.type === 'playlist' && menu.playlist && showFolderSubmenu && folderCoords && (
          <motion.div ref={folderSubmenuRef} role="menu" aria-label={language === 'ar' ? 'نقل إلى مجلد' : 'Move to Folder'}
            initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }}
            transition={popoverTransition}
            className="fixed z-submenu w-72 max-w-[calc(100vw-16px)] max-h-72 overflow-y-auto custom-scrollbar ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl bg-surface-prompt/95 text-ink space-y-0.5 text-xs select-none ak-frame-border border-line"
            style={{ left: folderCoords.x, top: folderCoords.y }}
            onMouseEnter={() => { if (folderTimerRef.current) clearTimeout(folderTimerRef.current); }}
            onMouseLeave={closeFolderSubmenuSoon}>
            {(menu.selectedPlaylists || [menu.playlist]).some((p) => p.folderId) && (
              <button type="button" role="menuitem" className="w-full text-start px-2.5 py-2 rounded-xl hover:bg-surface-hover text-ink cursor-pointer"
                onClick={() => { (menu.selectedPlaylists || [menu.playlist!]).filter((p) => !p.isFolder && p.folderId).forEach((p) => movePlaylistToFolder(p.id, null)); onClose(); }}>
                {language === 'ar' ? 'إخراج من المجلد' : 'Remove from Folder'}
              </button>
            )}
            {playlists.filter((p) => p.isFolder && !(menu.selectedPlaylists || [menu.playlist!]).some((selected) => selected.id === p.id)).map((folder) => (
              <button key={folder.id} type="button" role="menuitem" className="w-full text-start px-2.5 py-2 rounded-xl hover:bg-surface-hover text-ink cursor-pointer truncate"
                onClick={() => { (menu.selectedPlaylists || [menu.playlist!]).filter((p) => !p.isFolder).forEach((p) => movePlaylistToFolder(p.id, folder.id)); onClose(); }}>
                <SFSymbol name="folder.fill" className="inline w-3.5 h-3.5 me-2 text-ink-muted" />{language === 'ar' && folder.titleAr ? folder.titleAr : folder.title}
              </button>
            ))}
            <button type="button" role="menuitem" className="w-full text-start px-2.5 py-2 rounded-xl hover:bg-surface-hover text-primary cursor-pointer border-t border-line"
              onClick={() => { const targets = (menu.selectedPlaylists || [menu.playlist!]).filter((p) => !p.isFolder); onClose(); void promptFolderName(requestConfirm, language).then((name) => { if (name) { const id = createPlaylistFolder(name, name); targets.forEach((p) => movePlaylistToFolder(p.id, id)); } }); }}>
              <SFSymbol name="plus" className="inline w-3.5 h-3.5 me-2" />{language === 'ar' ? 'مجلد جديد...' : 'New Folder...'}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Global Add to Playlist Submenu Overlay (Portal Level to prevent overflow clipping) */}
      <AnimatePresence>
        {menu && showPlaylistsSubmenu && submenuCoords && (
          <motion.div
            key="playlists-floating-submenu"
            ref={submenuRef}
            initial={{ opacity: 0, scale: 0.94, x: language === 'ar' ? 4 : -4 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.94, x: language === 'ar' ? 4 : -4 }}
            transition={popoverTransition}
            className={cn(
              "fixed z-submenu w-72 max-w-[calc(100vw-16px)] max-h-72 overflow-y-auto custom-scrollbar ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl bg-surface-prompt/95 text-ink space-y-0.5 shadow-[0_20px_50px_rgba(0,0,0,0.7)] text-xs select-none ak-frame-border border-line",
              language === 'ar' ? "before:absolute before:-right-3 before:top-0 before:bottom-0 before:w-4" : "before:absolute before:-left-3 before:top-0 before:bottom-0 before:w-4"
            )}
            style={{
              top: `${submenuCoords.y}px`,
              left: `${submenuCoords.x}px`,
            }}
            onMouseEnter={handleSubmenuEnter}
            onMouseLeave={handleSubmenuLeave}
          >
            {/* Option 1: Create New Playlist */}
            <button
              type="button"
              onClick={() => {
                const tracksToAdd = isMulti ? selectedTracks : (menu.track ? [menu.track] : []);
                openCreatePlaylistModal?.({ initialTracks: tracksToAdd });
                onClose();
              }}
              className="w-full text-start px-2.5 py-2 rounded-xl hover:bg-surface-hover text-primary hover:text-primary flex items-center gap-2 text-xs font-semibold cursor-pointer transition-colors border-b border-line mb-1"
            >
              <SFSymbol name="plus" className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{language === 'ar' ? 'قائمة تشغيل جديدة...' : 'New Playlist...'}</span>
            </button>

            {/* Existing Playlists (folders excluded — they hold no tracks) */}
            {trackTargetPlaylists.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-xs text-ink-muted">
                {language === 'ar' ? 'لا توجد قوائم تشغيل' : 'No playlists yet'}
              </div>
            ) : (
              trackTargetPlaylists.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => {
                    if (isMulti) {
                      addTracksToPlaylist(pl.id, selectedTracks);
                      clearSelection();
                    } else if (menu.track) {
                      addTrackToPlaylist(pl.id, menu.track);
                    }
                    onClose();
                  }}
                  className="w-full text-start px-2.5 py-1.5 rounded-xl hover:bg-surface-hover text-ink hover:text-ink flex items-center gap-2 text-xs cursor-pointer transition-colors"
                >
                  <div className="w-5 h-5 rounded overflow-hidden bg-surface-active shrink-0 flex items-center justify-center border border-line">
                    {pl.coverUrl ? (
                      <Art src={pl.coverUrl} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <SFSymbol name="music.note" className="w-2.5 h-2.5 text-ink-muted" />
                    )}
                  </div>
                  <span className="truncate flex-1 min-w-0">
                    {language === 'ar' && pl.titleAr ? pl.titleAr : pl.title}
                  </span>
                </button>
              ))
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </ContextMenuContext.Provider>,
    document.body
  );
};

// ============================================================================
// Compound Component Export
// ============================================================================

type ContextMenuComponent = typeof ContextMenuRoot & {
  Trigger: typeof ContextMenuTrigger;
  Content: typeof ContextMenuContent;
  Item: typeof ContextMenuItem;
  Label: typeof ContextMenuLabel;
  Separator: typeof ContextMenuSeparator;
  Shortcut: typeof ContextMenuShortcut;
  AppMenu: typeof AppContextMenu;
};

export const ContextMenu = ContextMenuRoot as ContextMenuComponent;
ContextMenu.Trigger = ContextMenuTrigger;
ContextMenu.Content = ContextMenuContent;
ContextMenu.Item = ContextMenuItem;
ContextMenu.Label = ContextMenuLabel;
ContextMenu.Separator = ContextMenuSeparator;
ContextMenu.Shortcut = ContextMenuShortcut;
ContextMenu.AppMenu = AppContextMenu;

export default ContextMenu;
