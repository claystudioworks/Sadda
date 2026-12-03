/**
 * PlayerContext — backward-compatible composition root over the split player
 * domains.
 *
 * The former ~6 000-line monolith is now five focused contexts, each with its
 * own provider, memoized value and hook so consumers re-render ONLY when
 * THEIR domain changes:
 *
 *   - UIContext          (theme, language, toasts, modals, sleep timer, …)
 *   - NavigationContext  (views, history, search, sidebar, …)
 *   - PlaybackContext    (audio element, transport, EQ/DSP, scrobbling, …)
 *   - QueueContext       (queue, queueIndex, slot ids, persistence, …)
 *   - LibraryContext     (playlists, liked, downloads, selection, metadata, …)
 *   - PlayerClockContext (the 1 Hz elapsed/duration clock — unchanged)
 *
 * Every symbol the old module exported is re-exported here with the exact
 * same names and semantics, so `import { PlayerProvider, usePlayer } from
 * './context/PlayerContext'` continues to work everywhere. Hot components
 * should prefer the domain hooks (`usePlayback`, `useQueue`, `useNavigation`,
 * `useLibrary`, `useUI`, `usePlayerClock`) going forward.
 */

import React, { createContext, useContext, useMemo } from 'react';
import { PlayerClockProvider, usePlayerClock } from './PlayerClockContext';
import { UIProvider, useUI } from './UIContext';
import { NavigationProvider, useNavigation } from './NavigationContext';
import { PlaybackProvider, usePlayback, isPlayEarned, pickShuffledTrackIndex } from './PlaybackContext';
import type { AudioLoadPhase, PlaybackError } from './PlaybackContext';
import { QueueProvider, useQueue } from './QueueContext';
import { LibraryProvider, useLibrary, type LibraryValue } from './LibraryContext';
import { PlaylistModal } from '../components/PlaylistModal';
import { UpdaterModal } from '../components/UpdaterModal';
import { ArtworkModal, ArtworkModalDetail } from '../components/ArtworkModal';
import { AppContextMenu, type ContextMenuState } from '../components/ui/ContextMenu';
import { ConfirmDialog, type ConfirmRequest } from '../components/ui/ConfirmDialog';
import {
  Track,
  Playlist,
  NavView,
  Language,
  ArtistTarget,
  AlbumTarget,
  AlbumContextData,
  ArtistContextData,
  OpenContextMenu,
  DailyMixData,
  UnifiedSearchSectionedResponse,
  FuzzyCorrection,
} from '../types';
import { I18nDict } from '../data';
import {
  ScrobbleSettings,
  DEFAULT_SCROBBLE_SETTINGS,
  ShuffleStyle,
} from './bridges';
import { EqState } from '../lib/equalizerUtils';
import { SharedPlaylistResult } from '../services/saddaCloud';
import { CatalogAlbumItem } from '../services/catalogService';
import type { LyricsResult } from '../services/metadata/lyrics';

export { isPlayEarned, pickShuffledTrackIndex, DEFAULT_SCROBBLE_SETTINGS };
export type { ScrobbleSettings, ShuffleStyle, ConfirmRequest };
export { PlayerClockProvider, usePlayerClock, useUI, useNavigation, usePlayback, useQueue, useLibrary };

export interface PlayerContextType {
  // Navigation & View State
  currentView: NavView;
  activePlaylistId: string | null;
  activeArtistName: string | null;
  activeArtistTarget: ArtistTarget | null;
  activeAlbumData: AlbumTarget | null;
  searchQuery: string;
  searchResults: Track[];
  searchArtists: Array<{ name: string; image: string; listeners?: string; id?: string }>;
  searchAlbums: CatalogAlbumItem[];
  searchPlaylist: SharedPlaylistResult | null;
  sectionedSearch: UnifiedSearchSectionedResponse | null;
  didYouMean: FuzzyCorrection | null;
  searchError: string | null;
  retrySearch: () => void;
  openSharedPlaylist: (shared: SharedPlaylistResult) => void;
  isSearching: boolean;
  isSidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSearchQuery: (q: string) => void;
  setCurrentView: (view: NavView) => void;
  replaceCurrentView: (view: NavView) => void;
  openPlaylist: (id: string) => void;
  openMix: (mix: DailyMixData) => void;
  openArtistPage: (target: string | ArtistTarget) => void;
  openSoundCloudUserProfile: (userIdentifier: string, username?: string) => void;
  openAlbumPage: (target: string | AlbumTarget, albumName?: string, releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation') => void;
  openTrackPage: (track: Track) => void;
  inspectArtist: (target: string | Track | ArtistTarget, fallbackTrack?: Track) => void;
  inspectAlbum: (artistOrTarget: string | AlbumTarget, albumName?: string, releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation') => void;
  activeTrackData: Track | null;
  activeMixData: DailyMixData | null;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;

  // Language & Theme State
  language: Language;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  t: I18nDict;

  // UI Zoom Level Setting (70 - 130%)
  uiZoom: number;
  setUiZoom: (zoom: number | ((prev: number) => number)) => void;

  // Private Session State
  privateSession: boolean;
  setPrivateSession: (active: boolean) => void;
  togglePrivateSession: () => void;

  // Start-up & Window Behavior Settings
  launchOnLogin: 'off' | 'minimized' | 'normal';
  setLaunchOnLogin: (mode: 'off' | 'minimized' | 'normal') => void;
  closeToMinimize: boolean;
  setCloseToMinimize: (enabled: boolean) => void;

  // Scrobble Settings
  scrobbleSettings: ScrobbleSettings;
  setScrobbleSettings: (settings: Partial<ScrobbleSettings> | ((prev: ScrobbleSettings) => ScrobbleSettings)) => void;

  // Shuffle Style Setting ('fewer-repeats' | 'standard')
  shuffleStyle: ShuffleStyle;
  setShuffleStyle: (style: ShuffleStyle) => void;

  // Playlists State & CRUD
  playlists: Playlist[];
  createPlaylist: (data?: { id?: string; title?: string; titleAr?: string; desc?: string; descAr?: string; coverUrl?: string; isPublic?: boolean; initialCustomTracks?: Track[]; silent?: boolean; folderId?: string | null }) => string;
  copyPlaylistLink: (id: string) => Promise<string | null>;
  togglePlaylistPrivacy: (id: string) => Promise<boolean>;
  createPlaylistInvite: (id: string, role?: 'editor' | 'viewer') => Promise<string | null>;
  bulkCreatePlaylists: (playlistList: Array<{ title: string; titleAr?: string; desc?: string; descAr?: string; coverUrl?: string; initialCustomTracks?: Track[]; folderId?: string | null }>, defaultFolderId?: string | null) => number;
  importSoundCloudPlaylist: LibraryValue['importSoundCloudPlaylist'];
  importYouTubePlaylist: LibraryValue['importYouTubePlaylist'];
  importSpotifyPlaylist: LibraryValue['importSpotifyPlaylist'];
  updatePlaylist: (id: string, updates: Partial<Playlist>) => void;
  deletePlaylist: (id: string, skipConfirm?: boolean) => void;
  createPlaylistFolder: (name?: string, nameAr?: string) => string;
  getOrCreateFolder: (name: string, nameAr?: string) => string;
  movePlaylistToFolder: (playlistId: string, folderId: string | null) => void;
  deletePlaylistFolder: (folderId: string, skipConfirm?: boolean) => void;
  renamePlaylistFolder: (folderId: string, name: string) => void;
  collapsedFolderIds: string[];
  toggleFolderCollapse: (folderId: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  addTracksToPlaylist: (
    playlistId: string,
    tracks: Track[]
  ) => { addedCount: number; skippedCount: number; addedTrackIds: string[]; undo: () => void };
  reorderPlaylistTracks: (playlistId: string, fromIndex: number, toIndex: number) => void;
  removeTrackFromPlaylist: (playlistId: string, trackIndex: number) => void;
  removeTracksFromPlaylist: (playlistId: string, trackIndices: number[]) => { removedCount: number; undo: () => void };
  copiedTracks: Track[];
  copyTracks: (tracks: Track[]) => void;
  pushUndo: (undoAction: () => void, label?: string) => void;
  triggerUndo: () => boolean;
  openCreatePlaylistModal: (options?: { initialTracks?: Track[] }) => void;
  openEditPlaylistModal: (playlist: Playlist) => void;
  isAddToPlaylistPaletteOpen: boolean;
  paletteTargetTracks?: Track[];
  openAddToPlaylistPalette: (tracks?: Track[]) => void;
  closeAddToPlaylistPalette: () => void;

  // Audio Element Ref
  audioRef: React.RefObject<HTMLAudioElement | null>;

  // Playback State
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  loadPhase: AudioLoadPhase;
  playbackError: PlaybackError | null;
  dismissPlaybackError: () => void;
  retryPlayback: () => void;
  streamBadge: { source: string; quality: string } | null;
  elapsedTime: number;
  durationTime: number;
  volume: number;
  likedTracks: Track[];
  likedTrackIds: Set<string>;
  currentLyrics: LyricsResult | null;
  lyricsState: import('../services/lyrics/index').LyricsState;
  lyricHits: import('../services/lyrics/index').LyricsHit[];
  currentLyricHit: import('../services/lyrics/index').LyricsHit | undefined;
  chooseLyric: (index: number) => void;
  lyricsRevision: number;

  // Multi-Track Selection (Ctrl & Shift)
  selectedTrackKeys: Set<string>;
  handleTrackClick: (e: React.MouseEvent, track: Track, trackList: Track[], index: number) => void;
  clearTrackSelection: () => void;
  selectAllTracks: (trackList: Track[]) => void;
  getSelectedTracks: (trackList: Track[]) => Track[];
  addSelectedToPlaylist: (playlistId: string, trackList: Track[]) => void;
  likeSelectedTracks: (trackList: Track[]) => void;
  playSelectedTracks: (trackList: Track[]) => void;
  removeSelectedFromPlaylist: (playlistId: string, trackList: Track[]) => void;
  getTrackKey: (track: Track, index?: number) => string;

  // Playback Controls
  repeatMode: 'off' | 'all' | 'one';
  toggleRepeatMode: () => void;
  isShuffled: boolean;
  toggleShuffle: () => void;
  playTrack: (track: Track, newQueue?: Track[], index?: number) => void;
  startTrackRadio: (track: Track) => Promise<void>;
  playPlaylist: (playlistId: string) => void;
  togglePlayPause: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seekTrack: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleLike: (target: Track | string) => void;
  bulkAddLikedTracks: (tracks: Track[]) => void;
  addToQueue: (track: Track) => void;
  addTracksToQueue: (tracks: Track[]) => void;
  insertNext: (track: Track) => void;
  insertNextTracks: (tracks: Track[]) => void;
  removeFromQueue: (queueSlotId: string) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  applyRemoteQueueUpdate: (updater: (prev: Track[]) => Track[]) => void;
  syncSoundCloudLikes: (manualInput?: string) => Promise<number>;
  isSyncingSoundCloud: boolean;
  syncSpotifyLibrary: (manualToken?: string) => Promise<{ likesCount: number; playlistsCount: number }>;
  isSyncingSpotify: boolean;
  toggleQueuePanel: (tab?: 'queue' | 'lyrics' | 'jam') => void;
  isQueueOpen: boolean;
  isFullscreenView: boolean;
  setFullscreenView: (open: boolean) => void;
  getAnalyser: () => AnalyserNode | null;
  activeQueueTab: 'queue' | 'lyrics' | 'jam';
  setActiveQueueTab: (tab: 'queue' | 'lyrics' | 'jam') => void;

  // Search History & Recommendations
  searchHistory: string[];
  addSearchHistory: (query: string) => void;
  removeSearchHistory: (query: string) => void;
  clearSearchHistory: () => void;

  // Recently Played History
  recentlyPlayed: Track[];
  clearRecentlyPlayed: () => void;

  // Global High-Res Artwork Inspection Modal
  artworkModalDetail: ArtworkModalDetail | null;
  openArtworkModal: (detail: ArtworkModalDetail) => void;
  closeArtworkModal: () => void;

  // Custom Context Menu State
  contextMenu: ContextMenuState | null;
  openContextMenu: OpenContextMenu;
  closeContextMenu: () => void;

  // Sleep Timer State & Controls
  sleepTimer: number | 'end_of_track' | null;
  sleepTimerRemaining: number | null;
  isSleepTriggered: boolean;
  setSleepTimer: (mins: number | 'end_of_track' | null) => void;

  // Sound Quality & DSP Enhancements
  audioQuality: 'normal' | 'high' | 'extreme';
  setAudioQuality: (quality: 'normal' | 'high' | 'extreme') => void;
  audioDspEnabled: boolean;
  toggleAudioDsp: () => void;
  setQueue: (newQueue: Track[] | ((prev: Track[]) => Track[])) => void;

  // Local Files & Toast Notifications
  downloadedTracks: Track[];
  downloadingTrackKeys: Set<string>;
  downloadTrack: (track: Track, silentToast?: boolean) => Promise<void>;
  downloadSelectedTracks: (trackList: Track[], playlistName?: string) => Promise<void>;
  removeDownload: (trackIdOrKey: string) => void;
  toastMessage: import('./UIContext').ToastMessage | null;
  showToast: (
    text: string,
    optionsOrType?:
      | 'info'
      | 'success'
      | 'error'
      | {
        type?: 'info' | 'success' | 'error';
        duration?: number;
        action?: { label: string; onClick: () => void };
      }
  ) => void;

  // Auto-Updater & Settings Modal State
  isUpdaterModalOpen: boolean;
  updaterModalTab: 'general' | 'updater' | 'system' | 'account';
  openUpdaterModal: (tab?: 'general' | 'updater' | 'system' | 'account') => void;
  closeUpdaterModal: () => void;

  // Discord Rich Presence Setting
  discordRpcEnabled: boolean;
  setDiscordRpcEnabled: (enabled: boolean) => void;
  discordShowPaused: boolean;
  setDiscordShowPaused: (v: boolean) => void;

  // Window Controls Style Setting
  windowControlsStyle: 'traffic-lights' | 'standard';
  setWindowControlsStyle: (style: 'traffic-lights' | 'standard') => void;

  // 6-Band Graphic Equalizer
  eqState: EqState;
  setEqBand: (band: number, db: number) => void;
  setEqPreset: (preset: string) => void;
  setEqEnabled: (enabled: boolean) => void;
  resetEq: () => void;

  // Styled Confirm Dialog (replaces window.confirm)
  confirmRequest: (ConfirmRequest & { resolve: (ok: boolean) => void }) | null;
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>;

  // Metadata Editing — playlist-aware
  editMetadataModalState: { isOpen: boolean; tracks: Track[]; playlistId?: string | null };
  openEditMetadataModal: (tracks: Track[] | Track, playlistId?: string | null) => void;
  closeEditMetadataModal: () => void;
  updateTrackMetadata: (
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string },
    playlistId?: string | null
  ) => void;
  batchUpdateTracksMetadata: (
    targetTracks: Track[],
    updates: { artist?: string; album?: string },
    playlistId?: string | null
  ) => void;
  updatePlaylistTrackMetadata: (
    playlistId: string,
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string }
  ) => void;
}

export const PlayerContext = createContext<PlayerContextType | undefined>(undefined);

// Main (non-clock) context value. Memoized WITHOUT the 1 Hz clock fields, so
// audio timeupdate ticks do not change this object and do not re-render
// consumers. Clock fields are omitted from the type to prevent misuse —
// clock-heavy UI must use usePlayerClock().
export function usePlayerStatic(): Omit<PlayerContextType, 'elapsedTime' | 'durationTime'> {
  const context = useContext(PlayerContext);
  if (!context) {
    throw new Error('usePlayerStatic must be used within a PlayerProvider');
  }
  return context;
}

/**
 * Global modals rendered inside the merged provider (they consume usePlayer()
 * themselves, exactly like the monolithic provider used to render them).
 */
const PlayerGlobalModals: React.FC = () => {
  const ui = useUI();
  const library = useLibrary();
  return (
    <>
      <ArtworkModal data={ui.artworkModalDetail} onClose={ui.closeArtworkModal} />
      <AppContextMenu menu={ui.contextMenu} onClose={ui.closeContextMenu} />
      <PlaylistModal
        isOpen={library.isPlaylistModalOpen}
        playlistToEdit={library.editingPlaylist}
        initialTracks={library.pendingInitialTracks}
        onClose={library.closePlaylistModal}
      />
      <UpdaterModal isOpen={ui.isUpdaterModalOpen} initialTab={ui.updaterModalTab} onClose={ui.closeUpdaterModal} />
      <ConfirmDialog />
    </>
  );
};

/**
 * Merges the five domain contexts back into the legacy PlayerContext shape.
 * The merge only re-runs when a domain VALUE changes (never on 1 Hz clock
 * ticks). `elapsedTime`/`durationTime` are captured from Playback's stable
 * refs — exactly like the old memo, which excluded them from its deps — and
 * usePlayer() overlays the live clock values.
 */
const PlayerMergedProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ui = useUI();
  const nav = useNavigation();
  const playback = usePlayback();
  const queue = useQueue();
  const library = useLibrary();

  const mergedValue = useMemo<PlayerContextType>(() => ({
    // Navigation
    currentView: nav.currentView,
    activePlaylistId: nav.activePlaylistId,
    activeArtistName: nav.activeArtistName,
    activeArtistTarget: nav.activeArtistTarget,
    activeAlbumData: nav.activeAlbumData,
    searchQuery: nav.searchQuery,
    searchResults: nav.searchResults,
    searchArtists: nav.searchArtists,
    searchAlbums: nav.searchAlbums,
    searchPlaylist: nav.searchPlaylist,
    sectionedSearch: nav.sectionedSearch,
    didYouMean: nav.didYouMean,
    searchError: nav.searchError,
    retrySearch: nav.retrySearch,
    openSharedPlaylist: nav.openSharedPlaylist,
    isSearching: nav.isSearching,
    isSidebarCollapsed: nav.isSidebarCollapsed,
    toggleSidebar: nav.toggleSidebar,
    setSearchQuery: nav.setSearchQuery,
    setCurrentView: nav.setCurrentView,
    replaceCurrentView: nav.replaceCurrentView,
    openPlaylist: nav.openPlaylist,
    openMix: nav.openMix,
    openArtistPage: nav.openArtistPage,
    openSoundCloudUserProfile: nav.openSoundCloudUserProfile,
    openAlbumPage: nav.openAlbumPage,
    openTrackPage: nav.openTrackPage,
    inspectArtist: nav.inspectArtist,
    inspectAlbum: nav.inspectAlbum,
    activeTrackData: nav.activeTrackData,
    activeMixData: nav.activeMixData,
    canGoBack: nav.canGoBack,
    canGoForward: nav.canGoForward,
    goBack: nav.goBack,
    goForward: nav.goForward,
    searchHistory: nav.searchHistory,
    addSearchHistory: nav.addSearchHistory,
    removeSearchHistory: nav.removeSearchHistory,
    clearSearchHistory: nav.clearSearchHistory,

    // UI
    language: ui.language,
    setLanguage: ui.setLanguage,
    toggleLanguage: ui.toggleLanguage,
    theme: ui.theme,
    toggleTheme: ui.toggleTheme,
    t: ui.t,
    uiZoom: ui.uiZoom,
    setUiZoom: ui.setUiZoom,
    privateSession: ui.privateSession,
    setPrivateSession: ui.setPrivateSession,
    togglePrivateSession: ui.togglePrivateSession,
    launchOnLogin: ui.launchOnLogin,
    setLaunchOnLogin: ui.setLaunchOnLogin,
    closeToMinimize: ui.closeToMinimize,
    setCloseToMinimize: ui.setCloseToMinimize,
    scrobbleSettings: ui.scrobbleSettings,
    setScrobbleSettings: ui.setScrobbleSettings,
    shuffleStyle: ui.shuffleStyle,
    setShuffleStyle: ui.setShuffleStyle,
    isAddToPlaylistPaletteOpen: ui.isAddToPlaylistPaletteOpen,
    paletteTargetTracks: ui.paletteTargetTracks,
    openAddToPlaylistPalette: ui.openAddToPlaylistPalette,
    closeAddToPlaylistPalette: ui.closeAddToPlaylistPalette,
    toggleQueuePanel: ui.toggleQueuePanel,
    isQueueOpen: ui.isQueueOpen,
    isFullscreenView: ui.isFullscreenView,
    setFullscreenView: ui.setFullscreenView,
    activeQueueTab: ui.activeQueueTab,
    setActiveQueueTab: ui.setActiveQueueTab,
    artworkModalDetail: ui.artworkModalDetail,
    openArtworkModal: ui.openArtworkModal,
    closeArtworkModal: ui.closeArtworkModal,
    contextMenu: ui.contextMenu,
    openContextMenu: ui.openContextMenu,
    closeContextMenu: ui.closeContextMenu,
    sleepTimer: ui.sleepTimer,
    sleepTimerRemaining: ui.sleepTimerRemaining,
    isSleepTriggered: ui.isSleepTriggered,
    setSleepTimer: ui.setSleepTimer,
    isUpdaterModalOpen: ui.isUpdaterModalOpen,
    updaterModalTab: ui.updaterModalTab,
    openUpdaterModal: ui.openUpdaterModal,
    closeUpdaterModal: ui.closeUpdaterModal,
    discordRpcEnabled: ui.discordRpcEnabled,
    setDiscordRpcEnabled: ui.setDiscordRpcEnabled,
    discordShowPaused: ui.discordShowPaused,
    setDiscordShowPaused: ui.setDiscordShowPaused,
    windowControlsStyle: ui.windowControlsStyle,
    setWindowControlsStyle: ui.setWindowControlsStyle,
    toastMessage: ui.toastMessage,
    showToast: ui.showToast,
    confirmRequest: ui.confirmRequest,
    requestConfirm: ui.requestConfirm,

    // Playback
    audioRef: playback.audioRef,
    currentTrack: playback.currentTrack,
    isPlaying: playback.isPlaying,
    isLoadingAudio: playback.isLoadingAudio,
    loadPhase: playback.loadPhase,
    playbackError: playback.playbackError,
    dismissPlaybackError: playback.dismissPlaybackError,
    retryPlayback: playback.retryPlayback,
    streamBadge: playback.streamBadge,
    volume: playback.volume,
    currentLyrics: playback.currentLyrics,
    lyricsState: playback.lyricsState,
    lyricHits: playback.lyricHits,
    currentLyricHit: playback.currentLyricHit,
    chooseLyric: playback.chooseLyric,
    lyricsRevision: playback.lyricsRevision,
    repeatMode: playback.repeatMode,
    toggleRepeatMode: playback.toggleRepeatMode,
    isShuffled: playback.isShuffled,
    toggleShuffle: playback.toggleShuffle,
    playTrack: playback.playTrack,
    startTrackRadio: playback.startTrackRadio,
    playPlaylist: playback.playPlaylist,
    togglePlayPause: playback.togglePlayPause,
    nextTrack: playback.nextTrack,
    prevTrack: playback.prevTrack,
    seekTrack: playback.seekTrack,
    setVolume: playback.setVolume,
    getAnalyser: playback.getAnalyser,
    audioQuality: playback.audioQuality,
    setAudioQuality: playback.setAudioQuality,
    audioDspEnabled: playback.audioDspEnabled,
    toggleAudioDsp: playback.toggleAudioDsp,
    eqState: playback.eqState,
    setEqBand: playback.setEqBand,
    setEqPreset: playback.setEqPreset,
    setEqEnabled: playback.setEqEnabled,
    resetEq: playback.resetEq,
    // Stale-by-design mirrors (see PlayerMergedProvider doc): usePlayer()
    // overlays the live clock.
    elapsedTime: playback.elapsedTimeRef.current,
    durationTime: playback.durationTimeRef.current,

    // Queue
    queue: queue.queue,
    queueIndex: queue.queueIndex,
    setQueue: queue.setQueue,
    addToQueue: queue.addToQueue,
    addTracksToQueue: queue.addTracksToQueue,
    insertNext: queue.insertNext,
    insertNextTracks: queue.insertNextTracks,
    removeFromQueue: queue.removeFromQueue,
    reorderQueue: queue.reorderQueue,
    applyRemoteQueueUpdate: queue.applyRemoteQueueUpdate,

    // Library
    playlists: library.playlists,
    createPlaylist: library.createPlaylist,
    copyPlaylistLink: library.copyPlaylistLink,
    togglePlaylistPrivacy: library.togglePlaylistPrivacy,
    createPlaylistInvite: library.createPlaylistInvite,
    bulkCreatePlaylists: library.bulkCreatePlaylists,
    importSoundCloudPlaylist: library.importSoundCloudPlaylist,
    importYouTubePlaylist: library.importYouTubePlaylist,
    importSpotifyPlaylist: library.importSpotifyPlaylist,
    updatePlaylist: library.updatePlaylist,
    deletePlaylist: library.deletePlaylist,
    createPlaylistFolder: library.createPlaylistFolder,
    getOrCreateFolder: library.getOrCreateFolder,
    movePlaylistToFolder: library.movePlaylistToFolder,
    deletePlaylistFolder: library.deletePlaylistFolder,
    renamePlaylistFolder: library.renamePlaylistFolder,
    collapsedFolderIds: library.collapsedFolderIds,
    toggleFolderCollapse: library.toggleFolderCollapse,
    addTrackToPlaylist: library.addTrackToPlaylist,
    addTracksToPlaylist: library.addTracksToPlaylist,
    reorderPlaylistTracks: library.reorderPlaylistTracks,
    removeTrackFromPlaylist: library.removeTrackFromPlaylist,
    removeTracksFromPlaylist: library.removeTracksFromPlaylist,
    copiedTracks: library.copiedTracks,
    copyTracks: library.copyTracks,
    pushUndo: library.pushUndo,
    triggerUndo: library.triggerUndo,
    openCreatePlaylistModal: library.openCreatePlaylistModal,
    openEditPlaylistModal: library.openEditPlaylistModal,
    likedTracks: library.likedTracks,
    likedTrackIds: library.likedTrackIds,
    toggleLike: library.toggleLike,
    bulkAddLikedTracks: library.bulkAddLikedTracks,
    syncSoundCloudLikes: library.syncSoundCloudLikes,
    isSyncingSoundCloud: library.isSyncingSoundCloud,
    syncSpotifyLibrary: library.syncSpotifyLibrary,
    isSyncingSpotify: library.isSyncingSpotify,
    recentlyPlayed: library.recentlyPlayed,
    clearRecentlyPlayed: library.clearRecentlyPlayed,
    selectedTrackKeys: library.selectedTrackKeys,
    handleTrackClick: library.handleTrackClick,
    clearTrackSelection: library.clearTrackSelection,
    selectAllTracks: library.selectAllTracks,
    getSelectedTracks: library.getSelectedTracks,
    addSelectedToPlaylist: library.addSelectedToPlaylist,
    likeSelectedTracks: library.likeSelectedTracks,
    playSelectedTracks: library.playSelectedTracks,
    removeSelectedFromPlaylist: library.removeSelectedFromPlaylist,
    getTrackKey: library.getTrackKey,
    downloadedTracks: library.downloadedTracks,
    downloadingTrackKeys: library.downloadingTrackKeys,
    downloadTrack: library.downloadTrack,
    downloadSelectedTracks: library.downloadSelectedTracks,
    removeDownload: library.removeDownload,
    editMetadataModalState: library.editMetadataModalState,
    openEditMetadataModal: library.openEditMetadataModal,
    closeEditMetadataModal: library.closeEditMetadataModal,
    updateTrackMetadata: library.updateTrackMetadata,
    batchUpdateTracksMetadata: library.batchUpdateTracksMetadata,
    updatePlaylistTrackMetadata: library.updatePlaylistTrackMetadata,
  }), [ui, nav, playback, queue, library]);

  return <PlayerContext.Provider value={mergedValue}>{children}</PlayerContext.Provider>;
};

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <UIProvider>
      <NavigationProvider>
        <PlaybackProvider>
          <QueueProvider>
            <LibraryProvider>
              <PlayerMergedProvider>
                {/* Global modals rendered inside the merged provider so their
                    own usePlayer() calls resolve to the back-compat value. */}
                <PlayerGlobalModals />
                {children}
              </PlayerMergedProvider>
            </LibraryProvider>
          </QueueProvider>
        </PlaybackProvider>
      </NavigationProvider>
    </UIProvider>
  );
};
