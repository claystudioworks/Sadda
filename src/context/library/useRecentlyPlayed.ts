import { useCallback } from 'react';

import { Track } from '../../types';

import { cleanTrackMetadata } from '../../utils/artistFilter';
import { isLegacyDemoTrack } from '../../utils/legacyDemoData';

import { useAccountScopedStorage } from '../../hooks/useAccountScopedStorage';

import { RECENTLY_PLAYED_BASE_KEY, getRecentlyPlayedStorageKey,  } from '../../utils/playlistStorage';

export function useRecentlyPlayed({ activeUserId }: { activeUserId: string | null }) {
  const recentlyStore = useAccountScopedStorage<Track[]>(activeUserId, {
    baseKey: RECENTLY_PLAYED_BASE_KEY,
    legacyKey: RECENTLY_PLAYED_BASE_KEY,
    fallback: [],
    parse: (raw) => {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Track[]) : null;
    },
    sanitize: (list) => list.filter((t) => !isLegacyDemoTrack(t)),
  });
  const recentlyPlayed = recentlyStore.value;
  const setRecentlyPlayed = recentlyStore.setValue;
  const activeRecentUserIdRef = recentlyStore.ownerUserIdRef;

  const addToRecentlyPlayed = useCallback((track: Track) => {
    if (!track) return;
    const clean = cleanTrackMetadata(track);
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const trackWithTime: Track = {
      ...clean,
      playedAt: clean.playedAt || timeStr
    };
    setRecentlyPlayed((prev) => {
      const filtered = prev.filter((t) => !(t.t === clean.t && t.a === clean.a));
      return [trackWithTime, ...filtered].slice(0, 50);
    });
  }, [setRecentlyPlayed]);

  const clearRecentlyPlayed = useCallback(() => {
    setRecentlyPlayed([]);
    try {
      const ownerId = activeRecentUserIdRef.current;
      if (ownerId) localStorage.removeItem(getRecentlyPlayedStorageKey(ownerId));
    } catch { }
  }, []);

  return { recentlyPlayed, setRecentlyPlayed, addToRecentlyPlayed, clearRecentlyPlayed, activeRecentUserIdRef };
}
