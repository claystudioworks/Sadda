import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Track } from '../types';
import { dataCache } from '../utils/dataCache';
import { createLogger } from '../utils/logger';
import { isLegacyDemoTrack } from '../utils/legacyDemoData';
import { PLAYER_STATE_BASE_KEY, getPlayerStateStorageKey } from '../utils/playlistStorage';
import { useOptionalUser } from './UserContext';
import { userQueueInsertIndex } from './queue/queueModel';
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
  const ensureQueueSlotIds = useCallback(
    (tracks: Track[]): Track[] => tracks.map(t => t.queueSlotId ? t : { ...t, queueSlotId: generateQueueSlotId() }),
    [generateQueueSlotId]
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

  // Latest-value mirrors (also served upward via queueBridge).
  const queueRef = useRef(queue);
  useEffect(() => { queueRef.current = queue; }, [queue]);
  const queueIndexRef = useRef(queueIndex);
  useEffect(() => { queueIndexRef.current = queueIndex; }, [queueIndex]);

  // Local mutators read queueRef/queueIndexRef to compute the next queue, so
  // they must also write them synchronously. The effects above only catch up
  // after React renders: two mutations in the same tick (a remote Jam add
  // followed by a local remove, Add-to-Queue then Play Next from one menu
  // action) used to read the same stale snapshot, and the second write
  // silently dropped the first.
  const commitQueue = useCallback((next: Track[]) => {
    queueRef.current = next;
    setQueueState(next);
  }, []);
  const setQueueIndexState = useCallback((i: number) => {
    const next = Math.max(0, i);
    queueIndexRef.current = next;
    setQueueIndex(next);
  }, []);

  // Public setter always ensures slot ids. The functional form is applied to
  // queueRef (always the latest committed-or-pending queue, see commitQueue)
  // rather than deferred into React's updater queue, so a read of queueRef in
  // the same tick (Playback's bridge does this) sees the new queue.
  const setQueue = useCallback((newQueue: Track[] | ((prev: Track[]) => Track[])) => {
    const next = typeof newQueue === 'function' ? newQueue(queueRef.current) : newQueue;
    commitQueue(next.map((t: Track) => t.queueSlotId ? t : { ...t, queueSlotId: generateQueueSlotId() }));
  }, [commitQueue, generateQueueSlotId]);

  // V11: flag to suppress Jam broadcast when applying remote queue changes (prevents echo).
  const suppressJamBroadcastRef = useRef(false);
  const applyRemoteQueueUpdate = useCallback((updater: (prev: Track[]) => Track[]) => {
    suppressJamBroadcastRef.current = true;
    commitQueue(updater(queueRef.current).map(t => t.queueSlotId ? t : { ...t, queueSlotId: generateQueueSlotId() }));
    setTimeout(() => { suppressJamBroadcastRef.current = false; }, 0);
  }, [commitQueue, generateQueueSlotId]);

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

  // ── Queue operations (unchanged behavior; Jam broadcast kept) ────────────
  // Spotify-style user queue (context/queue/queueModel.ts): "Add to queue"
  // lands after the current track and any earlier user-queued tracks — not
  // after the whole album — and is flagged so it survives a context change.
  // Jam gets a positional insert so every member keeps the same order.
  const addTracksToQueue = useCallback((tracks: Track[]) => {
    if (!tracks || tracks.length === 0) return;
    const slotted = tracks.map(t => ({
      ...t,
      id: t.id || `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      queueSlotId: t.queueSlotId || generateQueueSlotId(),
      queuedByUser: true,
    }));
    const prev = queueRef.current;
    const at = userQueueInsertIndex(prev, queueIndexRef.current);
    const next = [...prev];
    next.splice(at, 0, ...slotted);
    commitQueue(next);
    if (!suppressJamBroadcastRef.current) {
      try {
        const refs = slotted.map(s => ({ trackId: s.id, queueSlotId: s.queueSlotId, t: s.t, a: s.a }));
        window.__sadda_jam_queue_insert?.({ refs, at });
      } catch {}
    }
  }, [commitQueue, generateQueueSlotId]);

  const addToQueue = useCallback((track: Track) => {
    addTracksToQueue([track]);
  }, [addTracksToQueue]);

  const removeFromQueue = useCallback((queueSlotId: string) => {
    const prev = queueRef.current;
    const idx = prev.findIndex(t => t.queueSlotId === queueSlotId);
    if (idx === -1) return;
    const curIdx = queueIndexRef.current;
    const next = prev.filter(t => t.queueSlotId !== queueSlotId);
    commitQueue(next);
    // Keep queueIndex coherent when removing before the current track.
    if (idx < curIdx) setQueueIndexState(Math.max(0, curIdx - 1));
    if (!suppressJamBroadcastRef.current) {
      try { window.__sadda_jam_queue_remove?.({ queueSlotId }); } catch {}
    }
  }, [commitQueue, setQueueIndexState]);

  // "Play next": top of the user queue, right after the current track.
  const insertNext = useCallback((track: Track) => {
    const slotId = generateQueueSlotId();
    const trackWithSlot: Track = {
      ...track,
      id: track.id || `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      queueSlotId: track.queueSlotId || slotId,
      queuedByUser: true,
    };
    const prev = queueRef.current;
    const at = Math.min(prev.length, Math.max(0, queueIndexRef.current + 1));
    const next = [...prev];
    next.splice(at, 0, trackWithSlot);
    commitQueue(next);
    if (!suppressJamBroadcastRef.current) {
      try { window.__sadda_jam_queue_insert?.({ refs: [{ trackId: trackWithSlot.id, queueSlotId: trackWithSlot.queueSlotId, t: trackWithSlot.t, a: trackWithSlot.a }], at }); } catch {}
    }
  }, [commitQueue, generateQueueSlotId]);

  const insertNextTracks = useCallback((tracks: Track[]) => {
    if (!tracks || tracks.length === 0) return;
    const slotted = tracks.map(t => ({
      ...t,
      id: t.id || `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      queueSlotId: t.queueSlotId || generateQueueSlotId(),
      queuedByUser: true,
    }));
    const prev = queueRef.current;
    const at = Math.min(prev.length, Math.max(0, queueIndexRef.current + 1));
    const next = [...prev];
    next.splice(at, 0, ...slotted);
    commitQueue(next);
    if (!suppressJamBroadcastRef.current) {
      try {
        const refs = slotted.map(s => ({ trackId: s.id, queueSlotId: s.queueSlotId, t: s.t, a: s.a }));
        window.__sadda_jam_queue_insert?.({ refs, at });
      } catch {}
    }
  }, [commitQueue, generateQueueSlotId]);

  const reorderQueue = useCallback((fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    const prev = queueRef.current;
    if (fromIndex < 0 || fromIndex >= prev.length || toIndex < 0 || toIndex >= prev.length) return;
    const list = [...prev];
    const [moved] = list.splice(fromIndex, 1);
    if (!moved) return;
    list.splice(toIndex, 0, moved);
    // queueIndex is position/tiebreaker only — follow the current track's slotId.
    const curIdx = queueIndexRef.current;
    const curSlot = prev[curIdx]?.queueSlotId;
    commitQueue(list);
    if (curSlot) {
      const newIdx = list.findIndex(t => t.queueSlotId === curSlot);
      if (newIdx !== -1 && newIdx !== curIdx) setQueueIndexState(newIdx);
    }
    if (!suppressJamBroadcastRef.current) {
      try { window.__sadda_jam_queue_reorder?.({ fromIndex, toIndex, queueSlotId: moved.queueSlotId }); } catch {}
    }
  }, [commitQueue, setQueueIndexState]);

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