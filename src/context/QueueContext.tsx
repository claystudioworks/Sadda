import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Track } from '../types';
import { dataCache } from '../utils/dataCache';
import { createLogger } from '../utils/logger';
import { isLegacyDemoTrack } from '../utils/legacyDemoData';
import { PLAYER_STATE_BASE_KEY, getPlayerStateStorageKey } from '../utils/playlistStorage';
import { useOptionalUser } from './UserContext';
import { createQueueMutations } from './queue/queueMutations';
import {
  queueBridge,
  QueueBridgeApi,
  PlaybackSaveSnapshot,
} from './bridges';

const log = createLogger('Player');

export interface QueueValue {
  queue: Track[];
  queueIndex: number;
  setQueue: (newQueue: Track[] | ((prev: Track[]) => Track[])) => void;
  addToQueue: (track: Track) => void;
  addTracksToQueue: (tracks: Track[]) => void;
  insertNext: (track: Track) => void;
  insertNextTracks: (tracks: Track[]) => void;
  removeFromQueue: (queueSlotId: string) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  applyRemoteQueueUpdate: (updater: (prev: Track[]) => Track[]) => void;
}

const QueueContext = createContext<QueueValue | undefined>(undefined);

export function useQueue(): QueueValue {
  const ctx = useContext(QueueContext);
  if (!ctx) throw new Error('useQueue must be used within a QueueProvider');
  return ctx;
}

export const QueueProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Saved player state parsed ONCE at boot — queue/queueIndex initial values.
  const savedPlayerState = useMemo(() => {
    try {
      const bootUserId = (() => { try { return localStorage.getItem('sadda_user_profile_v1') ? (() => {
        try { const parsed = JSON.parse(localStorage.getItem('sadda_user_profile_v1')!); return parsed?.id || null; } catch { return null; }
      })() : null; } catch { return null; } })();
      const scoped = bootUserId ? localStorage.getItem(getPlayerStateStorageKey(bootUserId)) : null;
      const saved = scoped ?? localStorage.getItem(PLAYER_STATE_BASE_KEY);
      if (saved) return JSON.parse(saved);
    } catch { }
    return null;
  }, []);

  // V11: queue entries carry stable queueSlotId at insert time.
  const queueClientPrefixRef = useRef<string>(Math.random().toString(36).slice(2, 6));
  const generateQueueSlotId = useCallback(
    () => `q_${queueClientPrefixRef.current}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${Math.random().toString(36).slice(2, 4)}`,
    []
  );
  const [queue, setQueueState] = useState<Track[]>(() => {
    if (Array.isArray(savedPlayerState?.queue) && savedPlayerState.queue.length > 0) {
      const filtered = savedPlayerState.queue.filter((t: Track) => !isLegacyDemoTrack(t));
      if (filtered.length > 0) return filtered.map((t: Track) => t.queueSlotId ? t : { ...t, queueSlotId: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` });
    }
    return [];
  });

  const [queueIndex, setQueueIndex] = useState<number>(() => {
    if (typeof savedPlayerState?.queueIndex === 'number') return savedPlayerState.queueIndex;
    return 0;
  });

  // Queue mutations write these mirrors before publishing React state, so
  // the next mutation in the same tick always sees the latest queue/index.
  const queueRef = useRef(queue);
  const queueIndexRef = useRef(queueIndex);
  const { commitQueue, setQueueIndex: setQueueIndexState, setQueue, addToQueue,
    addTracksToQueue, insertNext, insertNextTracks, removeFromQueue, reorderQueue,
    applyRemoteQueueUpdate } = useMemo(() => createQueueMutations({
    queue: queueRef,
    index: queueIndexRef,
    createSlotId: generateQueueSlotId,
    createTrackId: () => `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    publishQueue: setQueueState,
    publishIndex: setQueueIndex,
    onChange(change) {
      try {
        switch (change.type) {
          case 'insert': {
            const refs = change.tracks.map(({ id, queueSlotId, t, a }) => ({ trackId: id, queueSlotId, t, a }));
            window.__sadda_jam_queue_insert?.({ refs, at: change.at });
            break;
          }
          case 'remove': window.__sadda_jam_queue_remove?.({ queueSlotId: change.queueSlotId }); break;
          case 'reorder': {
            const { fromIndex, toIndex, queueSlotId } = change;
            window.__sadda_jam_queue_reorder?.({ fromIndex, toIndex, queueSlotId });
            break;
          }
        }
      } catch { /* Jam broadcasts are best-effort. */ }
    },
  }), [generateQueueSlotId]);

  // ── Player-state persistence (debounced, per active account) ────────────
  // Playback hands us the non-queue half of the snapshot; queue changes
  // re-arm the same 500 ms timer. Flush on unload uses the latest snapshot.
  const activeQueueUserIdRef = useRef<string | null>(null);
  const isQueueStateHydratedRef = useRef<boolean>(false);
  const latestSnapshotRef = useRef<PlaybackSaveSnapshot | null>(null);
  const saveStateTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hydrationSeenRef = useRef<boolean>(false);

  const writePlayerState = useCallback(() => {
    const ownerId = activeQueueUserIdRef.current;
    const snap = latestSnapshotRef.current;
    if (!ownerId || !snap?.currentTrack) return;
    const q = queueRef.current;
    if (q.length === 0) return;
    try {
      localStorage.setItem(
        getPlayerStateStorageKey(ownerId),
        JSON.stringify({
          currentTrack: snap.currentTrack,
          queue: q,
          queueIndex: queueIndexRef.current,
          volume: snap.volume,
          repeatMode: snap.repeatMode,
          isShuffled: snap.isShuffled,
          elapsedTime: snap.readLivePosition ? snap.readLivePosition() : snap.elapsedTime,
          durationTime: snap.durationTime,
          isPlaying: snap.isPlaying,
        })
      );
    } catch { }
  }, []);

  const scheduleSave = useCallback((snapshot: PlaybackSaveSnapshot) => {
    latestSnapshotRef.current = snapshot;
    clearTimeout(saveStateTimeoutRef.current);
    saveStateTimeoutRef.current = setTimeout(() => {
      saveStateTimeoutRef.current = undefined;
      writePlayerState();
    }, 500);
  }, [writePlayerState]);

  // Re-arm whenever the queue half changes (Playback arms on its own deps).
  useEffect(() => {
    if (!isQueueStateHydratedRef.current) return;
    if (!latestSnapshotRef.current) return;
    scheduleSave(latestSnapshotRef.current);
  }, [queue, queueIndex, scheduleSave]);

  // Flush the ACTIVE account's player state immediately on close/hide.
  useEffect(() => {
    const flushPlayerState = () => {
      const t = latestSnapshotRef.current?.currentTrack;
      if (!t) return;
      const ownerId = activeQueueUserIdRef.current;
      if (!ownerId) return;
      try {
        localStorage.setItem(
          getPlayerStateStorageKey(ownerId),
          JSON.stringify({
            currentTrack: t,
            queue: queueRef.current,
            queueIndex: queueIndexRef.current,
            volume: latestSnapshotRef.current?.volume ?? 70,
            repeatMode: latestSnapshotRef.current?.repeatMode ?? 'off',
            isShuffled: latestSnapshotRef.current?.isShuffled ?? false,
            elapsedTime: latestSnapshotRef.current?.readLivePosition
              ? latestSnapshotRef.current.readLivePosition()
              : (latestSnapshotRef.current?.elapsedTime ?? 0),
            durationTime: latestSnapshotRef.current?.durationTime ?? undefined,
            isPlaying: latestSnapshotRef.current?.isPlaying ?? false,
          })
        );
      } catch { }
    };
    const onVisibilityHidden = () => {
      if (document.visibilityState === 'hidden') flushPlayerState();
    };
    window.addEventListener('beforeunload', flushPlayerState);
    window.addEventListener('pagehide', flushPlayerState);
    document.addEventListener('visibilitychange', onVisibilityHidden);
    return () => {
      window.removeEventListener('beforeunload', flushPlayerState);
      window.removeEventListener('pagehide', flushPlayerState);
      document.removeEventListener('visibilitychange', onVisibilityHidden);
    };
  }, []);

  // Account switch: hydrate ONLY this account's queue (migrating the legacy
  // global blob once); logout clears the queue.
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
    activeQueueUserIdRef.current = userId;
    isQueueStateHydratedRef.current = false;
    // Recommendation shelves derive from per-account history → drop them.
    try { dataCache.invalidate('rec_stations'); } catch { /* best-effort */ }
    try { dataCache.invalidate('stations_page'); } catch { /* best-effort */ }
    if (!userId) {
      commitQueue([]);
      setQueueIndexState(0);
      isQueueStateHydratedRef.current = true;
      hydrationSeenRef.current = true;
      return;
    }
    const sanitizeQueue = (input: unknown): Track[] => {
      if (!Array.isArray(input)) return [];
      return (input as Track[]).filter(
        (t) => t && typeof t === 'object' && !isLegacyDemoTrack(t as Track)
      );
    };
    try {
      const scopedKey = getPlayerStateStorageKey(userId);
      let raw: string | null = localStorage.getItem(scopedKey);
      if (!raw) {
        const legacyRaw = localStorage.getItem(PLAYER_STATE_BASE_KEY);
        if (legacyRaw) {
          raw = legacyRaw;
          try { localStorage.setItem(scopedKey, legacyRaw); } catch { /* best-effort */ }
        }
        try { localStorage.removeItem(PLAYER_STATE_BASE_KEY); } catch { /* best-effort */ }
      }
      if (raw) {
        const parsed = JSON.parse(raw);
        const q = sanitizeQueue(parsed?.queue);
        commitQueue(q);
        const idx = typeof parsed?.queueIndex === 'number' ? parsed.queueIndex : 0;
        setQueueIndexState(q.length > 0 ? Math.min(Math.max(0, idx), q.length - 1) : 0);
      } else {
        commitQueue([]);
        setQueueIndexState(0);
      }
    } catch {
      commitQueue([]);
      setQueueIndexState(0);
    } finally {
      isQueueStateHydratedRef.current = true;
      hydrationSeenRef.current = true;
    }
     
  }, [activeUserIdKey]);

  // Upward bridge: Playback reads/advances the queue without waiting on renders.
  queueBridge.current = {
    queueRef,
    queueIndexRef,
    setQueue,
    setQueueIndex: setQueueIndexState,
    scheduleSave,
  } satisfies QueueBridgeApi;
  void queueBridge;

  const queueValue = useMemo<QueueValue>(() => ({
    queue,
    queueIndex,
    setQueue,
    addToQueue,
    addTracksToQueue,
    insertNext,
    insertNextTracks,
    removeFromQueue,
    reorderQueue,
    applyRemoteQueueUpdate,
  }), [
    queue, queueIndex, setQueue, addToQueue, addTracksToQueue, insertNext,
    insertNextTracks, removeFromQueue, reorderQueue, applyRemoteQueueUpdate,
  ]);

  return <QueueContext.Provider value={queueValue}>{children}</QueueContext.Provider>;
};