import { Art } from './common/Art';
import { AlbumPageSkeleton, ArtistPageSkeleton, BrowsePageSkeleton } from './common/Skeleton';
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';

import { motion, AnimatePresence } from 'framer-motion';

import { usePlayerClock, usePlayerStatic } from '../context/PlayerContext';
import type { Track as TrackType } from '../types';

import { useUser } from '../context/UserContext';

import { palette } from '../data';

import { Track, Playlist, ArtistTarget } from '../types';

import type { SharedPlaylistResult } from '../services/saddaCloud';

import { createLogger } from '../utils/logger';

import { SoundCloudTrackDetailsModal } from './SoundCloudTrackDetailsModal';

/** P1: lightweight placeholder while a split view chunk loads. */
/**
 * Chunk-loading fallback shaped like the view being opened, so the lazy
 * chunk, then the data skeleton, then the content all occupy the same
 * geometry (no layout jump between the three stages).
 */
const MainViewFallback: React.FC<{ view?: string }> = ({ view }) => {
  if (view === 'album' || view === 'playlist' || view === 'mix' || view === 'track') return <AlbumPageSkeleton />;
  if (view === 'artist') return <ArtistPageSkeleton />;
  return <BrowsePageSkeleton hero={view !== 'songs' && view !== 'profile'} />;
};

import { EditMetadataModal } from './modals/EditMetadataModal';

import { MultiSelectActionBar } from './MultiSelectActionBar';
import { ScrollContainerProvider } from './common/VirtualList';

import { TrackRow } from './TrackRow';

import { useSelectionActions } from '../context/SelectionContext';

import { looksLikePlatformId, isLegitArtist } from '../utils/artistFilter';

import { extractDominantColor, getCachedDominantColor, preloadDominantColors,  } from '../utils/colorExtractor';

/**
 * Retryable view chunks: recreated when the retry nonce bumps so a failed
 * chunk import is genuinely re-fetched (a static React.lazy would keep
 * re-throwing its cached rejection). Same specifiers as before, so Vite
 * still splits the identical chunks (mirrors chunkPrefetch.ts).
 */
function useViewComponents(nonce: number) {
  return useMemo(() => ({
    ProfilePage: React.lazy(() => import('./views/ProfilePage').then((m) => ({ default: m.ProfilePage }))),
    SettingsPage: React.lazy(() => import('./views/SettingsPage').then((m) => ({ default: m.SettingsPage }))),
    StationsPage: React.lazy(() => import('./views/StationsPage').then((m) => ({ default: m.StationsPage }))),
    FavoriteArtistsPage: React.lazy(() => import('./views/FavoriteArtistsPage').then((m) => ({ default: m.FavoriteArtistsPage }))),
    ArtistPage: React.lazy(() => import('./views/ArtistPage').then((m) => ({ default: m.ArtistPage }))),
    AlbumPage: React.lazy(() => import('./views/AlbumPage').then((m) => ({ default: m.AlbumPage }))),
    NewReleasesPage: React.lazy(() => import('./views/NewReleasesPage').then((m) => ({ default: m.NewReleasesPage }))),
    SongsPage: React.lazy(() => import('./views/SongsPage').then((m) => ({ default: m.SongsPage }))),
    BrowsePage: React.lazy(() => import('./views/BrowsePage').then(m => ({ default: m.BrowsePage }))),
    GenresPage: React.lazy(() => import('./views/GenresPage').then((m) => ({ default: m.GenresPage }))),
    SubsonicPage: React.lazy(() => import('./views/SubsonicPage').then((m) => ({ default: m.SubsonicPage }))),
    PodcastsPage: React.lazy(() => import('./views/PodcastsPage').then((m) => ({ default: m.PodcastsPage }))),
    TrackSinglePage: React.lazy(() => import('./views/TrackSinglePage').then((m) => ({ default: m.TrackSinglePage }))),
    SaddaPicksPage: React.lazy(() => import('./views/SaddaPicksPage').then((m) => ({ default: m.SaddaPicksPage }))),
    SearchView: React.lazy(() => import('./main-view/SearchView').then((m) => ({ default: m.SearchView }))),
    PlaylistDetailView: React.lazy(() => import('./main-view/PlaylistDetailView').then((m) => ({ default: m.PlaylistDetailView }))),
    LibraryView: React.lazy(() => import('./main-view/LibraryView').then((m) => ({ default: m.LibraryView }))),
    // `nonce` intentionally busts the memo so Retry re-fetches failed chunks.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }), [nonce]);
}
import { HomeSection } from './main-view/HomeSection';
import { useMainViewActions } from './main-view/viewHelpers';
import { ViewErrorBoundary } from './main-view/ViewErrorBoundary';
import { NotFoundView, PlaylistMissingView } from './main-view/NotFoundView';
import { prefetchViewChunk } from './main-view/chunkPrefetch';
import { NAV_VIEWS } from '../navigation/routes';
import { recommendationTrackId } from '../utils/identity';
const log = createLogger('MainView');

/**
 * Track objects stored directly in a playlist's legacy `tracks` array. Numeric
 * entries were indices into a track pool that no longer exists, so they are dropped.
 */
const legacyTrackObjects = (tracks: readonly unknown[]): Track[] =>
  tracks.filter((t): t is Track => typeof t !== 'number' && Boolean(t));

/**
 * Perf F5: the 1 Hz player clock is consumed ONLY by the SoundCloud details
 * modal. This leaf absorbs the tick so MainView (the whole view tree) no
 * longer re-renders every second.
 */
const SoundCloudModalWithClock: React.FC<{
  isOpen: boolean;
  track: TrackType | null;
  onClose: () => void;
  onSeek: (sec: number) => void;
  onPlayTrack: (tr: TrackType) => void;
  onOpenUserProfile: (userIdentifier: string, username: string) => void;
}> = ({ isOpen, track, onClose, onSeek, onPlayTrack, onOpenUserProfile }) => {
  const { elapsedTime, durationTime } = usePlayerClock();
  if (!track) return null;
  return (
    <SoundCloudTrackDetailsModal
      isOpen={isOpen}
      track={track}
      currentTime={elapsedTime}
      duration={durationTime}
      onClose={onClose}
      onSeek={onSeek}
      onPlayTrack={onPlayTrack}
      onOpenUserProfile={onOpenUserProfile}
    />
  );
};

export const MainView: React.FC = () => {
  const [podcastsEnabled, setPodcastsEnabled] = useState(() => {
    try { return localStorage.getItem('sadda_show_podcasts') === 'true'; } catch { return false; }
  });
  useEffect(() => {
    const sync = () => {
      try { setPodcastsEnabled(localStorage.getItem('sadda_show_podcasts') === 'true'); }
      catch { setPodcastsEnabled(false); }
    };
    window.addEventListener('sadda-library-prefs-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('sadda-library-prefs-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const {
    handleTrackClick: legacyHandleTrackClick,
    currentView,
    setCurrentView,
    activePlaylistId,
    activeMixData,
    activeArtistName,
    activeArtistTarget,
    activeAlbumData,
    activeTrackData,
    playlists,
    openPlaylist,
    playPlaylist,
    playTrack,
    currentTrack,
    queueIndex,
    isPlaying,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchArtists,
    searchAlbums,
    searchPlaylist,
    sectionedSearch,
    didYouMean,
    openSharedPlaylist,
    isSearching,
    inspectArtist,
    openSoundCloudUserProfile,
    inspectAlbum,
    openCreatePlaylistModal,
    openEditPlaylistModal,
    deletePlaylist,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    removeTracksFromPlaylist,
    recentlyPlayed,
    likedTrackIds,
    toggleLike,
    bulkAddLikedTracks,
    syncSoundCloudLikes,
    isSyncingSoundCloud,
    openContextMenu,
    language,
    t,
    addTracksToPlaylist,
    downloadedTracks,
    likedTracks,
    copiedTracks,
    copyTracks,
    pushUndo,
    triggerUndo,
    removeDownload,
    downloadSelectedTracks,
    toggleShuffle,
    isShuffled,
    createPlaylist,
    copyPlaylistLink,
    togglePlaylistPrivacy,
    createPlaylistInvite,
    createPlaylistFolder,
    togglePlayPause,
    openAddToPlaylistPalette,
    seekTrack,
    editMetadataModalState,
    openEditMetadataModal,
    closeEditMetadataModal,
    updateTrackMetadata,
    batchUpdateTracksMetadata,
  } = usePlayerStatic();

  useEffect(() => {
    if (currentView === 'podcasts' && !podcastsEnabled) setCurrentView('home');
  }, [currentView, podcastsEnabled, setCurrentView]);

  // Stable actions only: MainView must not re-render on every selection
  // change (that cascades into the active view). Readers of the live
  // selection subscribe themselves (MultiSelectActionBar, rows).
  const { clearSelection, selectAll, peek: peekSelection } = useSelectionActions();

  const { user } = useUser();
  const { logTrackRowClick, logInspectArtist, logInspectAlbum, logOpenPlaylist, handleTrackDragStart, handleAlbumDragStart, isPlayingTrack } = useMainViewActions();
  // Retryable chunks (bump viewRetryNonce to genuinely re-fetch a failed chunk).
  const [viewRetryNonce, setViewRetryNonce] = useState(0);
  const {
    ProfilePage, SettingsPage, StationsPage, FavoriteArtistsPage, ArtistPage,
    AlbumPage, NewReleasesPage, SongsPage,
    BrowsePage, GenresPage, SubsonicPage, PodcastsPage, TrackSinglePage,
    SaddaPicksPage, SearchView, PlaylistDetailView, LibraryView,
  } = useViewComponents(viewRetryNonce);
  // No silent fallback: a playlist view with a null/deleted id must show an
  // explicit state — never the wrong playlist, never a blank container.
  const activePlaylist = activePlaylistId
    ? (playlists.find((p) => p.id === activePlaylistId) ?? null)
    : null;
  const isPlaylistViewMissing = currentView === 'playlist' && !activePlaylist;
  const isPlaylistViewLoading = isPlaylistViewMissing && playlists.length === 0;

  const [addingTrack, setAddingTrack] = useState<Track | null>(null);
  // Single dominant color extracted from the playlist cover for the ambient glow

  // Playlist view options state





  const activeViewKey = useMemo(() => {
    if (currentView === 'mix') return `mix_${activeMixData?.id ?? ''}`;
    if (currentView === 'playlist') return `playlist_${activePlaylistId || ''}`;
    if (currentView === 'artist') return `artist_${activeArtistTarget?.id || activeArtistName || ''}`;
    if (currentView === 'album') return `album_${activeAlbumData?.id || `${activeAlbumData?.artist || ''}_${activeAlbumData?.album || ''}`}`;
    if (currentView === 'track') return `track_${activeTrackData?.id || activeTrackData?.t || ''}`;
    return currentView;
  }, [currentView, activeMixData?.id, activePlaylistId, activeArtistName, activeArtistTarget, activeAlbumData, activeTrackData]);

  const isHome = currentView === 'home';
  const isKnownView = (NAV_VIEWS as readonly string[]).includes(currentView);


  // SoundCloud Studio Modals State
  const [scTrackModal, setScTrackModal] = useState<{ isOpen: boolean; track: Track | null }>({ isOpen: false, track: null });

  useEffect(() => {
    const handleOpenStudio = (e: CustomEvent<Track | null>) => {
      if (e.detail) {
        setScTrackModal({ isOpen: true, track: e.detail });
      }
    };
    window.addEventListener('open-soundcloud-studio', handleOpenStudio);
    return () => window.removeEventListener('open-soundcloud-studio', handleOpenStudio);
  }, []);

  // Sliding Search Tab Indicator State & Refs

  // Scroll container ref & view change reset hook (useLayoutEffect runs synchronously before paint to prevent flicker)
  const mainScrollRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activePlaylistId, currentView, activeArtistName, activeAlbumData?.album, activeAlbumData?.artist, activeTrackData?.id]);

  // Reset playlist search query, menus, and selection when active playlist changes

  // Active Playlist Tracks computation
  const activePlaylistTracks: Track[] = useMemo(() => {
    if (!activePlaylist) return [];
    if (activePlaylist.id === 'liked_songs') {
      return (activePlaylist.tracks && activePlaylist.tracks.length > 0)
        ? (legacyTrackObjects(activePlaylist.tracks))
        : likedTracks;
    }
    if (activePlaylist.id === 'downloaded_tracks') {
      return downloadedTracks;
    }
    if (activePlaylist.customTracks && activePlaylist.customTracks.length > 0) {
      return activePlaylist.customTracks;
    }
    if (activePlaylist.tracks) {
      return legacyTrackObjects(activePlaylist.tracks);
    }
    return [];
  }, [activePlaylist, likedTracks, downloadedTracks]);

  // Candidate pool for Top Mixes & recommendation engine
  const topMixCandidatePool = useMemo<Track[]>(() => {
    const candidates: Track[] = [];
    const seen = new Set<string>();
    for (const pl of playlists) {
      for (const t of pl.customTracks || []) {
        if (!t || looksLikePlatformId(t.t) || !t.a || t.a === 'Unknown' || looksLikePlatformId(t.a)) continue;
        const key = recommendationTrackId(t);
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push(t);
        }
      }
    }
    for (const t of [...recentlyPlayed, ...likedTracks]) {
      if (!t || looksLikePlatformId(t.t) || !t.a || t.a === 'Unknown' || looksLikePlatformId(t.a)) continue;
      const key = recommendationTrackId(t);
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(t);
      }
    }
    return candidates;
  }, [playlists, recentlyPlayed, likedTracks]);

  // Albums Featuring — library exclusion & catalog for cover enrichment (composite album:::artist keys)
  const libraryAlbumIds = useMemo(() => {
    const set = new Set<string>();
    const INVALID = new Set(['single','ep','various artists','various','compilation','soundcloud','soundcloud single','spotify','spotify single','youtube','youtube single','apple music','tidal','deezer','unknown album','unknown']);
    const addAlbum = (album?: string, artist?: string) => {
      if (!album || !artist) return;
      if (!isLegitArtist(artist)) return;
      const rawLower = album.trim().toLowerCase();
      if (INVALID.has(rawLower)) return;
      if (looksLikePlatformId(album)) return;
      if (/^(sc_|sp_|yt_|dz_|sp_alb_)/i.test(album.trim())) return;
      const comp = `${artist.trim().toLowerCase()}:::${album.trim().toLowerCase()}`;
      set.add(comp);
      set.add(album.trim().toLowerCase()); // legacy single-key compat
    };
    for (const pl of playlists) {
      if (pl.id === 'liked_songs') continue;
      if (pl.isFolder) continue;
      for (const t of pl.customTracks || []) addAlbum(t.album, t.a);
    }
    return set;
  }, [playlists]);

  const allAlbumsCatalog = useMemo(() => {
    const map = new Map<string, { id: string; title: string; artist: string; coverUrl?: string }>();
    const INVALID = new Set(['single','ep','various artists','various','compilation','soundcloud','soundcloud single','spotify','spotify single','youtube','youtube single','apple music','tidal','deezer','unknown album','unknown']);
    const add = (t: Track) => {
      if (!t?.album || !t?.a) return;
      if (!isLegitArtist(t.a) || looksLikePlatformId(t.t) || looksLikePlatformId(t.a)) return;
      const lower = t.album.trim().toLowerCase();
      if (INVALID.has(lower)) return;
      if (looksLikePlatformId(t.album)) return;
      if (/^(sc_|sp_|yt_|dz_|sp_alb_)/i.test(t.album.trim())) return;
      const k = `${t.a.trim().toLowerCase()}:::${t.album.trim().toLowerCase()}`;
      if (!map.has(k)) {
        map.set(k, { id: t.albumId || k, title: t.album.trim(), artist: t.a.trim(), coverUrl: t.coverUrl });
      } else if (!map.get(k)!.coverUrl && t.coverUrl) {
        map.get(k)!.coverUrl = t.coverUrl;
      }
    };
    for (const pl of playlists) for (const t of pl.customTracks || []) add(t);
    for (const t of [...recentlyPlayed, ...likedTracks]) add(t);
    return Array.from(map.values());
  }, [playlists, recentlyPlayed, likedTracks]);

  // Playlist Keyboard Shortcuts (Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+Z, Delete/Backspace)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          (activeEl as HTMLElement).isContentEditable)
      ) {
        return;
      }

      const isModifier = e.ctrlKey || e.metaKey;
      const selectedTracks = Array.from(peekSelection.getState().tracks.values());

      // ─── 1. CTRL + A / CMD + A (Select All Tracks in Active List) ───
      if (isModifier && (e.key === 'a' || e.key === 'A')) {
        if (currentView === 'playlist' && activePlaylist && activePlaylistTracks.length > 0) {
          e.preventDefault();
          selectAll(`playlist_${activePlaylist.id}`, activePlaylistTracks);
          return;
        }
      }

      // ─── 2. CTRL + C / CMD + C (Copy Selected Tracks) ───
      if (isModifier && (e.key === 'c' || e.key === 'C')) {
        const tracksToCopy =
          selectedTracks.length > 0
            ? selectedTracks
            : currentTrack
              ? [currentTrack]
              : [];

        if (tracksToCopy.length > 0) {
          e.preventDefault();
          copyTracks(tracksToCopy);
          const copyText = tracksToCopy.map((t) => `${t.t} - ${t.a}`).join('\n');
          navigator.clipboard.writeText(copyText).catch((err) => log.debug('Copying tracks to the clipboard failed', err));
          return;
        }
      }

      // ─── 3. CTRL + V / CMD + V (Paste into Active Playlist) ───
      if (isModifier && (e.key === 'v' || e.key === 'V')) {
        if (currentView === 'playlist' && activePlaylist && copiedTracks.length > 0) {
          if (activePlaylist.id === 'liked_songs' || activePlaylist.id === 'downloaded_tracks') {
            return;
          }
          e.preventDefault();
          addTracksToPlaylist(activePlaylist.id, copiedTracks);
          return;
        }
      }

      // ─── 4. CTRL + Z / CMD + Z (Undo Last Action) ───
      if (isModifier && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
        e.preventDefault();
        triggerUndo();
        return;
      }

      // ─── 5. Delete / Backspace (Remove selected songs from playlist) ───
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (currentView === 'playlist' && activePlaylist && selectedTracks.length > 0) {
          e.preventDefault();

          if (activePlaylist.id === 'liked_songs') {
            selectedTracks.forEach((tr) => toggleLike(tr));
            clearSelection();
            return;
          }

          if (activePlaylist.id === 'downloaded_tracks') {
            // removeDownload matches by id or title (as LibraryView does);
            // `${t}_${a}` never matched, so id-less downloads were not removed.
            selectedTracks.forEach((tr) => removeDownload(tr.id || tr.t));
            clearSelection();
            return;
          }

          // Custom playlist track deletion
          const rawTracks = activePlaylist.customTracks || [];
          const indicesToRemove: number[] = [];

          selectedTracks.forEach((selTrack) => {
            rawTracks.forEach((t, idx) => {
              const sameTitle = (t.t || '').trim().toLowerCase() === (selTrack.t || '').trim().toLowerCase();
              const sameArtist = (t.a || '').trim().toLowerCase() === (selTrack.a || '').trim().toLowerCase();
              const sameId = selTrack.id && t.id && selTrack.id === t.id;
              if ((sameId || (sameTitle && sameArtist)) && !indicesToRemove.includes(idx)) {
                indicesToRemove.push(idx);
              }
            });
          });

          if (indicesToRemove.length > 0) {
            removeTracksFromPlaylist(activePlaylist.id, indicesToRemove);
            clearSelection();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    currentView,
    activePlaylist,
    activePlaylistTracks,
    peekSelection,
    copiedTracks,
    copyTracks,
    triggerUndo,
    removeTracksFromPlaylist,
    addTracksToPlaylist,
    toggleLike,
    removeDownload,
    clearSelection,
    selectAll,
    language,
  ]);






















  // Preload dominant colors for quick access playlists
  useEffect(() => {
    if (playlists && playlists.length > 0) {
      preloadDominantColors(playlists.slice(0, 8));
    }
  }, [playlists]);




  return (
    <div ref={mainScrollRef} className="flex-1 overflow-y-auto page-container relative select-none transition-colors duration-300 bg-canvas">
    <ScrollContainerProvider scrollRef={mainScrollRef}>
      {/* Add Track to Playlist Picker Modal */}
      {addingTrack && (
        <div className="fixed inset-0 z-modal flex items-center justify-center bg-black/75 p-4 backdrop-blur-md animate-fade-in" onClick={() => setAddingTrack(null)}>
          <div className="w-full max-w-sm p-6 rounded-[18px] border shadow-2xl animate-center-expand border-line bg-canvas text-ink" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-special text-lg mb-2">Add "{addingTrack.t}" to Playlist</h3>
            <p className="text-xs text-ink-muted mb-4">Choose a playlist to save this track:</p>
            <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pe-1">
              {playlists.map((pl, idx) => (
                <div
                  key={`${pl.id}_${idx}`}
                  onClick={() => {
                    addTrackToPlaylist(pl.id, addingTrack);
                    setAddingTrack(null);
                  }}
                  className="flex items-center gap-3 ak-frame ak-frame-control/3 card-surface hover:bg-surface-hover cursor-pointer border border-line"
                >
                  {pl.coverUrl ? (
                    <Art src={pl.coverUrl} alt={pl.title} className="w-8 h-8 rounded-control object-cover" />
                  ) : (
                    <span className="w-8 h-8 rounded-control flex items-center justify-center font-semibold text-xs" style={{ background: palette[idx % palette.length], color: '#FFF' }}>
                      {pl.title.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="font-medium text-sm truncate flex-1">{pl.title}</span>
                  <span className="text-xs text-ink-faint">+ Add</span>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button onClick={() => setAddingTrack(null)} className="h-8 px-4 rounded-control text-xs font-medium text-ink-muted hover:text-ink hover:bg-black/5 dark:hover:bg-white/10 border border-line transition-colors cursor-pointer">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Keep-alive Home — mounted ONCE at app start; hidden (not unmounted)
          while other views are active. Returning Home never refetches the
          heavy shelves or resets its scroll/selection state. */}
      <motion.div
        initial={{ y: 10, opacity: 0 }}
        animate={isHome ? { y: 0, opacity: 1 } : { y: 0, opacity: 0 }}
        transition={{ duration: 0.2 }}
        className="w-full flex-1 flex flex-col space-y-10"
        style={{ display: isHome ? undefined : 'none' }}
        aria-hidden={!isHome}
      >
        <HomeSection
          key={user.id}
          palette={palette}
          likedTracks={likedTracks}
          topMixCandidatePool={topMixCandidatePool}
          libraryAlbumIds={libraryAlbumIds}
          allAlbumsCatalog={allAlbumsCatalog}
          logOpenPlaylist={logOpenPlaylist}
          openContextMenu={openContextMenu}
          checkIsSelected={peekSelection.isSelected}
          handleTrackDragStart={handleTrackDragStart}
          logTrackRowClick={logTrackRowClick}
          logInspectArtist={logInspectArtist}
        />
      </motion.div>


      {/* Animated Views Container (mode="wait": exits finish before the next
          view enters, so rapid navigation never stacks flashing views) */}
      <AnimatePresence mode="wait">
      {!isHome && (
        <motion.div
          key={activeViewKey}
          initial={{ y: currentView === 'album' ? 0 : 6, opacity: 0 }}
          animate={{ y: 0, opacity: 1, transition: { duration: 0.22, ease: [0.2, 0, 0, 1] } }}
          exit={{ opacity: 0, transition: { duration: 0.1, ease: [0.4, 0, 1, 1] } }}
          className="w-full flex-1 flex flex-col space-y-10"
        >
          <React.Suspense fallback={<MainViewFallback view={currentView} />}>
          <ViewErrorBoundary
            key={`${activeViewKey}:${viewRetryNonce}`}
            viewLabel={activeViewKey}
            onRetry={() => {
              prefetchViewChunk(currentView);
              setViewRetryNonce((n) => n + 1);
            }}
            onGoHome={() => setCurrentView('home')}
          >
          {/* Profile & Settings */}
          {currentView === 'profile' && <ProfilePage />}
          {currentView === 'settings' && <SettingsPage />}

          {/* ============================================================
              1. SEARCH & BROWSE VIEW
             ============================================================ */}
          {currentView === 'search' && (
              <SearchView setAddingTrack={setAddingTrack} />
          )}

          {/* ============================================================
          2. HOME VIEW
         ============================================================ */}

          {/* ============================================================
          3. PLAYLIST DETAIL VIEW
         ============================================================ */}
          {currentView === 'playlist' && activePlaylist && (
              <PlaylistDetailView activePlaylist={activePlaylist} tracks={activePlaylistTracks} />
          )}
          {/* Explicit states instead of a blank container */}
          {isPlaylistViewLoading && <MainViewFallback />}
          {isPlaylistViewMissing && !isPlaylistViewLoading && <PlaylistMissingView />}

          {/* ============================================================
          4. LIBRARY VIEW
         ============================================================ */}
          {currentView === 'library' && (
              <LibraryView />
          )}

          {/* ============================================================
          5. RECOMMENDED STATIONS FULL PAGE VIEW
         ============================================================ */}
          {currentView === 'stations' && <StationsPage />}

          {/* ============================================================
          6. FAVORITE ARTISTS FULL PAGE VIEW
         ============================================================ */}
          {currentView === 'favorite-artists' && <FavoriteArtistsPage />}

          {/* ============================================================
          9. DEDICATED SPOTIFY ARTIST PAGE VIEW
         ============================================================ */}
          {currentView === 'artist' && <ArtistPage />}

          {/* ============================================================
          10. DEDICATED SPOTIFY ALBUM PAGE VIEW
         ============================================================ */}
          {currentView === 'album' && <AlbumPage />}

          {/* ============================================================
          11. NEW RELEASES PAGE VIEW (ytmusic-rs)
         ============================================================ */}
          {currentView === 'new' && <NewReleasesPage />}

          {/* ============================================================
          13. SONGS LIBRARY PAGE VIEW
         ============================================================ */}
          {currentView === 'songs' && <SongsPage />}

          {/* ============================================================
          14b. GENRES BROWSE PAGE VIEW (moods & genres, country-aware)
         ============================================================ */}
          {currentView.startsWith('browse') && !currentView.startsWith('browse-genre:') && <BrowsePage />}
          {(currentView === 'genres' || currentView.startsWith('browse-genre:')) && <GenresPage />}

          {/* ============================================================
          14c. SUBSONIC SELF-HOSTED LIBRARY VIEW
         ============================================================ */}
          {currentView === 'subsonic' && <SubsonicPage />}

          {/* ============================================================
          15. Sadda Picks PAGE VIEW — all team-curated artist playlists
         ============================================================ */}
          {currentView === 'sada-picks' && <SaddaPicksPage />}

          {/* ============================================================
          16. PODCASTS DIRECTORY PAGE VIEW (YouTube Music)
         ============================================================ */}
          {currentView === 'podcasts' && podcastsEnabled && <PodcastsPage />}

          {/* ============================================================
              18. DEDICATED TRACK / SINGLE PAGE VIEW
             ============================================================ */}
          {currentView === 'track' && <TrackSinglePage />}

          {/* ============================================================
              19. DEDICATED MIX PAGE VIEW (Daily / Top mixes — own treatment,
                 never laundered into playlists or albums)
             ============================================================ */}
          {currentView === 'mix' && (activeMixData ? (
            <PlaylistDetailView
              key={activeMixData.id}
              activePlaylist={{
                id: activeMixData.id,
                title: activeMixData.title,
                desc: activeMixData.description,
                coverUrl: activeMixData.coverUrl,
                author: activeMixData.id.startsWith('spotify_') ? activeMixData.artistSeed : undefined,
                tracks: [],
                customTracks: activeMixData.tracks,
              }}
              tracks={activeMixData.tracks}
              readOnly
            />
          ) : <NotFoundView viewName="mix" />)}

          {/* Catch-all: unknown routes render an explicit page, never blank */}
          {!isKnownView && !isPlaylistViewMissing && <NotFoundView viewName={currentView} />}
          </ViewErrorBoundary>
        </React.Suspense>
        </motion.div>
      )}
      </AnimatePresence>

      {/* Floating Multi-Select Action Bar (Darwin UI) */}
      <MultiSelectActionBar
        playTrack={playTrack}
        toggleLike={toggleLike}
        playlists={playlists}
        addTracksToPlaylist={addTracksToPlaylist}
        activePlaylist={activePlaylist}
        isPlaylistView={currentView === 'playlist'}
        onRemoveFromPlaylist={(selectedIds) => {
          if (activePlaylist && activePlaylist.id) {
            // Route through PlayerContext (single owner of playlist persistence)
            // instead of writing localStorage directly with a divergent key.
            const source = (activePlaylist.customTracks && activePlaylist.customTracks.length > 0)
              ? activePlaylist.customTracks
              : activePlaylist.tracks;
            const indices: number[] = [];
            (source || []).forEach((t, idx) => {
              const key = typeof t === 'number' ? String(t) : (t.id || `${t.t}_${t.a}`);
              if (selectedIds.has(key)) indices.push(idx);
            });
            if (indices.length > 0) removeTracksFromPlaylist(activePlaylist.id, indices);
          }
        }}
        onEditMetadata={(selectedTracks) => openEditMetadataModal(selectedTracks, currentView === 'playlist' ? activePlaylistId : null)}
        language={language}
      />

      {/* Edit Track / Multi-Track Metadata Modal — playlist-aware */}
      {editMetadataModalState.isOpen && (
        <EditMetadataModal
          isOpen={editMetadataModalState.isOpen}
          tracks={editMetadataModalState.tracks}
          playlistId={editMetadataModalState.playlistId || undefined}
          playlistTitle={playlists.find((p) => p.id === editMetadataModalState.playlistId)?.title}
          onClose={closeEditMetadataModal}
          onSaveSingle={(track, updates, scopePlaylistId) => {
            const pid = scopePlaylistId !== undefined ? scopePlaylistId : (editMetadataModalState.playlistId || null);
            updateTrackMetadata(track, updates, pid);
          }}
          onSaveBatch={(tracks, updates, scopePlaylistId) => {
            const pid = scopePlaylistId !== undefined ? scopePlaylistId : (editMetadataModalState.playlistId || null);
            batchUpdateTracksMetadata(tracks, updates, pid);
          }}
          language={language}
        />
      )}

      {/* SoundCloud Track Details & Studio Modal (clock isolated in leaf — F5) */}
      {scTrackModal.track && (
        <SoundCloudModalWithClock
          isOpen={scTrackModal.isOpen}
          track={scTrackModal.track}
          onClose={() => setScTrackModal({ isOpen: false, track: null })}
          onSeek={(sec) => seekTrack(sec)}
          onPlayTrack={(tr) => playTrack(tr)}
          onOpenUserProfile={(userIdentifier, username) => openSoundCloudUserProfile(userIdentifier, username)}
        />
      )}
    </ScrollContainerProvider>
    </div>
  );
};

