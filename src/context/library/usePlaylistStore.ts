import { useState, useEffect, useRef, useCallback } from 'react';

import { Playlist } from '../../types';

import { TauriBackendService } from '../../utils/tauriBackend';

import { LEGACY_PLAYLISTS_KEY, getPlaylistsStorageKey, getPlaylistArtworkCacheKey, sanitizePlaylists, getStoredAuthUserId, createDebouncedWriter,  } from '../../utils/playlistStorage';
import { showToast } from './toast';

/** Perf F12: kv_store key for the full playlist JSON (account-scoped by user_id). */
const PLAYLISTS_KV_KEY = 'playlists-full';

import { useNavigation } from '../NavigationContext';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function usePlaylistStore({ activeUserId, activeUserIdKey }: { activeUserId: string | null; activeUserIdKey: string }) {
  const { setActivePlaylistId } = useNavigation();
  // ── Playlists state + storage ────────────────────────────────────────────
  const activePlaylistUserIdRef = useRef<string | null>(activeUserId);
  const isPlaylistsHydratedRef = useRef<boolean>(false);
  const playlistsLocalFitsRef = useRef<boolean>(true);

  // Perf F12: quota toast is throttled — one notice until a write succeeds.
  const quotaToastShownRef = useRef(false);
  const notifyQuotaFailure = useCallback(() => {
    if (quotaToastShownRef.current) return;
    quotaToastShownRef.current = true;
    try {
      showToast('Storage full — playlists are kept in the app database only', 'error');
    } catch { /* toast unavailable — log already covers it */ }
  }, []);

  const writePlaylistsThrough = useCallback((list: Playlist[], userIdOverride?: string | null) => {
    const userId = userIdOverride !== undefined ? userIdOverride : activePlaylistUserIdRef.current;
    if (!userId) return;
    const storageKey = getPlaylistsStorageKey(userId);
    let json: string | null = null;
    try {
      json = JSON.stringify(list);
    } catch (e) {
      log.warn('Playlists serialize failed, persisting skeleton', e);
    }
    // Perf F12: local write failure is tracked; the kv mirror below decides
    // whether the user must be told (toast) or the SQLite copy suffices.
    let localFailed = false;
    if (json !== null) {
      // Perf F12: full JSON mirrors to the account-scoped kv_store (was a
      // same-shaped write to app_settings on every mutation).
      void TauriBackendService.kvSet(userId, PLAYLISTS_KV_KEY, json).then((ok) => {
        if (ok) {
          quotaToastShownRef.current = false;
        } else if (localFailed) {
          log.warn('Playlists persist failed in localStorage AND kv_store');
          notifyQuotaFailure();
        }
      }).catch((err) => {
        log.warn('kv_store write failed for playlists', err);
        if (localFailed) notifyQuotaFailure();
      });
    }
    if (json === null || !playlistsLocalFitsRef.current) {
      if (json !== null && json.length < 3_000_000) playlistsLocalFitsRef.current = true;
      else return;
    }
    if (json.length > 4_500_000) {
      playlistsLocalFitsRef.current = false;
      try {
        const skeleton = list.map((p) => ({
          id: p.id,
          title: p.title,
          titleAr: p.titleAr,
          desc: p.desc,
          descAr: p.descAr,
          coverUrl: p.coverUrl,
          tracks: [],
          customTracks: [],
          folderId: p.folderId,
          createdAt: p.createdAt,
        }));
        localStorage.setItem(storageKey, JSON.stringify(skeleton));
      } catch {
        try { localStorage.removeItem(storageKey); } catch {}
      }
      return;
    }
    try {
      localStorage.setItem(storageKey, json);
    } catch (e) {
      try {
        const lightweight = list.map((p) => ({
          ...p,
          customTracks: (p.customTracks || []).map((t) => ({
            id: t.id,
            t: t.t,
            a: t.a,
            d: t.d,
            sourcePlatform: t.sourcePlatform,
            dateAdded: t.dateAdded,
          })),
        }));
        localStorage.setItem(storageKey, JSON.stringify(lightweight));
      } catch (innerErr) {
        try {
          const skeleton = list.map((p) => ({
            id: p.id,
            title: p.title,
            titleAr: p.titleAr,
            desc: p.desc,
            descAr: p.descAr,
            coverUrl: p.coverUrl,
            tracks: [],
            customTracks: [],
            folderId: p.folderId,
            createdAt: p.createdAt,
          }));
          localStorage.setItem(storageKey, JSON.stringify(skeleton));
          log.warn('LocalStorage quota exceeded even for lightweight; stored skeleton only', innerErr);
        } catch (finalErr) {
          playlistsLocalFitsRef.current = false;
          localFailed = true;
          try { localStorage.removeItem(storageKey); } catch {}
          log.warn('LocalStorage quota exceeded for playlists cache — cleared and using SQLite only', finalErr);
        }
      }
    }
  }, [notifyQuotaFailure]);

  // Perf F12: trailing-edge debounce (rapid mutations coalesce) + flush on
  // hide/unmount so the debounce never loses the last edit.
  const writeThroughRef = useRef(writePlaylistsThrough);
  writeThroughRef.current = writePlaylistsThrough;
  const persistWriterRef = useRef<ReturnType<typeof createDebouncedWriter<{ list: Playlist[]; userId: string }>> | null>(null);
  if (!persistWriterRef.current) {
    persistWriterRef.current = createDebouncedWriter<{ list: Playlist[]; userId: string }>(
      (args) => {
        writeThroughRef.current(args.list, args.userId);
      },
      800
    );
  }
  const savePlaylistsToStorage = useCallback((list: Playlist[], userIdOverride?: string | null) => {
    const userId = userIdOverride !== undefined ? userIdOverride : activePlaylistUserIdRef.current;
    if (!userId) return;
    persistWriterRef.current?.schedule({ list, userId });
  }, []);

  useEffect(() => {
    const flush = () => {
      try {
        persistWriterRef.current?.flush();
      } catch { /* noop */ }
    };
    // Named so cleanup can remove it: the inline listener used to outlive
    // every unmount/remount (StrictMode, account switch) and pile up.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, []);

  const [playlists, setPlaylists] = useState<Playlist[]>(() => {
    try {
      const bootUserId =
        activeUserId || (() => { try { return getStoredAuthUserId(); } catch { return null; } })();
      if (bootUserId) {
        const saved = localStorage.getItem(getPlaylistsStorageKey(bootUserId));
        if (saved) {
          const filtered = sanitizePlaylists(JSON.parse(saved));
          if (filtered.length > 0) return filtered;
        }
      }
    } catch { }
    return [];
  });

  // Load the active user's playlists whenever the account changes.
  useEffect(() => {
    let isMounted = true;
    const userId = activeUserId;
    activePlaylistUserIdRef.current = userId;
    isPlaylistsHydratedRef.current = false;

    if (!userId) {
      setPlaylists([]);
      setActivePlaylistId(null);
      isPlaylistsHydratedRef.current = true;
      return () => { isMounted = false; };
    }

    const storageKey = getPlaylistsStorageKey(userId);
    try {
      const cached = localStorage.getItem(storageKey);
      if (cached && isMounted) {
        const filtered = sanitizePlaylists(JSON.parse(cached));
        setPlaylists(filtered);
        setActivePlaylistId((prev: string | null) =>
          prev && filtered.some((p) => p.id === prev) ? prev : null
        );
      } else if (isMounted) {
        setPlaylists([]);
        setActivePlaylistId(null);
      }
    } catch {
      if (isMounted) {
        setPlaylists([]);
        setActivePlaylistId(null);
      }
    }

    (async () => {
      try {
        // Perf F12: kv_store first, legacy app_settings mirror as fallback.
        const sqlitePlaylists =
          (await TauriBackendService.kvGet(userId, PLAYLISTS_KV_KEY)) ??
          (await TauriBackendService.getAppSetting(storageKey));
        if (!isMounted) return;
        if (sqlitePlaylists) {
          const filtered = sanitizePlaylists(JSON.parse(sqlitePlaylists));
          setPlaylists(filtered);
          setActivePlaylistId((prev: string | null) =>
            prev && filtered.some((p) => p.id === prev) ? prev : null
          );
          savePlaylistsToStorage(filtered, userId);
        } else {
          let migrated: Playlist[] | null = null;
          try {
            const legacyRaw =
              localStorage.getItem(LEGACY_PLAYLISTS_KEY) ||
              (await TauriBackendService.getAppSetting(LEGACY_PLAYLISTS_KEY));
            if (legacyRaw) {
              const legacyFiltered = sanitizePlaylists(JSON.parse(legacyRaw));
              if (legacyFiltered.length > 0) migrated = legacyFiltered;
            }
          } catch { /* ignore migration failures */ }
          if (migrated && isMounted) {
            setPlaylists(migrated);
            savePlaylistsToStorage(migrated, userId);
          }
          try { localStorage.removeItem(LEGACY_PLAYLISTS_KEY); } catch { }
          try { localStorage.removeItem(`sadda_setting_${LEGACY_PLAYLISTS_KEY}`); } catch { }
        }
      } catch (err) {
        log.warn('Failed to hydrate playlists from SQLite:', err);
      } finally {
        if (isMounted) {
          isPlaylistsHydratedRef.current = true;
        }
      }
    })();
    return () => {
      isMounted = false;
    };
     
  }, [activeUserIdKey, savePlaylistsToStorage]);

  // Save the active user's playlists to both localStorage and SQLite DB.
  useEffect(() => {
    if (!isPlaylistsHydratedRef.current) return;
    const ownerId = activePlaylistUserIdRef.current;
    if (!ownerId) return;
    if (ownerId !== activeUserId) return;
    savePlaylistsToStorage(playlists, ownerId);
  }, [playlists, savePlaylistsToStorage, activeUserId]);

  // Playlist Artwork Persistent Cache Service (scoped per user)
  const getPlaylistArtworkCache = useCallback((): Record<string, string> => {
    try {
      const ownerId = activePlaylistUserIdRef.current || activeUserId;
      const saved = localStorage.getItem(getPlaylistArtworkCacheKey(ownerId));
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  }, [activeUserId]);

  const setCachedPlaylistArtwork = useCallback((playlistId: string, coverUrl: string) => {
    if (!playlistId || !coverUrl) return;
    try {
      const ownerId = activePlaylistUserIdRef.current || activeUserId;
      if (!ownerId) return;
      const cache = getPlaylistArtworkCache();
      cache[playlistId] = coverUrl;
      localStorage.setItem(getPlaylistArtworkCacheKey(ownerId), JSON.stringify(cache));
    } catch { }
  }, [activeUserId, getPlaylistArtworkCache]);

  const removeCachedPlaylistArtwork = useCallback((playlistId: string) => {
    if (!playlistId) return;
    try {
      const ownerId = activePlaylistUserIdRef.current || activeUserId;
      if (!ownerId) return;
      const cache = getPlaylistArtworkCache();
      if (cache[playlistId]) {
        delete cache[playlistId];
        localStorage.setItem(getPlaylistArtworkCacheKey(ownerId), JSON.stringify(cache));
      }
    } catch { }
  }, [activeUserId, getPlaylistArtworkCache]);

  return { playlists, setPlaylists, savePlaylistsToStorage, getPlaylistArtworkCache, setCachedPlaylistArtwork, removeCachedPlaylistArtwork };
}
