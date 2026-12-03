import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Language, Track, Playlist, AlbumContextData, ArtistContextData, DailyMixData, OpenContextMenu } from '../types';
import { i18n, I18nDict } from '../data';
import { TauriBackendService } from '../utils/tauriBackend';
import { appUpdateQuery } from '../services/appUpdate';
import { queryClient } from '../services/queryClient';
import { createLogger } from '../utils/logger';
import { playbackBridge } from './bridges';
import {
  ScrobbleSettings,
  DEFAULT_SCROBBLE_SETTINGS,
  ShuffleStyle,
  UiBridgeApi,
  uiBridge,
} from './bridges';
import { ArtworkModalDetail } from '../components/ArtworkModal';
import type { ContextMenuState } from '../components/ui/ContextMenu';
import { ConfirmRequest } from '../components/ui/ConfirmDialog';

export type { ScrobbleSettings, ShuffleStyle, UiBridgeApi };
export { DEFAULT_SCROBBLE_SETTINGS };

const log = createLogger('UI');

type ToastOptions =
  | 'info'
  | 'success'
  | 'error'
  | {
    type?: 'info' | 'success' | 'error';
    duration?: number;
    action?: { label: string; onClick: () => void };
  };

export interface ToastMessage {
  id: number;
  text: string;
  type?: 'info' | 'success' | 'error';
  action?: { label: string; onClick: () => void };
}

export interface UIValue {
  toastMessage: ToastMessage | null;
  showToast: (text: string, optionsOrType?: ToastOptions) => void;

  language: Language;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  uiZoom: number;
  setUiZoom: (zoom: number | ((prev: number) => number)) => void;
  t: I18nDict;

  privateSession: boolean;
  setPrivateSession: (active: boolean) => void;
  togglePrivateSession: () => void;

  launchOnLogin: 'off' | 'minimized' | 'normal';
  setLaunchOnLogin: (mode: 'off' | 'minimized' | 'normal') => void;
  closeToMinimize: boolean;
  setCloseToMinimize: (enabled: boolean) => void;

  scrobbleSettings: ScrobbleSettings;
  setScrobbleSettings: (settings: Partial<ScrobbleSettings> | ((prev: ScrobbleSettings) => ScrobbleSettings)) => void;
  shuffleStyle: ShuffleStyle;
  setShuffleStyle: (style: ShuffleStyle) => void;

  discordRpcEnabled: boolean;
  setDiscordRpcEnabled: (enabled: boolean) => void;
  discordShowPaused: boolean;
  setDiscordShowPaused: (v: boolean) => void;

  windowControlsStyle: 'traffic-lights' | 'standard';
  setWindowControlsStyle: (style: 'traffic-lights' | 'standard') => void;

  artworkModalDetail: ArtworkModalDetail | null;
  openArtworkModal: (detail: ArtworkModalDetail) => void;
  closeArtworkModal: () => void;

  contextMenu: ContextMenuState | null;
  openContextMenu: OpenContextMenu;
  closeContextMenu: () => void;

  sleepTimer: number | 'end_of_track' | null;
  sleepTimerRemaining: number | null;
  isSleepTriggered: boolean;
  setSleepTimer: (mins: number | 'end_of_track' | null) => void;

  isQueueOpen: boolean;
  isFullscreenView: boolean;
  setFullscreenView: (open: boolean) => void;
  activeQueueTab: 'queue' | 'lyrics' | 'jam';
  setActiveQueueTab: (tab: 'queue' | 'lyrics' | 'jam') => void;
  toggleQueuePanel: (tab?: 'queue' | 'lyrics' | 'jam') => void;

  isAddToPlaylistPaletteOpen: boolean;
  paletteTargetTracks?: Track[];
  openAddToPlaylistPalette: (tracks?: Track[]) => void;
  closeAddToPlaylistPalette: () => void;

  isUpdaterModalOpen: boolean;
  updaterModalTab: 'updater';
  openUpdaterModal: () => void;
  closeUpdaterModal: () => void;

  // Styled confirm dialog state (replaces window.confirm).
  confirmRequest: (ConfirmRequest & { resolve: (ok: boolean) => void }) | null;
  requestConfirm: (req: ConfirmRequest) => Promise<boolean>;
}

const UIContext = createContext<UIValue | undefined>(undefined);

export function useUI(): UIValue {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error('useUI must be used within a UIProvider');
  return ctx;
}

export const UIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // ── Toasts ─────────────────────────────────────────────────────────────
  const [toastMessage, setToastMessage] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); }, []);

  const showToast = useCallback((text: string, optionsOrType: ToastOptions = 'info') => {
    const opts = typeof optionsOrType === 'string' ? { type: optionsOrType } : (optionsOrType || {});
    const type = opts.type || 'info';
    const duration = opts.duration || 3500;

    log.debug('Toast', { text, type, duration });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage({ id: Date.now(), text, type, action: opts.action });

    // Toasts are transient in-app feedback only. They no longer feed the
    // notification centre / OS notifications — those are Jam-only.
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, duration);
  }, []);

  // ── Language ───────────────────────────────────────────────────────────
  const [language, setLanguageState] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('sadda_language');
      if (saved === 'ar' || saved === 'en') return saved;
    } catch { }
    return 'en';
  });

  const setLanguage = useCallback((lang: Language) => {
    setLanguageState(lang);
    try { localStorage.setItem('sadda_language', lang); } catch { }
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguageState((prev) => {
      const next = prev === 'en' ? 'ar' : 'en';
      try { localStorage.setItem('sadda_language', next); } catch { }
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      document.documentElement.lang = language;
      document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    } catch { }
  }, [language]);

  // ── Theme ──────────────────────────────────────────────────────────────
  const [theme, setThemeState] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('sadda_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch { }
    return 'dark';
  });

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('sadda_theme', next); } catch { }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'black' : 'silk');
  }, [theme]);

  // ── UI zoom ────────────────────────────────────────────────────────────
  const [uiZoom, setUiZoomState] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('sadda_ui_zoom');
      if (saved) {
        // Same 70–130 clamp as setUiZoom. The old 50–200 window let a value
        // the setter can never produce boot the whole UI at 50% or 200%.
        const val = Number(saved);
        if (Number.isFinite(val)) return Math.max(70, Math.min(130, Math.round(val)));
      }
    } catch { }
    return 100;
  });

  const setUiZoom = useCallback((zoomOrFn: number | ((prev: number) => number)) => {
    setUiZoomState((prev) => {
      const next = typeof zoomOrFn === 'function' ? zoomOrFn(prev) : zoomOrFn;
      const clamped = Math.max(70, Math.min(130, Math.round(next)));
      try {
        localStorage.setItem('sadda_ui_zoom', String(clamped));
        document.documentElement.style.setProperty('--ui-zoom-scale', `${clamped / 100}`);
      } catch { }
      return clamped;
    });
  }, []);

  useEffect(() => {
    try {
      document.documentElement.style.setProperty('--ui-zoom-scale', `${uiZoom / 100}`);
    } catch { }
  }, [uiZoom]);

  // ── Private session / window behavior / scrobble settings ──────────────
  const [privateSession, setPrivateSessionState] = useState<boolean>(false);
  const setPrivateSession = useCallback((active: boolean) => setPrivateSessionState(active), []);
  const togglePrivateSession = useCallback(() => setPrivateSessionState((prev) => !prev), []);

  const [launchOnLogin, setLaunchOnLoginState] = useState<'off' | 'minimized' | 'normal'>(() => {
    try {
      const saved = localStorage.getItem('sadda_launch_on_login');
      if (saved === 'minimized' || saved === 'normal' || saved === 'off') return saved;
    } catch { }
    return 'off';
  });

  const setLaunchOnLogin = useCallback((mode: 'off' | 'minimized' | 'normal') => {
    setLaunchOnLoginState(mode);
    try { localStorage.setItem('sadda_launch_on_login', mode); } catch { }
    TauriBackendService.setLaunchOnLogin(mode);
  }, []);

  const [closeToMinimize, setCloseToMinimizeState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sadda_close_to_minimize');
      if (saved !== null) return JSON.parse(saved);
    } catch { }
    return false;
  });

  const setCloseToMinimize = useCallback((enabled: boolean) => {
    setCloseToMinimizeState(enabled);
    try { localStorage.setItem('sadda_close_to_minimize', JSON.stringify(enabled)); } catch { }
  }, []);

  const [scrobbleSettings, setScrobbleSettingsState] = useState<ScrobbleSettings>(() => {
    try {
      const saved = localStorage.getItem('sadda_scrobble_settings');
      if (saved) return { ...DEFAULT_SCROBBLE_SETTINGS, ...JSON.parse(saved) };
    } catch { }
    return DEFAULT_SCROBBLE_SETTINGS;
  });

  const setScrobbleSettings = useCallback((
    settings: Partial<ScrobbleSettings> | ((prev: ScrobbleSettings) => ScrobbleSettings)
  ) => {
    setScrobbleSettingsState((prev) => {
      const next = typeof settings === 'function' ? settings(prev) : { ...prev, ...settings };
      try { localStorage.setItem('sadda_scrobble_settings', JSON.stringify(next)); } catch { }
      return next;
    });
  }, []);

  const [shuffleStyle, setShuffleStyleState] = useState<ShuffleStyle>(() => {
    try {
      const saved = localStorage.getItem('sadda_shuffle_style');
      if (saved === 'standard' || saved === 'fewer-repeats') return saved;
    } catch { }
    return 'fewer-repeats';
  });

  const setShuffleStyle = useCallback((style: ShuffleStyle) => {
    setShuffleStyleState(style);
    try { localStorage.setItem('sadda_shuffle_style', style); } catch { }
  }, []);

  // ── Discord presence ───────────────────────────────────────────────────
  const [discordRpcEnabled, setDiscordRpcEnabledState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sadda_discord_rpc_enabled');
      if (saved !== null) return JSON.parse(saved);
    } catch { }
    return true;
  });

  const setDiscordRpcEnabled = useCallback((enabled: boolean) => {
    setDiscordRpcEnabledState(enabled);
    try { localStorage.setItem('sadda_discord_rpc_enabled', JSON.stringify(enabled)); } catch { }
    if (!enabled) {
      TauriBackendService.clearDiscordPresence();
    } else if (playbackBridge.current) {
      const pb = playbackBridge.current;
      const track = pb.currentTrackRef.current;
      if (track) {
        const pos = pb.audioRef.current ? Math.floor(pb.audioRef.current.currentTime) : 0;
        const dur = pb.audioRef.current && !isNaN(pb.audioRef.current.duration)
          ? Math.floor(pb.audioRef.current.duration)
          : (track.durationSec ? Number(track.durationSec) : undefined);
        pb.syncDiscordPresence(track, pb.isPlayingRef.current, pos, dur);
      }
    }
  }, []);

  const [discordShowPaused, setDiscordShowPausedState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sadda_discord_show_paused');
      if (saved !== null) return JSON.parse(saved);
    } catch { }
    return true;
  });
  const setDiscordShowPaused = useCallback((v: boolean) => { setDiscordShowPausedState(v); }, []);

  useEffect(() => {
    try { localStorage.setItem('sadda_discord_show_paused', JSON.stringify(discordShowPaused)); } catch { }
    TauriBackendService.setDiscordPrefs(discordShowPaused);
  }, [discordShowPaused]);

  // Live mirror consumed by Playback's [isPlaying,currentTrack] presence effect.
  const discordRpcEnabledRef = useRef(discordRpcEnabled);
  useEffect(() => { discordRpcEnabledRef.current = discordRpcEnabled; }, [discordRpcEnabled]);

  // Presence sync when the master toggle / private session flips. Playback's
  // own [isPlaying, currentTrack] effect covers transport changes.
  useEffect(() => {
    const pb = playbackBridge.current;
    if (!pb) return;
    if (privateSession) {
      TauriBackendService.clearDiscordPresence();
    } else if (discordRpcEnabled && pb.currentTrackRef.current) {
      pb.syncDiscordPresence(pb.currentTrackRef.current, pb.isPlayingRef.current);
    }
  }, [discordRpcEnabled, privateSession]);

  useEffect(() => {
    const pb = playbackBridge.current;
    if (!pb) return;
    if (!discordRpcEnabled) {
      TauriBackendService.clearDiscordPresence();
    } else if (pb.currentTrackRef.current) {
      pb.syncDiscordPresence(pb.currentTrackRef.current, pb.isPlayingRef.current);
    }
  }, [discordRpcEnabled]);

  // ── Window controls style ──────────────────────────────────────────────
  const [windowControlsStyle, setWindowControlsStyleState] = useState<'traffic-lights' | 'standard'>(() => {
    try {
      const saved = localStorage.getItem('sadda_window_controls_style');
      if (saved === 'traffic-lights' || saved === 'standard') return saved;
    } catch { }
    return 'standard';
  });

  const setWindowControlsStyle = useCallback((style: 'traffic-lights' | 'standard') => {
    setWindowControlsStyleState(style);
    try { localStorage.setItem('sadda_window_controls_style', style); } catch { }
  }, []);

  // ── Artwork modal ──────────────────────────────────────────────────────
  const [artworkModalDetail, setArtworkModalDetail] = useState<ArtworkModalDetail | null>(null);

  const openArtworkModal = useCallback((detail: ArtworkModalDetail) => {
    log.info('Open artwork modal requested', { title: detail.title });
    setArtworkModalDetail(detail);
  }, []);

  const closeArtworkModal = useCallback(() => {
    setArtworkModalDetail(null);
  }, []);

  // ── Context menu ───────────────────────────────────────────────────────
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openContextMenu = useCallback((
    e: React.MouseEvent,
    type: 'track' | 'playlist' | 'album' | 'artist' | 'mix',
    data: Track | Playlist | AlbumContextData | ArtistContextData | DailyMixData,
    extraData?: { trackIndex?: number; playlistId?: string } | Playlist[] | unknown
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const trackExtra = type === 'track' && extraData && typeof extraData === 'object' && !Array.isArray(extraData)
      ? extraData as { trackIndex?: number; playlistId?: string }
      : undefined;
    // Each branch below is guarded by its matching `type`, so these narrowings are exact.
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      type,
      track: type === 'track' ? (data as Track) : undefined,
      trackIndex: type === 'track' ? trackExtra?.trackIndex : undefined,
      trackPlaylistId: type === 'track' ? trackExtra?.playlistId : undefined,
      playlist: type === 'playlist' ? (data as Playlist) : undefined,
      selectedPlaylists: type === 'playlist' && Array.isArray(extraData) ? (extraData as Playlist[]) : undefined,
      album: type === 'album' ? (data as AlbumContextData) : undefined,
      artist: type === 'artist' ? (data as ArtistContextData) : undefined,
      mix: type === 'mix' ? (data as DailyMixData) : undefined,
    });
  }, []);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  // ── Sleep timer ────────────────────────────────────────────────────────
  const [sleepTimer, setSleepTimerState] = useState<number | 'end_of_track' | null>(null);
  const [sleepTimerRemaining, setSleepTimerRemaining] = useState<number | null>(null);
  const [isSleepTriggered, setIsSleepTriggered] = useState(false);

  const sleepTimerRef = useRef(sleepTimer);
  useEffect(() => { sleepTimerRef.current = sleepTimer; }, [sleepTimer]);

  const setSleepTimer = useCallback((mins: number | 'end_of_track' | null) => {
    log.info('Sleep timer set', { mins });
    setSleepTimerState(mins);
    setIsSleepTriggered(false);
    if (typeof mins === 'number') {
      setSleepTimerRemaining(mins * 60);
    } else {
      setSleepTimerRemaining(null);
    }
  }, []);

  // Sleep timer countdown — pauses playback through the playback bridge.
  useEffect(() => {
    if (typeof sleepTimer !== 'number' || sleepTimerRemaining === null) return;
    if (sleepTimerRemaining <= 0) {
      log.info('Sleep timer fired, pausing playback');
      playbackBridge.current?.pausePlayback();
      setIsSleepTriggered(true);
      setSleepTimerState(null);
      setSleepTimerRemaining(null);
      return;
    }

    const interval = setInterval(() => {
      setSleepTimerRemaining((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);

    return () => clearInterval(interval);
  }, [sleepTimer, sleepTimerRemaining]);

  // ── Queue panel / fullscreen / tabs ────────────────────────────────────
  const [isQueueOpen, setIsQueueOpen] = useState<boolean>(false);
  const [isFullscreenView, setFullscreenViewState] = useState<boolean>(false);
  const setFullscreenView = useCallback((open: boolean) => setFullscreenViewState(open), []);
  const [activeQueueTab, setActiveQueueTab] = useState<'queue' | 'lyrics' | 'jam'>('queue');

  const toggleQueuePanel = useCallback((tab?: 'queue' | 'lyrics' | 'jam') => {
    if (tab) {
      if (!isQueueOpen) {
        setIsQueueOpen(true);
        setActiveQueueTab(tab);
      } else if (activeQueueTab === tab) {
        setIsQueueOpen(false);
      } else {
        setActiveQueueTab(tab);
      }
    } else {
      setIsQueueOpen((prev) => !prev);
    }
  }, [isQueueOpen, activeQueueTab]);

  // ── Add-to-playlist palette (Cmd+B) ────────────────────────────────────
  const [isAddToPlaylistPaletteOpen, setIsAddToPlaylistPaletteOpen] = useState(false);
  const [paletteTargetTracks, setPaletteTargetTracks] = useState<Track[] | undefined>(undefined);

  const openAddToPlaylistPalette = useCallback((tracks?: Track[]) => {
    setPaletteTargetTracks(tracks);
    setIsAddToPlaylistPaletteOpen(true);
  }, []);

  const closeAddToPlaylistPalette = useCallback(() => {
    setIsAddToPlaylistPaletteOpen(false);
    setPaletteTargetTracks(undefined);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        openAddToPlaylistPalette();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openAddToPlaylistPalette]);

  // ── Updater / settings modal ───────────────────────────────────────────
  const [isUpdaterModalOpen, setIsUpdaterModalOpen] = useState(false);
  // Single-tab updater only - legacy general/system/account tabs were unreachable and have been cut.
  const [updaterModalTab] = useState<'updater'>('updater');

  const openUpdaterModal = useCallback(() => {
    setIsUpdaterModalOpen(true);
  }, []);

  const closeUpdaterModal = useCallback(() => {
    setIsUpdaterModalOpen(false);
  }, []);

  // Expose global window helper for testing mandatory update dialog anytime
  useEffect(() => {
    window.testUpdateDialog = (hasUpdate = true) => {
      openUpdaterModal();
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('test-force-update', { detail: { hasUpdate } }));
      }, 50);
    };
  }, [openUpdaterModal]);

  // Startup check: automatically prompt mandatory update dialog if a new version exists
  useEffect(() => {
    let live = true;
    void queryClient.fetchQuery(appUpdateQuery)
      .then((info) => {
        if (live && info?.has_update) {
          log.info('Startup update check found new version. Opening mandatory update modal.');
          openUpdaterModal();
        }
      })
      .catch((err) => {
        log.warn('Startup update check error:', err);
      });
    return () => { live = false; };
  }, [openUpdaterModal]);

  // Styled confirm dialog (replaces window.confirm).
  const [confirmRequest, setConfirmRequest] = useState<(ConfirmRequest & { resolve: (ok: boolean) => void }) | null>(null);
  const requestConfirm = useCallback((req: ConfirmRequest): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      const entry: ConfirmRequest & { resolve: (ok: boolean) => void } = {
        ...req,
        resolve: (ok: boolean) => {
          // Only close the dialog if it is still showing THIS request.
          setConfirmRequest((cur) => (cur === entry ? null : cur));
          resolve(ok);
        },
      };
      // A second confirm replaces the open one. Settle the replaced request
      // as "cancel"; before, its caller's await never resolved.
      setConfirmRequest((prev) => {
        if (prev && prev !== entry) queueMicrotask(() => prev.resolve(false));
        return entry;
      });
    });
  }, []);

  // Live mirror for every event-time consumer below the UI domain.
  uiBridge.current = {
    showToast,
    languageRef: { current: language },
    scrobbleSettingsRef: { current: scrobbleSettings },
    privateSessionRef: { current: privateSession },
    discordRpcEnabledRef,
    sleepTimerRef,
    setSleepTimerState,
    shuffleStyleRef: { current: shuffleStyle },
    requestConfirm,
  };

  const uiValue = useMemo<UIValue>(() => ({
    toastMessage,
    showToast,
    language,
    setLanguage,
    toggleLanguage,
    theme,
    toggleTheme,
    uiZoom,
    setUiZoom,
    t: i18n[language],
    privateSession,
    setPrivateSession,
    togglePrivateSession,
    launchOnLogin,
    setLaunchOnLogin,
    closeToMinimize,
    setCloseToMinimize,
    scrobbleSettings,
    setScrobbleSettings,
    shuffleStyle,
    setShuffleStyle,
    discordRpcEnabled,
    setDiscordRpcEnabled,
    discordShowPaused,
    setDiscordShowPaused,
    windowControlsStyle,
    setWindowControlsStyle,
    artworkModalDetail,
    openArtworkModal,
    closeArtworkModal,
    contextMenu,
    openContextMenu,
    closeContextMenu,
    sleepTimer,
    sleepTimerRemaining,
    isSleepTriggered,
    setSleepTimer,
    isQueueOpen,
    isFullscreenView,
    setFullscreenView,
    activeQueueTab,
    setActiveQueueTab,
    toggleQueuePanel,
    isAddToPlaylistPaletteOpen,
    paletteTargetTracks,
    openAddToPlaylistPalette,
    closeAddToPlaylistPalette,
    isUpdaterModalOpen,
    updaterModalTab,
    openUpdaterModal,
    closeUpdaterModal,
    confirmRequest,
    requestConfirm,
  }), [
    toastMessage, showToast, language, setLanguage, toggleLanguage, theme, toggleTheme,
    uiZoom, setUiZoom, privateSession, setPrivateSession, togglePrivateSession,
    launchOnLogin, setLaunchOnLogin, closeToMinimize, setCloseToMinimize,
    scrobbleSettings, setScrobbleSettings, shuffleStyle, setShuffleStyle,
    discordRpcEnabled, setDiscordRpcEnabled, discordShowPaused, setDiscordShowPaused,
    windowControlsStyle, setWindowControlsStyle,
    artworkModalDetail, openArtworkModal, closeArtworkModal, contextMenu, openContextMenu,
    closeContextMenu, sleepTimer, sleepTimerRemaining, isSleepTriggered, setSleepTimer,
    isQueueOpen, isFullscreenView, setFullscreenView, activeQueueTab, setActiveQueueTab,
    toggleQueuePanel, isAddToPlaylistPaletteOpen, paletteTargetTracks,
    openAddToPlaylistPalette, closeAddToPlaylistPalette, isUpdaterModalOpen,
    updaterModalTab, openUpdaterModal, closeUpdaterModal, confirmRequest, requestConfirm,
  ]);

  return <UIContext.Provider value={uiValue}>{children}</UIContext.Provider>;
};
