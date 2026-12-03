import { parseCatalogQuery } from '../utils/catalogSearchQuery';
import { pickTrackArtist } from '../utils/trackArtists';
import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useDeferredValue, startTransition } from 'react';
import {
  Track,
  NavView,
  ArtistTarget,
  AlbumTarget,
  DailyMixData,
  RawTrackInput,
  UnifiedSearchSectionedResponse,
  FuzzyCorrection,
} from '../types';
import { isTauriEnvironment, TauriBackendService } from '../utils/tauriBackend';
import { parseSpotifyBrowseLink } from '../utils/spotifyBrowse';
import {
  searchCatalogMusic,
  resolveHighResAlbumImage,
  enrichTracksWithArtwork,
  CatalogAlbumItem,
} from '../services/catalogService';
import { SoundCloudService } from '../services/soundcloudService';
import { parseSaddaPlaylistLink, resolveSharedPlaylistFromLink, SharedPlaylistResult } from '../services/saddaCloud';
import { cleanTrackMetadata, isLegitArtist, extractRealArtistAndTitle } from '../utils/artistFilter';
import { getTrackSource, isSoundCloudTrack } from '../utils/trackSource';
import { fuseAndDeduplicateTracks, scoreAndRankTracks } from '../utils/trackDedup';

import { createLogger } from '../utils/logger';
import { accountQueryKey, fetchTransientQuery, queryClient } from '../services/queryClient';
import { useOptionalUser } from './UserContext';
import { pushSearchHistory, cleanSearchHistory, SEARCH_HISTORY_COMMIT_MS } from '../lib/searchHistory';
import { libraryBridge } from './bridges';
import { windowHistoryForPersist, isValidEntry } from '../navigation/routes';
import {
  initNavStack,
  isSameEntry,
  navStackReducer,
  nearestValid,
  HOME_ENTRY,
  type NavHistoryEntry,
} from '../navigation/navStack';

const log = createLogger('Player');

// Styled navigation traces: dev-mode only (the structured `log` above always runs).
const devLog = (...args: unknown[]): void => {
  if (import.meta.env.DEV) console.log(...args);
};

function bcDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

interface SearchCacheEntry {
  sectioned: UnifiedSearchSectionedResponse | null;
  tracks: Track[];
  artists: Array<{ name: string; image: string; listeners?: string; id?: string }>;
  albums: CatalogAlbumItem[];
  didYouMean: FuzzyCorrection | null;
  fromUnified?: boolean;
}

const SEARCH_STALE_TIME = 300_000;

export interface NavigationValue {
  currentView: NavView;
  activePlaylistId: string | null;
  activeArtistName: string | null;
  activeArtistTarget: ArtistTarget | null;
  activeAlbumData: AlbumTarget | null;
  activeTrackData: Track | null;
  activeMixData: DailyMixData | null;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;

  searchQuery: string;
  setSearchQuery: (q: string) => void;
  searchResults: Track[];
  searchArtists: Array<{ name: string; image: string; listeners?: string; id?: string }>;
  searchAlbums: CatalogAlbumItem[];
  searchPlaylist: SharedPlaylistResult | null;
  sectionedSearch: UnifiedSearchSectionedResponse | null;
  didYouMean: FuzzyCorrection | null;
  searchError: string | null;
  /** Run the current search again (after a failure). */
  retrySearch: () => void;
  isSearching: boolean;
  openSharedPlaylist: (shared: SharedPlaylistResult) => void;

  isSidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setCurrentView: (view: NavView) => void;
  /** Swap the current history entry in place (search keystrokes). */
  replaceCurrentView: (view: NavView) => void;
  openPlaylist: (id: string) => void;
  openMix: (mix: DailyMixData) => void;
  openArtistPage: (target: string | ArtistTarget) => void;
  openSoundCloudUserProfile: (userIdentifier: string, username?: string) => void;
  openAlbumPage: (target: string | AlbumTarget, albumName?: string, releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation') => void;
  openTrackPage: (track: Track) => void;
  inspectArtist: (target: string | Track | ArtistTarget, fallbackTrack?: Track) => void;
  inspectAlbum: (artistOrTarget: string | AlbumTarget, albumName?: string, releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation') => void;

  searchHistory: string[];
  addSearchHistory: (query: string) => void;
  removeSearchHistory: (query: string) => void;
  clearSearchHistory: () => void;

  // Event-time mirrors for domains below (scrobble attribution, deletion).
  activePlaylistIdRef: { current: string | null };
  activeArtistNameRef: { current: string | null };
  activeAlbumDataRef: { current: AlbumTarget | null };
  /** Internal seam — Library deletes the active playlist (downward access).
      Accepts a functional update like the original useState setter. */
  setActivePlaylistId: (id: string | null | ((prev: string | null) => string | null)) => void;
}

const NavigationContext = createContext<NavigationValue | undefined>(undefined);

export function useNavigation(): NavigationValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error('useNavigation must be used within a NavigationProvider');
  return ctx;
}

export const NavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Saved Navigation State Persistence
  const savedNavState = useMemo(() => {
    try {
      const raw = localStorage.getItem('sadda_nav_state');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.currentView) {
          return parsed;
        }
      }
    } catch { }
    return null;
  }, []);

  // ── Atomic nav stack (reducer) ──────────────────────────────────────
  // View + 6 entities + history + index update together, so rapid or
  // same-tick navigations can never lose entries or leave half-applied
  // view/entity states (the old 9-useState version read stale closures).
  const [navState, dispatchNav] = React.useReducer(navStackReducer, savedNavState, initNavStack);
  const {
    currentView,
    activePlaylistId,
    activeArtistName,
    activeArtistTarget,
    activeAlbumData,
    activeTrackData,
    activeMixData,
    navHistory,
    navHistoryIndex,
  } = navState;
  // Live mirror so navigateTo/goBack/goForward stay referentially stable
  // (deps: dispatch only) yet always read the latest stack — same-tick
  // double navigations both apply instead of the second clobbering the first.
  const navStateRef = useRef(navState);
  navStateRef.current = navState;
  const [searchQuery, setSearchQuery] = useState<string>('');
  // Perf F13: the input stays urgent; the expensive search + results render
  // follows the deferred value so keystrokes never block on slow devices.
  const deferredSearchQuery = useDeferredValue(searchQuery);

  // History + index live inside the nav-stack reducer above (initialized
  // from the sanitized restore via initNavStack) — no separate states.

  // One-time purge of Trending leftovers (country pin, region override,
  // cached charts). The restored history index is already valid —
  // initNavStack sanitizes + re-derives it, so no clamp is needed.
  useEffect(() => {
    try {
      localStorage.removeItem('sadda_trending_country');
      localStorage.removeItem('sadda_region_override');
      const stale: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.includes('trending') || k.includes('explore_charts') || k.includes('top_charts'))) stale.push(k);
      }
      stale.forEach((k) => { try { localStorage.removeItem(k); } catch { /* noop */ } });
    } catch { /* noop */ }
  }, []);

  // Sync navigation state to localStorage on every change. The persisted
  // window keeps index alignment (idx - start) so restores point at the
  // same entry even when the history exceeds the persist limit.
  useEffect(() => {
    try {
      const { history, index } = windowHistoryForPersist(navHistory, navHistoryIndex);
      localStorage.setItem(
        'sadda_nav_state',
        JSON.stringify({
          currentView,
          activePlaylistId,
          activeArtistName,
          activeArtistTarget,
          activeAlbumData,
          activeTrackData,
          activeMixData,
          navHistory: history,
          navHistoryIndex: index,
        })
      );
    } catch { }
  }, [currentView, activePlaylistId, activeArtistName, activeArtistTarget, activeAlbumData, activeTrackData, activeMixData, navHistory, navHistoryIndex]);

  const navigateTo = useCallback((
    view: NavView,
    playlistId: string | null = null,
    artistName: string | null = null,
    albumData: AlbumTarget | null = null,
    trackData: Track | null = null,
    artistTarget: ArtistTarget | null = null,
    mixData: DailyMixData | null = null
  ) => {
    // Reads the live stack through the ref: referentially stable, yet never
    // stale — same-tick double navigations both reach the reducer in order.
    const { navHistory, navHistoryIndex } = navStateRef.current;
    const current = navHistory[navHistoryIndex];
    const resolvedArtistTarget = artistTarget || (artistName ? { name: artistName } : null);
    const entry: NavHistoryEntry = {
      view,
      activePlaylistId: playlistId,
      activeArtistName: artistName,
      activeArtistTarget: resolvedArtistTarget,
      activeAlbumData: albumData,
      activeTrackData: trackData,
      activeMixData: mixData,
    };
    // Defense in depth: never push an entry that would render blank.
    if (!isValidEntry(entry)) {
      if (import.meta.env.DEV) console.warn(`[Navigation] blocked invalid entry for view "${view}" — redirecting home`, entry);
      log.warn(`[Navigation] blocked invalid entry, redirecting home`, { view, entry });
      dispatchNav({ type: 'NAVIGATE', entry: { ...HOME_ENTRY } });
      return;
    }
    if (isSameEntry(current, entry)) return;

    const pageDetails = [
      `view: "${view}"`,
      artistName ? `artist: "${artistName}" (id: ${resolvedArtistTarget?.id || 'none'})` : null,
      playlistId ? `playlistId: "${playlistId}"` : null,
      albumData ? `album: "${albumData.artist} - ${albumData.album}" (id: ${albumData.id || 'none'})` : null,
      trackData ? `track: "${trackData.a} - ${trackData.t}"` : null,
    ].filter(Boolean).join(', ');

    devLog(`%c[Navigation Redirect] ➔ ${pageDetails}`, 'color: #38bdf8; font-weight: bold;');
    log.info(`[Navigation Redirect] ➔ ${pageDetails}`, { view, playlistId, artistName, albumData, trackData, artistTarget: resolvedArtistTarget });

    // Atomic: view + entities + history update together in the reducer
    // (dedup + id-upgrade re-checked authoritatively inside).
    dispatchNav({ type: 'NAVIGATE', entry });
  }, []);

  const applyViewSwitch = useCallback((view: NavView, action: 'NAVIGATE' | 'REPLACE') => {
    // Plain view switches keep whatever entity was already active.
    // Detail views with a missing entity can never render — go home
    // (dev warning only) instead of landing on a blank page.
    const s = navStateRef.current;
    const entry: NavHistoryEntry = {
      view,
      activePlaylistId: view === 'playlist' ? s.activePlaylistId : null,
      activeArtistName: view === 'artist' ? s.activeArtistName : null,
      activeArtistTarget: view === 'artist' ? s.activeArtistTarget : null,
      activeAlbumData: view === 'album' ? s.activeAlbumData : null,
      activeTrackData: view === 'track' ? s.activeTrackData : null,
      activeMixData: view === 'mix' ? s.activeMixData : null,
    };
    if (!isValidEntry(entry)) {
      if (import.meta.env.DEV) console.warn(`[Navigation] "${view}" has no entity — going home instead of a blank view`);
      dispatchNav({ type: action, entry: { ...HOME_ENTRY } });
      return;
    }
    dispatchNav({ type: action, entry });
  }, []);

  const setCurrentView = useCallback((view: NavView) => {
    applyViewSwitch(view, 'NAVIGATE');
  }, [applyViewSwitch]);

  /** Swap the current entry in place — search keystrokes never spam history. */
  const replaceCurrentView = useCallback((view: NavView) => {
    applyViewSwitch(view, 'REPLACE');
  }, [applyViewSwitch]);

  const activePlaylistIdRef = useRef(activePlaylistId);
  useEffect(() => { activePlaylistIdRef.current = activePlaylistId; }, [activePlaylistId]);

  const setActivePlaylistId = useCallback((id: string | null | ((prev: string | null) => string | null)) => {
    dispatchNav({
      type: 'SET_PLAYLIST_ID',
      id: typeof id === 'function' ? (id as (prev: string | null) => string | null)(activePlaylistIdRef.current) : id,
    });
  }, []);

  const openArtistPage = useCallback((target: string | ArtistTarget) => {
    if (!target) return;
    const artistObj: ArtistTarget = typeof target === 'string' ? { name: target } : target;
    const name = artistObj.name.trim();
    if (!name) return;
    navigateTo('artist', null, name, null, null, artistObj);
  }, [navigateTo]);

  const openAlbumPage = useCallback((
    target: string | AlbumTarget,
    albumName?: string,
    releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation'
  ) => {
    if (!target) return;
    const albumObj: AlbumTarget = typeof target === 'string'
      ? { artist: target, album: albumName || '', type: releaseType }
      : { ...target, album: target.album || target.name || albumName || '', type: target.type || releaseType };

    if (!albumObj.artist || !albumObj.album) return;
    navigateTo('album', null, null, albumObj, null);
  }, [navigateTo]);

  const openTrackPage = useCallback((track: Track) => {
    if (!track) return;
    navigateTo('track', null, null, null, track);
  }, [navigateTo]);

  const openPlaylist = useCallback((id: string) => {
    navigateTo('playlist', id);
  }, [navigateTo]);

  const openMix = useCallback((mix: DailyMixData) => {
    if (!mix) return;
    navigateTo('mix', null, null, null, null, null, mix);
  }, [navigateTo]);

  const openSharedPlaylist = useCallback((shared: SharedPlaylistResult) => {
    // Library owns the import (its playlists state); navigate once committed.
    // No setTimeout needed anymore — the reducer applies sequentially, so
    // same-tick navigations can no longer clobber each other.
    const listId = libraryBridge.current?.ensureSharedPlaylist(shared) ?? null;
    if (listId) navigateTo('playlist', listId);
  }, [navigateTo]);

  const goBack = useCallback(() => {
    // Log optimistically from the live ref; the reducer skips invalid
    // entries authoritatively so Back never lands on a blank view.
    const { navHistory, navHistoryIndex } = navStateRef.current;
    const prevIdx = nearestValid(navHistory, navHistoryIndex - 1, -1);
    if (prevIdx >= 0) {
      const target = navHistory[prevIdx];
      const targetSummary = target.activeArtistName || target.activePlaylistId || target.activeAlbumData?.album || target.activeTrackData?.t || target.view;
      devLog(`%c[Navigation] ⬅ Back to view: "${target.view}" (${targetSummary})`, 'color: #a78bfa; font-weight: bold;');
      log.info(`[Navigation] ⬅ Back to view: "${target.view}"`, target);
      dispatchNav({ type: 'BACK' });
    }
  }, []);

  const goForward = useCallback(() => {
    const { navHistory, navHistoryIndex } = navStateRef.current;
    const nextIdx = nearestValid(navHistory, navHistoryIndex + 1, 1);
    if (nextIdx >= 0) {
      const target = navHistory[nextIdx];
      const targetSummary = target.activeArtistName || target.activePlaylistId || target.activeAlbumData?.album || target.activeTrackData?.t || target.view;
      devLog(`%c[Navigation] ➡ Forward to view: "${target.view}" (${targetSummary})`, 'color: #a78bfa; font-weight: bold;');
      log.info(`[Navigation] ➡ Forward to view: "${target.view}"`, target);
      dispatchNav({ type: 'FORWARD' });
    }
  }, []);

  const canGoBack = nearestValid(navHistory, navHistoryIndex - 1, -1) >= 0;
  const canGoForward = nearestValid(navHistory, navHistoryIndex + 1, 1) >= 0;

  // Event-time mirrors for scrobble attribution (Playback) and deletion (Library).
  const activeArtistNameRef = useRef(activeArtistName);
  useEffect(() => { activeArtistNameRef.current = activeArtistName; }, [activeArtistName]);
  const activeAlbumDataRef = useRef(activeAlbumData);
  useEffect(() => { activeAlbumDataRef.current = activeAlbumData; }, [activeAlbumData]);

  // ── Search state ────────────────────────────────────────────────────────
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [searchArtists, setSearchArtists] = useState<Array<{ name: string; image: string; listeners?: string; id?: string }>>([]);
  const [searchAlbums, setSearchAlbums] = useState<CatalogAlbumItem[]>([]);
  const [searchPlaylist, setSearchPlaylist] = useState<SharedPlaylistResult | null>(null);
  const [sectionedSearch, setSectionedSearch] = useState<UnifiedSearchSectionedResponse | null>(null);
  const [didYouMean, setDidYouMean] = useState<FuzzyCorrection | null>(null);
  const searchAccount = useOptionalUser()?.user.id ?? 'local';
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNonce, setSearchNonce] = useState(0);
  const retrySearch = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: accountQueryKey(searchAccount, 'search-results'), refetchType: 'none' });
    setSearchNonce((n) => n + 1);
  }, [searchAccount]);
  const searchRequestIdRef = useRef(0);
  useLayoutEffect(() => {
    searchRequestIdRef.current += 1;
    setSearchResults([]);
    setSearchArtists([]);
    setSearchAlbums([]);
    setSearchPlaylist(null);
    setSectionedSearch(null);
    setDidYouMean(null);
    setSearchError(null);
  }, [searchAccount]);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sadda_sidebar_collapsed');
      if (saved !== null) return JSON.parse(saved);
    } catch { }
    return false;
  });

  const toggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem('sadda_sidebar_collapsed', JSON.stringify(next)); } catch { }
      return next;
    });
  }, []);

  // Search History with localStorage persistence
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('sadda_search_history');
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed)) return cleanSearchHistory(parsed);
      }
    } catch { }
    return [];
  });

  useEffect(() => {
    try { localStorage.setItem('sadda_search_history', JSON.stringify(searchHistory)); } catch { }
  }, [searchHistory]);

  const addSearchHistory = useCallback((q: string) => {
    // A no-op returns the same reference, so no state change follows.
    setSearchHistory((prev) => pushSearchHistory(prev, q));
  }, []);

  // History only records committed searches: Enter (Topbar) or an idle pause
  // after typing. Recording every debounced keystroke stored partial queries
  // ("ad", "adele hell") that then polluted Recent Searches and the backend's
  // did-you-mean candidates.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) return;
    const timer = setTimeout(() => addSearchHistory(q), SEARCH_HISTORY_COMMIT_MS);
    return () => clearTimeout(timer);
  }, [searchQuery, addSearchHistory]);

  // Mirror of searchHistory for the search effect: passed to the backend as
  // intent context, but must NOT be a dep of the search effect (otherwise
  // addSearchHistory → searchHistory change → re-search → infinite loop).
  const searchHistoryRef = useRef<string[]>([]);
  useEffect(() => { searchHistoryRef.current = searchHistory; }, [searchHistory]);

  const removeSearchHistory = useCallback((q: string) => {
    setSearchHistory((prev) => prev.filter((item) => item !== q));
  }, []);

  const clearSearchHistory = useCallback(() => {
    setSearchHistory([]);
  }, []);

  const setSearchQueryCb = useCallback((q: string) => setSearchQuery(q), []);

  // Live Music Search with Intent Engine, Fuzzy Correction & Cross-Source Deduplication
  useEffect(() => {
    const requestId = searchRequestIdRef.current + 1;
    searchRequestIdRef.current = requestId;
    const isLatestSearch = () => searchRequestIdRef.current === requestId;

    const applySearchPayload = (
      tracks: Track[],
      artists: Array<{ name: string; image: string; listeners?: string; id?: string }> = [],
      albums: CatalogAlbumItem[] = [],
      historyQuery?: string,
      sectioned?: UnifiedSearchSectionedResponse | null,
      correction?: FuzzyCorrection | null
    ) => {
      if (!isLatestSearch()) return false;
      const sanitizedTracks = tracks.map(cleanTrackMetadata);
      // Explicit-content filter (Settings → Hide explicit): drop explicit
      // tracks at the single choke point so every search surface stays
      // consistent. Read live per search so toggles apply immediately.
      let hideExplicit = false;
      try { hideExplicit = localStorage.getItem('sadda_hide_explicit') === 'true'; } catch { /* noop */ }
      const visibleTracks = hideExplicit ? sanitizedTracks.filter((t) => !t.explicit) : sanitizedTracks;
      const sanitizedArtists = artists.filter((a) => isLegitArtist(a.name));
      const sanitizedAlbums = albums.map((alb) => ({
        ...alb,
        artist: isLegitArtist(alb.artist) ? alb.artist : 'Unknown Artist',
      }));
      // Perf F13: results paint as a transition — interruptible by new input.
      // The request-id guard above stays the correctness gate for ordering.
      startTransition(() => {
        setSearchResults(visibleTracks);
        setSearchArtists(sanitizedArtists);
        setSearchAlbums(sanitizedAlbums);
        setSearchPlaylist(null);
        setSectionedSearch(sectioned || null);
        setDidYouMean(correction || null);
        setSearchError(null);
        setIsSearching(false);
      });
      log.info('Search results arrived', {
        query: historyQuery || deferredSearchQuery,
        tracks: sanitizedTracks.length,
        artists: sanitizedArtists.length,
        albums: sanitizedAlbums.length,
        hasTopResult: !!sectioned?.top_result,
        didYouMean: correction?.corrected_query
      });
      return true;
    };

    if (!deferredSearchQuery.trim()) {
      setSearchResults([]);
      setSearchArtists([]);
      setSearchAlbums([]);
      setSearchPlaylist(null);
      setSectionedSearch(null);
      setDidYouMean(null);
      setSearchError(null);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    // Debounce at 200ms as requested
    const timeout = setTimeout(async () => {
      const rawQuery = deferredSearchQuery.trim();
      const parsed = parseCatalogQuery(rawQuery);
      const q = parsed.invalid ? '' : parsed.text || parsed.filters.filter(filter => filter.field !== 'tag').map(filter => filter.value).join(' ');
      if (!q) {
        applySearchPayload([], [], []);
        return;
      }

      if (isTauriEnvironment() && parseSpotifyBrowseLink(q)) {
        applySearchPayload([], [], [], q);
        return;
      }

      const searchScope = accountQueryKey(searchAccount, 'search-results');
      const readLink = <T,>(load: (signal: AbortSignal) => Promise<T>) => fetchTransientQuery(searchScope, load);
      const directLink = /(?:https?:\/\/|(?:youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|bandcamp\.com)\/|spotify:)/i.test(q) || !!parseSaddaPlaylistLink(q);
      const cacheKey = [...searchScope, q.toLowerCase()];
      const cachedState = directLink ? undefined : queryClient.getQueryState<SearchCacheEntry>(cacheKey);
      const cached = cachedState && !cachedState.isInvalidated && Date.now() - cachedState.dataUpdatedAt < SEARCH_STALE_TIME
        ? cachedState.data : undefined;
      if (cached) {
        log.info('Search cache hit', { query: q });
        applySearchPayload(cached.tracks, cached.artists, cached.albums, q, cached.sectioned, cached.didYouMean);
        return;
      }

      log.info('Search started', { query: q });

      // 1. YouTube Link Handler
      if (q.includes('youtube.com') || q.includes('youtu.be')) {
        try {
          const ytTracks = await readLink(() => TauriBackendService.searchTracks(q));
          if (ytTracks && ytTracks.length > 0) {
            applySearchPayload(ytTracks.map(cleanTrackMetadata), [], [], q);
            return;
          }
        } catch (err) {
          log.warn('YouTube link resolution failed', err);
        }
      }

      // 1b. Bandcamp Link Handler (via unified yt-dlp extractor)
      if (TauriBackendService.isBandcampUrl(q)) {
        try {
          const resolved = await readLink(() => TauriBackendService.resolveStreamUrl(q));
          if (resolved && resolved.streamUrl) {
            const durSec = resolved.durationSec && resolved.durationSec > 0 ? Math.floor(resolved.durationSec) : undefined;
            const { artist: cleanA, title: cleanT } = extractRealArtistAndTitle(resolved.artist, resolved.title);
            const bcTrack: Track = cleanTrackMetadata({
              id: `bandcamp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
              t: cleanT || resolved.title || q,
              a: cleanA || 'Unknown Artist',
              d: bcDuration(resolved.durationSec),
              album: undefined,
              durationSec: durSec,
              coverUrl: resolved.thumbnail || undefined,
              audioUrl: resolved.streamUrl,
            });
            applySearchPayload([bcTrack], [], [], q);
            return;
          }
        } catch (err) {
          log.warn('Bandcamp link resolution failed', err);
        }
      }

      // 2. SoundCloud Link Handler
      if (SoundCloudService.isSoundCloudUrl(q)) {
        try {
          const scData = await readLink(() => SoundCloudService.resolveSoundCloudLink(q));
          if (scData && scData.tracks.length > 0) {
            applySearchPayload(scData.tracks.map(cleanTrackMetadata), [], [], q);
            return;
          }
        } catch (err) {
          log.warn('SoundCloud link resolution failed', err);
        }
      }

      // 3. Spotify Track / Album / Playlist Link Handler
      const lowerQ = q.toLowerCase();
      if (lowerQ.includes('spotify.com') || lowerQ.startsWith('spotify:')) {
        try {
          if (lowerQ.includes('/track/') || lowerQ.startsWith('spotify:track:')) {
            const trackId = q.split(/\/track\//i)[1]?.split('?')[0]?.split('/')[0] || q.replace('spotify:track:', '');
            if (trackId) {
              const spTrack = await readLink(() => TauriBackendService.resolveSpotifyWebTrack(trackId));
              if (spTrack) {
                const cleaned = cleanTrackMetadata(spTrack);
                applySearchPayload([cleaned], [], [], q);
                return;
              }
            }
          } else if (lowerQ.includes('/playlist/') || lowerQ.includes('/album/') || lowerQ.startsWith('spotify:playlist:') || lowerQ.startsWith('spotify:album:')) {
            const { details, tracks: spTracks } = await readLink(async () => {
              const details = await TauriBackendService.fetchSpotifyPlaylistDetails(q);
              return { details, tracks: details?.tracks || await TauriBackendService.fetchSpotifyPlaylist(q) };
            });
            if (spTracks && spTracks.length > 0) {
              const isAlbum = lowerQ.includes('/album/') || lowerQ.startsWith('spotify:album:');
              const rawPlaylistTitle = (details?.title || '').trim().toLowerCase();

              const cleanedTracks = spTracks.map(cleanTrackMetadata).map(tr => {
                if (!isAlbum && rawPlaylistTitle && tr.album && tr.album.trim().toLowerCase() === rawPlaylistTitle) {
                  return { ...tr, album: undefined };
                }
                return tr;
              });

              const first = cleanedTracks[0];
              const albumTitle = details?.title || (first.album && !first.album.toLowerCase().includes('spotify') ? first.album : (isAlbum ? first.t : 'Playlist'));
              const coverUrl = details?.coverUrl || first.coverUrl || '';
              const albumItem: CatalogAlbumItem[] = isAlbum ? [{
                id: `sp_album_${Date.now()}`,
                name: albumTitle,
                artist: isLegitArtist(first.a) ? first.a : 'Unknown Artist',
                coverUrl: coverUrl
              }] : [];

              applySearchPayload(cleanedTracks, [], albumItem, q);

              const trackFallbackCover = isAlbum ? coverUrl : undefined;
              void readLink(() => enrichTracksWithArtwork(cleanedTracks, trackFallbackCover)).then((enriched) => {
                applySearchPayload(enriched, [], albumItem, q);
              }).catch((err) => log.debug('Search artwork enrichment failed', err));

              return;
            }
          }
        } catch (err) {
          log.warn('Spotify link resolution failed', err);
        }
      }

      // 4. Sadda Shared Playlist Link Handler
      const saddaPlaylistId = parseSaddaPlaylistLink(q);
      if (saddaPlaylistId) {
        try {
          const shared = await readLink(signal => resolveSharedPlaylistFromLink(q, signal));
          if (shared && shared.tracks.length > 0) {
            log.info('Sadda playlist link resolved', { playlistId: saddaPlaylistId, tracks: shared.tracks.length });
            if (applySearchPayload(shared.tracks.map(cleanTrackMetadata), [], [], q)) setSearchPlaylist(shared);
            return;
          }
          log.warn('Sadda playlist link not found on backend', { playlistId: saddaPlaylistId });
        } catch (err) {
          log.warn('Sadda playlist link resolution failed', err);
        }
      }

      // 5. Unified Intent-Based Search Engine (Tauri Rust backend)
      const executeSearch = async (): Promise<SearchCacheEntry> => {
        const unifiedSectioned = await TauriBackendService.searchUnified(q, searchHistoryRef.current);
        if (unifiedSectioned) {
          const sectionedTracks = (unifiedSectioned.tracks || []).map(cleanTrackMetadata);
          const sectionedArtists = (unifiedSectioned.artists || []).map(a => ({
            name: a.name,
            image: a.image || '',
            listeners: a.listeners,
            id: a.id,
          }));
          const sectionedAlbums: CatalogAlbumItem[] = (unifiedSectioned.albums || []).map(alb => ({
            id: alb.id || `sp_album_${alb.name}`,
            name: alb.name,
            artist: alb.artist,
            coverUrl: alb.cover_url || '',
            releaseDate: alb.release_year,
          }));

          return {
            sectioned: unifiedSectioned,
            tracks: sectionedTracks,
            artists: sectionedArtists,
            albums: sectionedAlbums,
            didYouMean: unifiedSectioned.did_you_mean || null,
            fromUnified: true,
          };
        }

        // Fallback for Web environment: parallel multi-source dispatch + client composite scoring
        const [spotifyResults, ytMusicTracks, scTracks, metadataResult] = await Promise.all([
          TauriBackendService.searchSpotify(q).catch(() => ({ tracks: [], artists: [], albums: [] })),
          TauriBackendService.searchTracks(q).catch(() => []),
          TauriBackendService.searchSoundCloudTracks(q).catch(() => []),
          searchCatalogMusic(q).catch(() => ({ tracks: [], artists: [], albums: [] })),
        ]);

        const spTracks: Track[] = (spotifyResults?.tracks || []);

        const rawCandidates: RawTrackInput[] = [
          ...spTracks.map(t => ({
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.coverUrl,
            audio_url: t.audioUrl,
            duration_sec: t.durationSec,
            source_platform: 'spotify'
          })),
          ...ytMusicTracks.map(t => ({
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.coverUrl,
            audio_url: t.audioUrl,
            duration_sec: t.durationSec,
            // searchTracks merges Spotify + YouTube Music; derive platform per-track
            source_platform: t.id?.startsWith('sp_') ? 'spotify'
              : t.id?.startsWith('dz_') ? 'deezer'
              : 'youtube'
          })),
          ...scTracks.map(t => ({
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.coverUrl,
            audio_url: t.audioUrl,
            duration_sec: t.durationSec,
            source_platform: 'soundcloud'
          })),
          ...metadataResult.tracks.map(t => ({
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.coverUrl,
            audio_url: t.audioUrl,
            duration_sec: t.durationSec,
            source_platform: t.id?.startsWith('dz_') ? 'deezer' : t.id?.startsWith('it_') ? 'itunes' : 'catalog'
          })),
        ];

        const resolvedEntities = await TauriBackendService.resolveTracksIdentities(rawCandidates);
        const fusedTracks = fuseAndDeduplicateTracks(resolvedEntities);
        const rankedTracks = scoreAndRankTracks(q, fusedTracks);

        const combinedArtists = [
          ...(spotifyResults?.artists || []).map((art: { name?: string; image?: string; imageUrl?: string; listeners?: string }) => ({
            name: art.name || 'Unknown Artist',
            image: art.image || art.imageUrl || '',
            listeners: art.listeners || undefined,
          })),
          ...metadataResult.artists,
        ];

        const combinedAlbums: CatalogAlbumItem[] = [
          ...(spotifyResults?.albums || []).map((alb: { id?: string; name?: string; artist?: string; cover_url?: string; coverUrl?: string }) => ({
            id: alb.id,
            name: alb.name || 'Unknown Album',
            artist: alb.artist || 'Unknown Artist',
            coverUrl: alb.cover_url || alb.coverUrl || '',
          })),
          ...metadataResult.albums,
        ];

        const seenArtistNames = new Set<string>();
        const uniqueArtists = combinedArtists.filter(art => {
          const lc = art.name.toLowerCase();
          if (seenArtistNames.has(lc)) return false;
          seenArtistNames.add(lc);
          return true;
        });

        const seenAlbumKeys = new Set<string>();
        const uniqueAlbums = combinedAlbums.filter(alb => {
          const key = `${alb.name.toLowerCase()}_${alb.artist.toLowerCase()}`;
          if (seenAlbumKeys.has(key)) return false;
          seenAlbumKeys.add(key);
          return true;
        });

        // Assemble client sectioned fallback
        const topEntity = rankedTracks.length > 0
          ? { type: 'Track' as const, item: rankedTracks[0] }
          : uniqueArtists.length > 0
          ? { type: 'Artist' as const, item: { name: uniqueArtists[0].name, image: uniqueArtists[0].image, score: 90 } }
          : null;

        const clientSectioned: UnifiedSearchSectionedResponse = {
          query: q,
          normalized_query: q.toLowerCase(),
          top_result: topEntity,
          artists: uniqueArtists.slice(0, 5).map(a => ({ name: a.name, image: a.image, listeners: a.listeners, score: 85 })),
          tracks: rankedTracks.slice(0, 10),
          albums: uniqueAlbums.slice(0, 6).map(a => ({ name: a.name, artist: a.artist, cover_url: a.coverUrl, score: 80 })),
          did_you_mean: null
        };

        return { sectioned: clientSectioned, tracks: rankedTracks, artists: uniqueArtists, albums: uniqueAlbums, didYouMean: null };
      };

      if (!isLatestSearch()) return;
      let initialPending = true;
      log.time('search.unified');
      try {
        if (isTauriEnvironment()) {
          const preview = directLink ? readLink(() => TauriBackendService.searchYouTubeMusicWeb(q, 12))
            : queryClient.fetchQuery({
              queryKey: [...cacheKey, 'preview'], queryFn: () => TauriBackendService.searchYouTubeMusicWeb(q, 12),
              staleTime: 60_000, gcTime: 60_000,
            });
          void preview.then(tracks => {
            if (initialPending && isLatestSearch() && tracks.length) applySearchPayload(tracks, [], []);
          }).catch(() => { /* The full catalog search can still complete. */ });
        }
        const result = await (directLink ? readLink(executeSearch) : queryClient.fetchQuery({
          queryKey: cacheKey, queryFn: executeSearch, staleTime: SEARCH_STALE_TIME, gcTime: SEARCH_STALE_TIME,
        }));
        const applied = applySearchPayload(result.tracks, result.artists, result.albums, q, result.sectioned, result.didYouMean);
        const top = result.fromUnified && result.tracks[0];
        if (applied && top) {
          const confidence = typeof top.artistConfidence === 'number'
            ? top.artistConfidence : top.confidence === 'high' ? 1 : 0.35;
          if (confidence >= 0.75) TauriBackendService.prefetchAudioStream(top);
        }
      } catch (err) {
        log.warn('Search execution failed', err);
        if (isLatestSearch()) {
          setSearchResults([]);
          setSearchArtists([]);
          setSearchAlbums([]);
          setSectionedSearch(null);
          setDidYouMean(null);
          setSearchError(err instanceof Error && err.message ? err.message : 'Search failed');
        }
      } finally {
        initialPending = false;
        log.timeEnd('search.unified');
        if (isLatestSearch()) setIsSearching(false);
      }
    }, 200);

    return () => {
      clearTimeout(timeout);
      if (isLatestSearch()) searchRequestIdRef.current += 1;
    };
    // NOTE: searchHistory intentionally NOT a dep — it changes as searches
    // are committed and must not trigger a re-search. History context is
    // read via searchHistoryRef instead.
  }, [deferredSearchQuery, searchNonce, searchAccount]);

  const openSoundCloudUserProfile = useCallback((userIdentifier: string, username?: string) => {
    const raw = (userIdentifier || username || '').trim();
    if (!raw) return;
    const target = raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('sc:') ? raw : `sc:${raw}`;
    devLog(`%c[SoundCloud Redirect] ➔ Creator Profile: "${target}"`, 'color: #ff5500; font-weight: bold;');
    log.info('Navigating to in-app SoundCloud creator page:', { target });
    openArtistPage(target);
  }, [openArtistPage]);

  const inspectArtist = useCallback((target: string | Track | ArtistTarget, fallbackTrack?: Track) => {
    if (!target) return;
    // 1. If target is ArtistTarget (from search/discography card)
    if (typeof target === 'object' && 'name' in target && !('t' in target)) {
      openArtistPage(target as ArtistTarget);
      return;
    }

    const track: Track | null = typeof target === 'object' && 't' in target ? (target as Track) : (fallbackTrack || null);
    const artistStr = typeof target === 'string' ? target.trim() : (track?.a || '').trim();

    if (track) {
      const source = getTrackSource(track);
      if (source.id === 'soundcloud' || isSoundCloudTrack(track)) {
        // Direct SoundCloud track uploader/creator navigation
        const rawTarget = (
          track.uploaderUrl ||
          track.uploaderName ||
          track.originalUploader ||
          track.a ||
          artistStr
        ).trim();
        const uploaderTarget = rawTarget.startsWith('http://') || rawTarget.startsWith('https://') || rawTarget.startsWith('sc:')
          ? rawTarget
          : `sc:${rawTarget}`;

        devLog(`%c[SoundCloud Track Redirect] ➔ Track "${track.t}" by "${track.a}" ➔ Creator: "${uploaderTarget}"`, 'color: #ff5500; font-weight: bold;');
        log.info('Navigating to in-app SoundCloud creator profile from SoundCloud track:', { uploaderTarget, artist: track.a });
        openArtistPage({ id: uploaderTarget, name: track.a || artistStr, source: 'soundcloud' });
        return;
      }

      // Thread every piece of source identity we have into the ArtistTarget so
      // downstream consumers (nav dedup, cache keys, follow state) can key off
      // a real id instead of colliding same-name artists.
      const srcInfo = getTrackSource(track);
      const isSpTrack = track.id?.startsWith('sp_') || track.sourcePlatform === 'spotify';
      const trackSource =
        isSpTrack ? 'spotify' :
        srcInfo.id === 'soundcloud' ? 'soundcloud' :
        srcInfo.id === 'deezer' ? 'deezer' :
        srcInfo.id === 'youtube' ? 'youtube' : undefined;
      // A click on one name of a multi-artist credit opens THAT artist, with its
      // own linked id. Before, it always opened the whole credit / primary id.
      const clicked = typeof target === 'string' ? pickTrackArtist(track, artistStr) : null;
      const targetArtist = clicked ? clicked.name : (track.canonicalArtist || track.a || artistStr);
      const artistIdFromTrack = (clicked ? clicked.id : track.artistId)
        || (srcInfo.id === 'soundcloud' ? (track.uploaderUrl || track.uploaderName || track.originalUploader) : undefined);
      devLog(`%c[Artist Redirect] ➔ Track "${track.t}" ➔ Canonical Artist: "${targetArtist}"${artistIdFromTrack ? ` (id: ${artistIdFromTrack})` : ' (no id — name-keyed)'}`, 'color: #10b981; font-weight: bold;');
      openArtistPage({
        id: artistIdFromTrack?.trim() || undefined,
        name: targetArtist,
        avatar: track.coverUrl,
        source: trackSource,
      });
      return;
    }

    // String-only fallback:
    if (!artistStr) return;
    devLog(`%c[Artist Redirect] ➔ String Target: "${artistStr}"`, 'color: #3b82f6; font-weight: bold;');
    openArtistPage({ name: artistStr });
  }, [openArtistPage]);

  const inspectAlbum = useCallback((
    artistOrTarget: string | AlbumTarget,
    albumName?: string,
    releaseType?: 'Album' | 'Single' | 'EP' | 'Compilation'
  ) => {
    openAlbumPage(artistOrTarget, albumName, releaseType);
  }, [openAlbumPage]);

  const navValue = useMemo<NavigationValue>(() => ({
    currentView,
    activePlaylistId,
    activeArtistName,
    activeArtistTarget,
    activeAlbumData,
    activeTrackData,
    activeMixData,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    searchQuery,
    setSearchQuery: setSearchQueryCb,
    searchResults,
    searchArtists,
    searchAlbums,
    searchPlaylist,
    sectionedSearch,
    didYouMean,
    searchError,
    retrySearch,
    isSearching,
    openSharedPlaylist,
    isSidebarCollapsed,
    toggleSidebar,
    setCurrentView,
    replaceCurrentView,
    openPlaylist,
    openMix,
    openArtistPage,
    openSoundCloudUserProfile,
    openAlbumPage,
    openTrackPage,
    inspectArtist,
    inspectAlbum,
    searchHistory,
    addSearchHistory,
    removeSearchHistory,
    clearSearchHistory,
    activePlaylistIdRef,
    activeArtistNameRef,
    activeAlbumDataRef,
    setActivePlaylistId,
  }), [
    currentView, activePlaylistId, activeArtistName, activeArtistTarget, activeAlbumData,
    activeTrackData, activeMixData, canGoBack, canGoForward, goBack, goForward, searchQuery, setSearchQueryCb,
    searchResults, searchArtists, searchAlbums, searchPlaylist, sectionedSearch, didYouMean,
    searchError, retrySearch, isSearching, openSharedPlaylist, isSidebarCollapsed, toggleSidebar,
    setCurrentView, replaceCurrentView, openPlaylist, openMix, openArtistPage, openSoundCloudUserProfile, openAlbumPage,
    openTrackPage, inspectArtist, inspectAlbum, searchHistory, addSearchHistory,
    removeSearchHistory, clearSearchHistory, activePlaylistIdRef, activeArtistNameRef,
    activeAlbumDataRef, setActivePlaylistId,
  ]);

  return <NavigationContext.Provider value={navValue}>{children}</NavigationContext.Provider>;
};