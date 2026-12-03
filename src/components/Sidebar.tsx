import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sidebar as DarwinSidebar } from '@pikoloo/darwin-ui';
import { SFSymbol, type SFSymbolName } from './icons/SFSymbol';
import { usePlayerStatic } from '../context/PlayerContext';
import { useUser } from '../context/UserContext';
import { getPinnedPlaylistIds, sortPinnedFirst } from '../utils/playlistStorage';
import { createLogger } from '../utils/logger';
import { prefetchViewChunk } from './main-view/chunkPrefetch';

import { promptFolderName } from './ui/folderPrompt';

const log = createLogger('Sidebar');
const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 420;
const DEFAULT_SIDEBAR_WIDTH = 200;
const SIDEBAR_WIDTH_KEY = 'sadda_sidebar_width';

type SidebarEntry = {
  label: string;
  onClick: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  /** Navigation rows have no context menu; folders/playlists reopen it. */
  kind: 'nav' | 'folder' | 'playlist';
  playlistId?: string;
};

/**
 * Original Sadda SF-Symbol glyphs, adapted to Darwin's `icon` slot
 * (`ComponentType<{ className?: string }>`). Darwin's own `className`
 * (sizing + zinc/white item colors, white on active) is passed straight
 * through, so the glyphs wear the current Darwin style — no color
 * overrides.
 */
const makeSfIcon = (name: SFSymbolName) => {
  const Icon = ({ className }: { className?: string }) => (
    <SFSymbol name={name} className={className} />
  );
  Icon.displayName = `SaddaSfIcon(${name})`;
  return Icon;
};

const IconHome = makeSfIcon('house.fill');
const IconNew = makeSfIcon('star.square.fill');
const IconRadio = makeSfIcon('dot.radiowaves.left.and.right');
const IconPodcasts = makeSfIcon('mic.fill');
const IconLibrary = makeSfIcon('square.stack.fill');
const IconFavoriteSongs = makeSfIcon('liked-songs-star');
const IconArtists = makeSfIcon('star.fill');
const IconSongs = makeSfIcon('music.note');
const IconGenres = makeSfIcon('square.grid.3x3');
const IconSubsonic = makeSfIcon('cloud.fill');
const IconNewPlaylist = makeSfIcon('text.badge.plus');
const IconNewFolder = ({ className }: { className?: string }) => (
  <SFSymbol name="folder.badge.plus" className={`${className || ''} size-5!`} />
);
const IconCompilations = makeSfIcon('folder.badge.person.crop');
const IconFolderClosed = makeSfIcon('folder.fill');
const IconFolderOpen = makeSfIcon('folder');
const IconPlaylist = makeSfIcon('music.note.list');
const IconSettings = makeSfIcon('gear');

/**
 * Darwin UI Sidebar — https://darwin-ui.mandalsuraj.com/docs/components/sidebar
 *
 * Darwin's `Sidebar` (`items` + `activeItem` + `onLogout`, controlled
 * `collapsed`, `collapsible`, `glass`) wearing the original Sadda
 * SF-Symbol glyphs in Darwin's stock item colors. App routes (main nav,
 * library pages, folders + playlists) are flattened onto Darwin's
 * `items` API so no view becomes unreachable. Darwin reserves the exact
 * label `"Settings"` for the bottom section, so that label stays English
 * in every locale.
 *
 * Darwin item buttons expose only `onClick`, so right-click is restored
 * via delegation: the wrapper maps the right-clicked button back to its
 * row (by position, so it works collapsed, expanded, and in the mobile
 * drawer) and reopens the playlist/folder context menu.
 */
export const Sidebar: React.FC = () => {
  const {
    currentView,
    setCurrentView,
    language,
    isSidebarCollapsed,
    toggleSidebar,
    playlists,
    activePlaylistId,
    openPlaylist,
    openCreatePlaylistModal,
    createPlaylistFolder,
    collapsedFolderIds,
    toggleFolderCollapse,
    openContextMenu,
    requestConfirm,
    deletePlaylist,
    deletePlaylistFolder,
  } = usePlayerStatic();
  const { signOut, startSignIn, cloudAvailable, user: sidebarUser } = useUser();

  const isRtl = language === 'ar';
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_SIDEBAR_WIDTH && saved <= MAX_SIDEBAR_WIDTH) return saved;
    } catch { /* Storage may be unavailable. */ }
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const [isResizing, setIsResizing] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const [editorPosition, setEditorPosition] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!isResizing) return;
    const onMove = (event: PointerEvent) => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return;
      const next = isRtl ? rect.right - event.clientX : event.clientX - rect.left;
      setWidth(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, next)));
    };
    const onUp = () => setIsResizing(false);
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isResizing, isRtl]);

  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width)); } catch { /* Storage may be unavailable. */ }
  }, [width]);

  // Multi-selection (hold Control / Command and click rows to toggle).
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState<string[]>([]);

  // Subsonic entry is opt-in (Settings → Search & Streaming Catalogs).
  const readSubsonicPref = () => {
    try {
      return localStorage.getItem('sadda_library_show_subsonic') === 'true';
    } catch {
      return false;
    }
  };
  const [showSubsonic, setShowSubsonic] = useState<boolean>(readSubsonicPref);
  const readPodcastsPref = () => {
    try { return localStorage.getItem('sadda_show_podcasts') === 'true'; } catch { return false; }
  };
  const [showPodcasts, setShowPodcasts] = useState<boolean>(readPodcastsPref);
  useEffect(() => {
    const sync = () => {
      setShowSubsonic(readSubsonicPref());
      setShowPodcasts(readPodcastsPref());
    };
    window.addEventListener('sadda-library-prefs-changed', sync);
    return () => window.removeEventListener('sadda-library-prefs-changed', sync);
  }, []);

  // Respect the library-page visibility prefs the old sidebar wrote, so
  // hidden pages stay hidden after the swap (no Darwin-native toggle UI).
  const [visiblePages, setVisiblePages] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem('sadda_library_visible_pages');
      if (saved) return JSON.parse(saved);
    } catch {
      /* fallback below */
    }
    return {};
  });
  useEffect(() => {
    const sync = () => {
      try {
        const saved = localStorage.getItem('sadda_library_visible_pages');
        setVisiblePages(saved ? JSON.parse(saved) : {});
      } catch {
        setVisiblePages({});
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const isPageVisible = (key: string) => visiblePages[key] ?? (key !== 'genres');

  const setPageVisible = (key: string, enabled: boolean) => {
    if (key === 'podcasts') {
      try { localStorage.setItem('sadda_show_podcasts', String(enabled)); } catch { /* noop */ }
      setShowPodcasts(enabled);
    } else if (key === 'subsonic') {
      try { localStorage.setItem('sadda_library_show_subsonic', String(enabled)); } catch { /* noop */ }
      setShowSubsonic(enabled);
    } else {
      const next = { ...visiblePages, [key]: enabled };
      setVisiblePages(next);
      try { localStorage.setItem('sadda_library_visible_pages', JSON.stringify(next)); } catch { /* noop */ }
    }
    window.dispatchEvent(new Event('sadda-library-prefs-changed'));
  };

  useEffect(() => {
    if (!editorPosition) return;
    const dismiss = (e: MouseEvent) => {
      if (!editorRef.current?.contains(e.target as Node)) setEditorPosition(null);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setEditorPosition(null); };
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [editorPosition]);

  const pinnedIds = useMemo(
    () => getPinnedPlaylistIds(sidebarUser?.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sidebarUser?.id, playlists],
  );

  const go = (view: typeof currentView, prefetch?: string) => () => {
    log.debug('Navigate', { view });
    if (prefetch) prefetchViewChunk(prefetch as never);
    setCurrentView(view);
  };

  // Folder/playlist rows in sidebar order (for Shift+click ranges) and the
  // last row Ctrl/Shift-clicked, which anchors the next range.
  const selectableOrderRef = useRef<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);

  const toggleSelectedId = (id: string) => {
    selectionAnchorRef.current = id;
    setSelectedPlaylistIds((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
    );
  };

  const selectRangeTo = (id: string) => {
    const order = selectableOrderRef.current;
    const anchor = selectionAnchorRef.current;
    const a = anchor ? order.indexOf(anchor) : -1;
    const b = order.indexOf(id);
    if (a < 0 || b < 0) {
      toggleSelectedId(id);
      return;
    }
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    setSelectedPlaylistIds((prev) => Array.from(new Set([...prev, ...range])));
  };

  /** Returns true when the click was a selection gesture (Ctrl/Cmd/Shift). */
  const handleSelectionClick = (id: string, e?: React.MouseEvent): boolean => {
    if (!e || !(e.ctrlKey || e.metaKey || e.shiftKey)) return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) selectRangeTo(id);
    else toggleSelectedId(id);
    return true;
  };

  // "Select" from a single folder/playlist context menu starts a selection.
  useEffect(() => {
    const onSelect = (ev: Event) => {
      const id = (ev as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      selectionAnchorRef.current = id;
      setSelectedPlaylistIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    };
    window.addEventListener('sadda-sidebar-select', onSelect);
    return () => window.removeEventListener('sadda-sidebar-select', onSelect);
  }, []);

  // NOTE: Darwin passes the click event through on desktop (its mobile
  // drawer invokes onClick with no args) — ctrl/cmd is desktop-only anyway.
  const handlePlaylistRowClick = (id: string) => (e?: React.MouseEvent) => {
    if (handleSelectionClick(id, e)) return;
    if (selectedPlaylistIds.length > 0) {
      toggleSelectedId(id);
      return;
    }
    setSelectedPlaylistIds([]);
    openPlaylist(id);
  };

  const handleFolderRowClick = (id: string) => (e?: React.MouseEvent) => {
    if (handleSelectionClick(id, e)) return;
    if (selectedPlaylistIds.length > 0) {
      toggleSelectedId(id);
      return;
    }
    setSelectedPlaylistIds([]);
    toggleFolderCollapse(id);
  };

  // Count only rows that still exist, so deleting via the bulk menu
  // auto-dismisses the bar instead of stranding a stale count.
  const selectedCount = useMemo(
    () => selectedPlaylistIds.filter((id) => playlists.some((p) => p.id === id)).length,
    [selectedPlaylistIds, playlists]
  );

  const entries: SidebarEntry[] = useMemo(() => {
    const list: SidebarEntry[] = [
      { label: isRtl ? 'الرئيسية' : 'Home', icon: IconHome, onClick: go('home'), kind: 'nav' },
    ];
    if (isPageVisible('new')) list.push({ label: isRtl ? 'جديد' : 'New', icon: IconNew, onClick: go('new'), kind: 'nav' });
    if (isPageVisible('radio')) list.push({ label: isRtl ? 'الراديو' : 'Radio', icon: IconRadio, onClick: go('stations'), kind: 'nav' });
    if (showPodcasts) list.push({ label: isRtl ? 'البودكاست' : 'Podcasts', icon: IconPodcasts, onClick: go('podcasts'), kind: 'nav' });
    if (isPageVisible('library')) list.push({ label: isRtl ? 'المكتبة' : 'Library', icon: IconLibrary, onClick: go('library', 'library'), kind: 'nav' });

    if (isPageVisible('liked_songs')) {
      list.push({
        label: isRtl ? 'الأغاني المفضلة' : 'Favorite songs',
        icon: IconFavoriteSongs,
        onClick: () => {
          log.debug('Open Favorite Songs');
          openPlaylist('liked_songs');
        },
        kind: 'nav',
      });
    }
    if (isPageVisible('artists'))
      list.push({ label: isRtl ? 'الفنانون' : 'Artists', icon: IconArtists, onClick: go('favorite-artists'), kind: 'nav' });
    if (isPageVisible('songs'))
      list.push({ label: isRtl ? 'الأغاني' : 'Songs', icon: IconSongs, onClick: go('songs', 'songs'), kind: 'nav' });
    list.push({ label: isRtl ? '\u062a\u0635\u0641\u062d' : 'Browse', icon: IconGenres, onClick: go('browse'), kind: 'nav' });
    if (isPageVisible('genres'))
      list.push({ label: isRtl ? 'الأنواع' : 'Genres', icon: IconGenres, onClick: go('genres'), kind: 'nav' });
    if (showSubsonic)
      list.push({ label: isRtl ? 'سوبسونيك' : 'Subsonic', icon: IconSubsonic, onClick: go('subsonic'), kind: 'nav' });

    // Fast-create actions (the old sidebar's "+" menu). Creation also stays
    // in the Library header, but the sidebar keeps its own shortcuts.
    list.push({
      label: isRtl ? 'قائمة تشغيل جديدة' : 'New playlist',
      icon: IconNewPlaylist,
      onClick: () => openCreatePlaylistModal?.(),
      kind: 'nav',
    });
    list.push({
      label: isRtl ? 'مجلد جديد' : 'New folder',
      icon: IconNewFolder,
      onClick: () => {
        void promptFolderName(requestConfirm, language).then((name) => {
          if (name) createPlaylistFolder(name, name);
        });
      },
      kind: 'nav',
    });

    // Folders (tap toggles) + their children, then root-level playlists.
    // Flattened because Darwin's `items` API is a single-level list.
    const folders = playlists.filter((p) => p.isFolder);
    for (const folder of folders) {
      const title = isRtl && folder.titleAr ? folder.titleAr : folder.title;
      const collapsed = collapsedFolderIds.includes(folder.id);
      const folderIcon = folder.title.trim().toLowerCase() === 'compilations'
        ? IconCompilations
        : collapsed ? IconFolderClosed : IconFolderOpen;
      list.push({
        label: title,
        icon: folderIcon,
        onClick: handleFolderRowClick(folder.id),
        kind: 'folder',
        playlistId: folder.id,
      });
      if (!collapsed) {
        const children = sortPinnedFirst(
          playlists.filter((p) => !p.isFolder && p.folderId === folder.id),
          pinnedIds,
        );
        for (const pl of children) {
          const plTitle = isRtl && pl.titleAr ? pl.titleAr : pl.title;
          list.push({
            label: plTitle,
            icon: IconPlaylist,
            onClick: handlePlaylistRowClick(pl.id),
            kind: 'playlist',
            playlistId: pl.id,
          });
        }
      }
    }

    const roots = sortPinnedFirst(
      playlists.filter(
        (pl) => !pl.isFolder && pl.id !== 'liked_songs' && pl.id !== 'downloaded_tracks' && !pl.folderId,
      ),
      pinnedIds,
    );
    for (const pl of roots) {
      const title = isRtl && pl.titleAr ? pl.titleAr : pl.title;
      list.push({ label: title, icon: IconPlaylist, onClick: handlePlaylistRowClick(pl.id), kind: 'playlist', playlistId: pl.id });
    }

    // NOTE: Darwin renders the item labeled exactly "Settings" in the
    // bottom section (above Logout) — keep this label untranslated.
    list.push({ label: 'Settings', icon: IconSettings, onClick: go('settings', 'settings'), kind: 'nav' });

    selectableOrderRef.current = list
      .filter((e) => (e.kind === 'folder' || e.kind === 'playlist') && e.playlistId)
      .map((e) => e.playlistId as string);
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isRtl,
    showSubsonic,
    showPodcasts,
    visiblePages,
    playlists,
    collapsedFolderIds,
    pinnedIds,
    currentView,
    activePlaylistId,
    selectedPlaylistIds,
  ]);

  const menuRows = useMemo(() => entries.filter((e) => e.label !== 'Settings'), [entries]);

  // Darwin exposes no selected-row prop. Mark its rendered buttons so the
  // current selection is visible in both expanded and collapsed layouts.
  useEffect(() => {
    const lists = wrapperRef.current?.querySelectorAll('div.space-y-1');
    lists?.forEach((list) => {
      if (list.closest('div.mt-auto')) return;
      Array.from(list.children).forEach((row, index) => {
        const button = row.matches('button') ? row : row.querySelector('button');
        const id = menuRows[index]?.playlistId;
        button?.toggleAttribute('data-sidebar-selected', Boolean(id && selectedPlaylistIds.includes(id)));
      });
    });
  }, [menuRows, selectedPlaylistIds]);

  // Rows rendered in Darwin's scrollable item lists (top section + mobile
  // drawer), in order. Bottom-section buttons (collapse toggle, Settings,
  // Logout) are excluded — they never had a context menu.
  const handleWrapperContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest?.('button');
    if (!btn || !wrapperRef.current?.contains(btn)) return;
    // Bottom chrome (collapse toggle / Settings / Logout): no menu.
    if (btn.closest('div.mt-auto')) return;
    const listEl = btn.closest('div.space-y-1');
    if (!listEl) return;
    // Expanded rows are direct <button> children; collapsed rows are each
    // wrapped in Darwin's tooltip anchor <div>. Resolve the row element
    // either way so right-click works in both modes.
    const rowEl = btn.parentElement === listEl ? btn : btn.closest('div.space-y-1 > *');
    const siblings = Array.from(listEl.children);
    const row = rowEl ? menuRows[siblings.indexOf(rowEl)] : undefined;
    if (!row || (row.kind !== 'folder' && row.kind !== 'playlist') || !row.playlistId) return;
    const item = playlists.find((p) => p.id === row.playlistId);
    if (!item) return;
    // Right-click opens the menu without changing selection. Show bulk
    // actions only when the clicked row is already part of a selection.
    const selectedList = selectedPlaylistIds.includes(row.playlistId)
      ? playlists.filter((p) => selectedPlaylistIds.includes(p.id))
      : [];
    openContextMenu(e, 'playlist', item, selectedList.length > 1 ? selectedList : undefined);
  };

  /** Deletes every selected folder/playlist with a single confirm (none for empty folders). */
  const deleteSelected = () => {
    const items = playlists.filter(
      (p) => selectedPlaylistIds.includes(p.id) && p.id !== 'liked_songs' && p.id !== 'downloaded_tracks',
    );
    if (items.length === 0) return;
    const run = () => {
      for (const p of items) {
        if (p.isFolder) deletePlaylistFolder(p.id, true);
        else deletePlaylist(p.id, true);
      }
      setSelectedPlaylistIds([]);
      log.info('Bulk delete', { count: items.length });
    };
    const folders = items.filter((p) => p.isFolder);
    const lists = items.length - folders.length;
    const onlyEmptyFolders = lists === 0 && folders.every((f) => !playlists.some((p) => p.folderId === f.id));
    if (onlyEmptyFolders) {
      run();
      return;
    }
    const parts: string[] = [];
    if (lists > 0) parts.push(isRtl ? `${lists} قائمة` : `${lists} playlist${lists > 1 ? 's' : ''}`);
    if (folders.length > 0) parts.push(isRtl ? `${folders.length} مجلد` : `${folders.length} folder${folders.length > 1 ? 's' : ''}`);
    void requestConfirm({
      title: isRtl ? 'حذف العناصر المحددة' : 'Delete selected',
      message: isRtl
        ? `حذف ${parts.join(' و ')}؟ القوائم داخل المجلدات المحذوفة غير المحددة ستُنقل للخارج.`
        : `Delete ${parts.join(' and ')}? Unselected playlists inside deleted folders are moved out.`,
      confirmLabel: isRtl ? 'حذف' : 'Delete',
      danger: true,
    }).then((ok) => {
      if (ok) run();
    });
  };

  // Must equal one of `items` labels for Darwin's highlight to land.
  const activeItem: string = useMemo(() => {
    if (currentView === 'playlist' && activePlaylistId) {
      const pl = playlists.find((p) => p.id === activePlaylistId);
      if (pl) {
        if (pl.id === 'liked_songs') return isRtl ? 'الأغاني المفضلة' : 'Favorite songs';
        return isRtl && pl.titleAr ? pl.titleAr : pl.title;
      }
    }
    if (currentView.startsWith('browse')) return isRtl ? '\u062a\u0635\u0641\u062d' : 'Browse';
    switch (currentView) {
      case 'search':
        return isRtl ? 'بحث' : 'Search';
      case 'home':
        return isRtl ? 'الرئيسية' : 'Home';
      case 'new':
        return isRtl ? 'جديد' : 'New';
      case 'stations':
        return isRtl ? 'الراديو' : 'Radio';
      case 'podcasts':
        return isRtl ? 'البودكاست' : 'Podcasts';
      case 'library':
        return isRtl ? 'المكتبة' : 'Library';
      case 'favorite-artists':
        return isRtl ? 'الفنانون' : 'Artists';
      case 'songs':
        return isRtl ? 'الأغاني' : 'Songs';
      case 'genres':
        return isRtl ? 'الأنواع' : 'Genres';
      case 'subsonic':
        return isRtl ? 'سوبسونيك' : 'Subsonic';
      case 'settings':
        return 'Settings';
      default:
        return isRtl ? 'الرئيسية' : 'Home';
    }
  }, [currentView, activePlaylistId, playlists, isRtl]);

  const editorPages = [
    { key: 'new', label: isRtl ? 'جديد' : 'New' },
    { key: 'radio', label: isRtl ? 'الراديو' : 'Radio' },
    { key: 'podcasts', label: isRtl ? 'البودكاست' : 'Podcasts' },
    { key: 'library', label: isRtl ? 'المكتبة' : 'Library' },
    { key: 'liked_songs', label: isRtl ? 'الأغاني المفضلة' : 'Favorite songs' },
    { key: 'artists', label: isRtl ? 'الفنانون' : 'Artists' },
    { key: 'songs', label: isRtl ? 'الأغاني' : 'Songs' },
    { key: 'genres', label: isRtl ? 'الأنواع' : 'Genres' },
    { key: 'subsonic', label: 'Subsonic' },
  ];
  const pageEnabled = (key: string) => key === 'podcasts' ? showPodcasts : key === 'subsonic' ? showSubsonic : isPageVisible(key);

  const handleBlankSidebarContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input') || !wrapperRef.current?.firstElementChild?.contains(target)) return;
    e.preventDefault();
    e.stopPropagation();
    setEditorPosition({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 300)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 440)),
    });
  };

  return (
    <>
    <div
      ref={wrapperRef}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('button, a, input')) handleWrapperContextMenu(e);
        else handleBlankSidebarContextMenu(e);
      }}
      className="sadda-darwin-sidebar relative h-full min-h-0 shrink-0 flex flex-col"
      data-resizable={!isSidebarCollapsed}
      data-resizing={isResizing}
      style={{ '--sadda-sidebar-width': `${width}px` } as React.CSSProperties}
    >
      <div className="flex-1 min-h-0 flex">
        <DarwinSidebar
          items={entries}
          activeItem={activeItem}
          onLogout={() => {
            // Guests have nothing to sign out of: offer sign-in when the
            // cloud exists, otherwise just open Settings.
            if (sidebarUser.guest) {
              if (cloudAvailable) startSignIn();
              else setCurrentView('settings');
              return;
            }
            void signOut();
          }}
          collapsed={isSidebarCollapsed}
          onCollapsedChange={(next) => {
            if (next !== isSidebarCollapsed) toggleSidebar();
          }}
          collapsible
          glass
        />
      </div>
      {!isSidebarCollapsed && (
        <div
          role="separator"
          aria-label={isRtl ? 'تغيير عرض الشريط الجانبي' : 'Resize sidebar'}
          aria-orientation="vertical"
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            setIsResizing(true);
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 20 : 10;
            const direction = isRtl ? -1 : 1;
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              const delta = (event.key === 'ArrowRight' ? direction : -direction) * step;
              setWidth((current) => Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, current + delta)));
            } else if (event.key === 'Home' || event.key === 'End') {
              event.preventDefault();
              setWidth(event.key === 'Home' ? MIN_SIDEBAR_WIDTH : MAX_SIDEBAR_WIDTH);
            }
          }}
          className={`absolute top-0 bottom-0 z-50 hidden w-3 cursor-col-resize touch-none md:flex items-center justify-center group focus-visible:outline-none ${isRtl ? '-left-1.5' : '-right-1.5'}`}
          title={isRtl ? 'اسحب لتغيير عرض الشريط الجانبي' : 'Drag to resize sidebar'}
        >
          <div className="h-12 w-1 rounded-full bg-[var(--line,rgba(255,255,255,0.22))] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
        </div>
      )}
      {/* Ctrl/Cmd selection has no per-row highlight inside Darwin's
          list, so the count + clear affordance lives here. */}
      {selectedCount > 0 && (
        <div className="mx-2 mb-2 flex items-center gap-1.5 rounded-xl border border-tint-strong bg-tint px-2.5 py-1.5 backdrop-blur-md">
          <span
            className="flex-1 truncate text-2xs font-semibold text-neutral-600 dark:text-neutral-300"
            title={isRtl ? `${selectedCount} محدد — Shift لتحديد نطاق` : `${selectedCount} selected — Shift+click selects a range`}
          >
            {isRtl ? `${selectedCount} محدد` : `${selectedCount} selected`}
          </span>
          <button
            type="button"
            onClick={() => {
              const all = selectableOrderRef.current;
              const allFolders = playlists.filter((p) => p.isFolder).map((p) => p.id);
              setSelectedPlaylistIds(Array.from(new Set([...all, ...allFolders])));
            }}
            aria-label={isRtl ? 'تحديد الكل' : 'Select all'}
            title={isRtl ? 'تحديد الكل' : 'Select all'}
            className="flex items-center justify-center ak-frame ak-frame-lg/1 text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors shrink-0"
          >
            <SFSymbol name="checkmark.circle.fill" className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={deleteSelected}
            aria-label={isRtl ? 'حذف المحدد' : 'Delete selected'}
            title={isRtl ? 'حذف المحدد' : 'Delete selected'}
            className="flex items-center justify-center ak-frame ak-frame-lg/1 text-neutral-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer transition-colors shrink-0"
          >
            <SFSymbol name="trash" className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSelectedPlaylistIds([])}
            aria-label={isRtl ? 'مسح التحديد' : 'Clear selection'}
            title={isRtl ? 'مسح التحديد' : 'Clear selection'}
            className="flex items-center justify-center ak-frame ak-frame-lg/1 text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors shrink-0"
          >
            <SFSymbol name="xmark" className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
    {editorPosition && createPortal(
      <div ref={editorRef} role="dialog" aria-label={isRtl ? 'تعديل القائمة الجانبية' : 'Edit sidebar pages'}
        dir={isRtl ? 'rtl' : 'ltr'}
        className="fixed z-[100] w-72 max-h-[min(430px,calc(100vh-16px))] overflow-y-auto ak-frame ak-frame-xl/2 ak-frame-border border-line bg-surface-prompt shadow-2xl text-ink"
        style={{ left: editorPosition.x, top: editorPosition.y }}>
        <div className="px-3 py-2 text-xs font-semibold text-ink-muted">{isRtl ? 'تعديل القائمة الجانبية' : 'Edit sidebar'}</div>
        {editorPages.map(({ key, label }) => (
          <button key={key} type="button" role="switch" aria-checked={pageEnabled(key)}
            onClick={() => setPageVisible(key, !pageEnabled(key))}
            className="flex w-full items-center justify-between gap-4 ak-frame ak-frame-lg/2 px-3 text-start text-sm hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <span>{label}</span>
            <span aria-hidden="true" className={`relative h-5 w-10 shrink-0 rounded-full transition-colors ${pageEnabled(key) ? 'bg-blue-500' : 'bg-ink-faint/30'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${pageEnabled(key) ? (isRtl ? 'left-0.5' : 'left-[22px]') : (isRtl ? 'left-[22px]' : 'left-0.5')}`} />
            </span>
          </button>
        ))}
      </div>, document.body
    )}
    </>
  );
};
