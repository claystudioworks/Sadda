// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* eslint-disable react-hooks/exhaustive-deps */
import React, { useEffect } from 'react';
import { Track } from '../../types';
import { trackNameKey } from '../../utils/identity';
import { isLegacyDemoTrack } from '../../utils/legacyDemoData';
import { useOptionalUser } from '../UserContext';
import { PLAYER_STATE_BASE_KEY, getPlayerStateStorageKey } from '../../utils/playlistStorage';

export interface PlaybackUserScopeDeps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  setCurrentTrackState: (value: React.SetStateAction<Track | null>) => void;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  pendingSeekRef: React.RefObject<{ trackKey: string; position: number; } | null>;
}

export function usePlaybackUserScope(deps: PlaybackUserScopeDeps): void {
  const { audioRef, setIsPlaying, setCurrentTrackState, setElapsedTime, pendingSeekRef } = deps;

  // ── Account switch for queue / player state ──────────────────────────────
  // The User provider is the reactive source of the active account; the
  // fallback reads the persisted profile during boot. QueueContext mirrors
  // this effect for the queue/queueIndex half; Playback owns the audio half.
  const optionalUserCtx = useOptionalUser();
  const activeUserId: string | null = (() => {
    if (optionalUserCtx) {
      const ctxUser = optionalUserCtx.user;
      if (ctxUser && ctxUser.isAuthenticated && ctxUser.id && ctxUser.id !== 'user_default') {
        return ctxUser.id;
      }
      return null;
    }
    return (() => { try { return localStorage.getItem('sadda_user_profile_v1') ? (() => {
      try { const parsed = JSON.parse(localStorage.getItem('sadda_user_profile_v1')!); return parsed?.id || null; } catch { return null; }
    })() : null; } catch { return null; } })();
  })();
  const activeUserIdKey = optionalUserCtx?.user?.id ?? 'boot';

  useEffect(() => {
    const userId = activeUserId;
    const sanitizeQueue = (input: unknown): Track[] => {
      if (!Array.isArray(input)) return [];
      return (input as Track[]).filter(
        (t) => t && typeof t === 'object' && !isLegacyDemoTrack(t as Track)
      );
    };
    if (!userId) {
      try { audioRef.current?.pause(); } catch { /* best-effort */ }
      setIsPlaying(false);
      setCurrentTrackState(null);
      setElapsedTime(0);
      pendingSeekRef.current = null;
      return;
    }
    try {
      const scopedKey = getPlayerStateStorageKey(userId);
      let raw: string | null = localStorage.getItem(scopedKey);
      if (!raw) {
        // One-time migration from the legacy global blob.
        const legacyRaw = localStorage.getItem(PLAYER_STATE_BASE_KEY);
        if (legacyRaw) {
          raw = legacyRaw;
          try { localStorage.setItem(scopedKey, legacyRaw); } catch { /* best-effort */ }
        }
        try { localStorage.removeItem(PLAYER_STATE_BASE_KEY); } catch { /* best-effort */ }
      }
      if (raw) {
        const parsed = JSON.parse(raw);
        void sanitizeQueue(parsed?.queue); // queue hydration lives in QueueContext
        const ct = parsed?.currentTrack &&
          typeof parsed.currentTrack === 'object' &&
          !isLegacyDemoTrack(parsed.currentTrack)
          ? (parsed.currentTrack as Track)
          : null;
        setCurrentTrackState(ct);
        const pos = typeof parsed?.elapsedTime === 'number' && parsed.elapsedTime > 0 && ct ? parsed.elapsedTime : 0;
        setElapsedTime(pos);
        pendingSeekRef.current = ct && pos > 1
          ? { trackKey: trackNameKey(ct), position: pos }
          : null;
      } else {
        setCurrentTrackState(null);
        setElapsedTime(0);
        pendingSeekRef.current = null;
      }
    } catch {
      setCurrentTrackState(null);
      setElapsedTime(0);
      pendingSeekRef.current = null;
    }
     
  }, [activeUserIdKey]);
}
