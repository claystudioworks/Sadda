import { useState, useEffect, useRef, useMemo, useCallback } from 'react';

import { Track } from '../../types';

import { TauriBackendService } from '../../utils/tauriBackend';

import { LIKED_TRACKS_BASE_KEY, getLikedTracksStorageKey, getStoredAuthUserId, createDebouncedWriter } from '../../utils/playlistStorage';

import { usePlayback } from '../PlaybackContext';
import { useQueue } from '../QueueContext';
import { createLogger } from '../../utils/logger';
import { likedNameKey } from '../../utils/identity';
import { accountQueryKey, queryClient } from '../../services/queryClient';

const log = createLogger('Library');

export function useLibraryLikes({ activeUserId, activeUserIdKey }: { activeUserId: string | null; activeUserIdKey: string }) {
  const { currentTrack } = usePlayback();
  const { queue } = useQueue();

  // ── Liked tracks ─────────────────────────────────────────────────────────
  const activeLikedUserIdRef = useRef<string | null>(null);
  const isLikedTracksHydratedRef = useRef<boolean>(false);

  const writeLikedTracksThrough = useCallback((list: Track[], userIdOverride?: string | null) => {
    const userId = userIdOverride !== undefined ? userIdOverride : activeLikedUserIdRef.current;
    if (!userId) return;
    const storageKey = getLikedTracksStorageKey(userId);
    try {
      localStorage.setItem(storageKey, JSON.stringify(list));
    } catch (e) {
      log.warn('LocalStorage write failed for liked tracks (quota limit), preserved in SQLite', e);
    }
    TauriBackendService.saveAppSetting(storageKey, JSON.stringify(list)).catch((err) => {
      log.warn('SQLite write failed for liked tracks', err);
    });
  }, []);

  // Perf F12: like-toggles coalesce into one write per quiet window.
  const likedWriteRef = useRef(writeLikedTracksThrough);
  likedWriteRef.current = writeLikedTracksThrough;
  const likedWriterRef = useRef<ReturnType<typeof createDebouncedWriter<{ list: Track[]; userId: string }>> | null>(null);
  if (!likedWriterRef.current) {
    likedWriterRef.current = createDebouncedWriter<{ list: Track[]; userId: string }>(
      (args) => {
        likedWriteRef.current(args.list, args.userId);
      },
      500
    );
  }
  const saveLikedTracksToStorage = useCallback((list: Track[], userIdOverride?: string | null) => {
    const userId = userIdOverride !== undefined ? userIdOverride : activeLikedUserIdRef.current;
    if (!userId) return;
    likedWriterRef.current?.schedule({ list, userId });
  }, []);

  useEffect(() => {
    const flush = () => {
      try {
        likedWriterRef.current?.flush();
      } catch { /* noop */ }
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  const [likedTracks, setLikedTracks] = useState<Track[]>(() => {
    try {
      const bootUserId = (() => { try { return getStoredAuthUserId(); } catch { return null; } })();
      if (bootUserId) {
        const saved = localStorage.getItem(getLikedTracksStorageKey(bootUserId));
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) return parsed;
        }
        const legacy = localStorage.getItem(LIKED_TRACKS_BASE_KEY);
        if (legacy) {
          const parsedLegacy = JSON.parse(legacy);
          if (Array.isArray(parsedLegacy)) return parsedLegacy;
        }
      }
    } catch { }
    return [];
  });

  useEffect(() => {
    let isMounted = true;
    const userId = activeUserId;
    activeLikedUserIdRef.current = userId;
    isLikedTracksHydratedRef.current = false;

    if (!userId) {
      setLikedTracks([]);
      isLikedTracksHydratedRef.current = true;
      return () => { isMounted = false; };
    }

    const storageKey = getLikedTracksStorageKey(userId);
    try {
      const cached = localStorage.getItem(storageKey);
      if (cached && isMounted) {
        const parsed = JSON.parse(cached);
        setLikedTracks(Array.isArray(parsed) ? parsed : []);
      } else if (isMounted) {
        setLikedTracks([]);
      }
    } catch {
      if (isMounted) setLikedTracks([]);
    }

    (async () => {
      try {
        const { tracks, legacy } = await queryClient.fetchQuery({
          queryKey: accountQueryKey(userId, 'library', 'likes-hydration'),
          staleTime: 0,
          gcTime: 0,
          queryFn: async () => {
            const saved = await TauriBackendService.getAppSetting(storageKey);
            if (saved) {
              const parsed: unknown = JSON.parse(saved);
              return { tracks: Array.isArray(parsed) ? parsed as Track[] : null, legacy: false };
            }
            try {
              const raw = localStorage.getItem(LIKED_TRACKS_BASE_KEY) || await TauriBackendService.getAppSetting(LIKED_TRACKS_BASE_KEY);
              const parsed: unknown = raw ? JSON.parse(raw) : null;
              return { tracks: Array.isArray(parsed) && parsed.length ? parsed as Track[] : null, legacy: true };
            } catch { return { tracks: null, legacy: true }; }
          },
        });
        if (!isMounted) return;
        if (tracks) {
          setLikedTracks(tracks);
          saveLikedTracksToStorage(tracks, userId);
        }
        if (legacy) {
          try { localStorage.removeItem(LIKED_TRACKS_BASE_KEY); } catch { }
          try { localStorage.removeItem(`sadda_setting_${LIKED_TRACKS_BASE_KEY}`); } catch { }
        }
      } catch (err) {
        log.warn('Failed to hydrate liked tracks from SQLite:', err);
      } finally {
        if (isMounted) {
          isLikedTracksHydratedRef.current = true;
        }
      }
    })();
    return () => {
      isMounted = false;
    };
     
  }, [activeUserIdKey, saveLikedTracksToStorage]);

  useEffect(() => {
    if (!isLikedTracksHydratedRef.current) return;
    const ownerId = activeLikedUserIdRef.current;
    if (!ownerId) return;
    if (ownerId !== activeUserId) return;
    saveLikedTracksToStorage(likedTracks, ownerId);
  }, [likedTracks, saveLikedTracksToStorage, activeUserId]);

  const likedTrackIds = useMemo(() => {
    const keys = new Set<string>();
    likedTracks.forEach((t) => {
      if (t.id) keys.add(t.id);
      keys.add(t.t);
      keys.add(t.t.toLowerCase());
      keys.add(likedNameKey(t));
    });
    return keys;
  }, [likedTracks]);

  const toggleLike = useCallback((target: Track | string) => {
    let trackToToggle: Track | null = null;

    if (typeof target === 'string') {
      if (currentTrack && (currentTrack.t === target || currentTrack.t.toLowerCase() === target.toLowerCase())) {
        trackToToggle = currentTrack;
      } else {
        const foundInQueue = queue.find((q) => q.t.toLowerCase() === target.toLowerCase());
        if (foundInQueue) {
          trackToToggle = foundInQueue;
        } else {
          trackToToggle = {
            id: undefined,
            t: target,
            a: 'Unknown Artist',
            d: '--:--'
          };
        }
      }
    } else {
      trackToToggle = target;
    }

    setLikedTracks((prev) => {
      const exists = prev.some(
        (t) => t.t.toLowerCase() === trackToToggle!.t.toLowerCase() && t.a.toLowerCase() === trackToToggle!.a.toLowerCase()
      );

      if (exists) {
        log.info('Track unliked', { title: trackToToggle!.t });
        return prev.filter(
          (t) => !(t.t.toLowerCase() === trackToToggle!.t.toLowerCase() && t.a.toLowerCase() === trackToToggle!.a.toLowerCase())
        );
      } else {
        log.info('Track liked', { title: trackToToggle!.t });
        const trackWithDate: Track = {
          ...trackToToggle!,
          dateAdded: trackToToggle!.dateAdded || new Date().toISOString(),
        };
        return [trackWithDate, ...prev];
      }
    });
  }, [currentTrack, queue]);

  const bulkAddLikedTracks = useCallback((tracks: Track[]) => {
    if (!tracks || tracks.length === 0) return;
    const nowIso = new Date().toISOString();
    setLikedTracks((prev) => {
      const existingKeys = new Set(prev.map(t => `${t.t.toLowerCase()}::${t.a.toLowerCase()}`));
      prev.forEach(t => { if (t.id) existingKeys.add(t.id); });
      const newTracks = tracks
        .filter(t => {
          if (!t || !t.t) return false;
          const key = `${t.t.toLowerCase()}::${t.a.toLowerCase()}`;
          const hasKey = existingKeys.has(key);
          const hasId = t.id ? existingKeys.has(t.id) : false;
          return !hasKey && !hasId;
        })
        .map(t => ({
          ...t,
          dateAdded: t.dateAdded || nowIso,
        }));
      if (newTracks.length === 0) return prev;
      const nextLiked = [...newTracks, ...prev];
      // Perf F12: route bulk writes through the debounced saver (was two
      // immediate writes per bulk add).
      try {
        const ownerId = activeLikedUserIdRef.current;
        if (ownerId) saveLikedTracksToStorage(nextLiked, ownerId);
      } catch { }

      log.info('Bulk added liked tracks', { count: newTracks.length });
      return nextLiked;
    });
  }, []);

  return { likedTracks, setLikedTracks, likedTrackIds, toggleLike, bulkAddLikedTracks };
}
