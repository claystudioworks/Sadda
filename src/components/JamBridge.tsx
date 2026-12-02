/**
 * JamBridge — invisible component that lives inside both PlayerContext & JamContext.
 * It listens for incoming remote Jam events (from other participants) and applies
 * them to the local PlayerContext, and also broadcasts local playback actions
 * to the Jam channel.
 *
 * This bridge pattern avoids refactoring the 1700-line PlayerContext; instead it
 * intercepts at the component level using useEffect hooks.
 */
import React, { useEffect, useRef } from 'react';
import { usePlayerClock, usePlayerStatic } from '../context/PlayerContext';
import { useJam, JamActionBroadcast } from '../context/JamContext';
import { useUser } from '../context/UserContext';
import { isLocalTrack } from '../services/jamWebRTC';
import type { Track } from '../types';
import { fetchRemotePlaylist, addToUserLibrary, acceptCollabInvite, getPublishedRemoteId, savePublishedRemoteId } from '../services/saddaCloud';
import { TauriBackendService } from '../utils/tauriBackend';
import { createLogger } from '../utils/logger';

const log = createLogger('JamBridge');

export const JamBridge: React.FC = () => {
  const { elapsedTime, durationTime } = usePlayerClock();
  const {
    currentTrack,
    queue,
    queueIndex,
    isPlaying,
    playTrack,
    togglePlayPause,
    seekTrack,
    setQueue,
    audioRef,
    playlists,
    createPlaylist,
    updatePlaylist,
    openPlaylist,
    showToast,
  } = usePlayerStatic();

  const {
    isJamActive,
    isHost,
    joinCode,
    joinJam,
    registerRemoteActionHandler,
    broadcastPlayTrack,
    broadcastTogglePlayPause,
    broadcastSeek,
    broadcastAddToQueue,
    sendSyncResponseToGuest,
    startHostLocalStream,
    stopHostLocalStream,
    syncJamRoom,
    updateJamRoomTrack,
  } = useJam();
  const { setAuthStep } = useUser();

  // Ref-tracked values for use inside event handlers without stale closures
  const currentTrackRef = useRef(currentTrack);
  const queueRef = useRef(queue);
  const queueIndexRef = useRef(queueIndex);
  const isPlayingRef = useRef(isPlaying);
  const elapsedTimeRef = useRef(elapsedTime);
  const durationTimeRef = useRef(durationTime);
  const isHostRef = useRef(isHost);
  const isJamActiveRef = useRef(isJamActive);
  const playlistsRef = useRef(playlists);
  const handledLinksRef = useRef<Map<string, number>>(new Map());

  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);
  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { queueIndexRef.current = queueIndex; }, [queueIndex]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { elapsedTimeRef.current = elapsedTime; }, [elapsedTime]);
  useEffect(() => { durationTimeRef.current = durationTime; }, [durationTime]);
  useEffect(() => { isHostRef.current = isHost; }, [isHost]);
  useEffect(() => { isJamActiveRef.current = isJamActive; }, [isJamActive]);
  useEffect(() => { playlistsRef.current = playlists; }, [playlists]);

  // The remote-action handler below is registered once per Jam session, so it
  // has to call the LATEST player callbacks, not the ones from that first
  // render. A stale togglePlayPause toggled from an old isPlaying, so a host
  // pause never paused guests.
  const playerActionsRef = useRef({ playTrack, togglePlayPause, seekTrack, setQueue });
  playerActionsRef.current = { playTrack, togglePlayPause, seekTrack, setQueue };

  // Track whether a remote action is currently being applied to prevent
  // feedback loops (remote event -> local change -> broadcast -> repeat)
  const isRemoteActionRef = useRef(false);

  // === OUTGOING: Broadcast local playback changes to Jam ===

  // Track play changes: when host plays a new track, broadcast it
  const prevTrackIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isJamActive || !isHost || isRemoteActionRef.current) return;

    const trackId = currentTrack ? (currentTrack.id || `${currentTrack.t}_${currentTrack.a}`) : null;
    if (trackId && trackId !== prevTrackIdRef.current && currentTrack) {
      log.info('Broadcasting play_track', { title: currentTrack.t });
      broadcastPlayTrack(currentTrack, queue, queueIndex);

      // Keep the cloud room registry's now-playing in sync (website landing page)
      syncJamRoom(currentTrack);
      updateJamRoomTrack(currentTrack);

      // Check if local file: initiate WebRTC stream if local audio file
      if (isLocalTrack(currentTrack) && audioRef.current) {
        log.info('Host playing local track; starting WebRTC audio broadcast', { title: currentTrack.t });
        setTimeout(() => {
          if (audioRef.current) {
            startHostLocalStream(audioRef.current, currentTrack);
          }
        }, 500);
      } else {
        stopHostLocalStream();
      }
    }
    prevTrackIdRef.current = trackId;
  }, [currentTrack, isJamActive, isHost, startHostLocalStream, stopHostLocalStream, syncJamRoom, updateJamRoomTrack]);

  // Track play/pause toggles
  const prevIsPlayingRef = useRef(isPlaying);
  useEffect(() => {
    if (!isJamActive || !isHost || isRemoteActionRef.current) return;
    if (isPlaying !== prevIsPlayingRef.current) {
      log.info('Broadcasting toggle_play_pause', { isPlaying });
      broadcastTogglePlayPause(isPlaying, elapsedTime);
    }
    prevIsPlayingRef.current = isPlaying;
  }, [isPlaying, isJamActive, isHost]);

  // Debounced seek broadcast (only host, and only after 1.5s of no further seeks)
  const seekBroadcastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastBroadcastedSeekRef = useRef<number>(0);
  useEffect(() => {
    if (!isJamActive || !isHost || isRemoteActionRef.current) return;
    // Only broadcast if the seek delta is > 3 seconds (to avoid flooding on normal playback)
    const delta = Math.abs(elapsedTime - lastBroadcastedSeekRef.current);
    if (delta < 3) return;

    clearTimeout(seekBroadcastTimerRef.current);
    seekBroadcastTimerRef.current = setTimeout(() => {
      log.info('Broadcasting seek', { elapsedTime });
      broadcastSeek(elapsedTime);
      lastBroadcastedSeekRef.current = elapsedTime;
    }, 800);

    return () => clearTimeout(seekBroadcastTimerRef.current);
  }, [elapsedTime, isJamActive, isHost]);

  // V11: queue mutations now go through stable-slot APIs (addToQueue/addTracksToQueue/insertNext/removeFromQueue/reorderQueue)
  // which broadcast reference-only payloads directly via the window globals. No diff watcher needed — same finish-the-migration call as V1.

  // === INCOMING: Handle remote actions from other participants ===
  useEffect(() => {
    if (!isJamActive) return;

    const unregister = registerRemoteActionHandler((action: JamActionBroadcast) => {
      isRemoteActionRef.current = true;
      const actions = playerActionsRef.current;
      log.info('Applying remote Jam action', { type: action.type, from: action.senderName });

      try {
        switch (action.type) {
          case 'play_track': {
            const { track, queue: remoteQueue, queueIndex: remoteIdx } = action.payload ?? {};
            if (track && remoteQueue) {
              actions.setQueue(remoteQueue);
              actions.playTrack(track, remoteQueue, remoteIdx ?? 0);
            }
            break;
          }

          case 'toggle_play_pause': {
            const { isPlaying: remoteIsPlaying, elapsedTime: remoteElapsed } = action.payload ?? {};
            if (remoteIsPlaying !== isPlayingRef.current) {
              actions.togglePlayPause();
            }
            // Sync position if drift is > 2 seconds
            if (typeof remoteElapsed === 'number' && audioRef.current) {
              const drift = Math.abs(remoteElapsed - elapsedTimeRef.current);
              if (drift > 2) {
                audioRef.current.currentTime = remoteElapsed;
              }
            }
            break;
          }

          case 'seek_track': {
            const { elapsedTime: remoteSeek } = action.payload ?? {};
            if (typeof remoteSeek === 'number') {
              actions.seekTrack(remoteSeek);
            }
            break;
          }

          case 'add_to_queue': {
            // V11 reference-only: payload may be {track} (legacy) or {trackId,queueSlotId,t,a} (new).
            const raw = action.payload;
            // Backwards compat: old clients sent {track}; new clients send the ref itself.
            const track = (raw?.track || raw) as (Track & { trackId?: string }) | undefined;
            const queueSlotId = track?.queueSlotId || raw?.queueSlotId;
            const incomingId = track?.id || raw?.trackId;
            // Dedup: if slotId already exists, skip (prevents double from JamContext+JamBridge both handling).
            if (queueSlotId && queueRef.current.some(q => q.queueSlotId === queueSlotId)) break;
            const incoming: Track = track?.t ? track : {
              id: incomingId || `ref_${queueSlotId || Date.now()}`,
              t: track?.t || raw?.t || 'Unknown',
              a: track?.a || raw?.a || 'Unknown Artist',
              d: track?.d || '--:--',
              queueSlotId: queueSlotId || `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,6)}`,
            };
            if (incoming.t) actions.setQueue([...queueRef.current, incoming]);
            break;
          }
          case 'add_to_queue_bulk': {
            const refs: JamQueueRef[] = action.payload?.refs || [];
            if (refs.length) {
              const existing = new Set(queueRef.current.map(q => q.queueSlotId));
              const toAdd: Track[] = [];
              for (const r of refs) {
                if (!r.queueSlotId || existing.has(r.queueSlotId)) continue;
                toAdd.push({ id: r.trackId ?? '', t: r.t ?? '', a: r.a ?? '', d: '--:--', queueSlotId: r.queueSlotId });
              }
              if (toAdd.length) actions.setQueue([...queueRef.current, ...toAdd]);
            }
            break;
          }
          case 'queue_insert': {
            const refs: JamQueueRef[] = action.payload?.refs || [];
            const atRaw = action.payload?.at;
            const at = typeof atRaw === 'number' ? atRaw : undefined;
            if (refs.length) {
              const existing = new Set(queueRef.current.map(q => q.queueSlotId));
              const toInsert: Track[] = [];
              for (const r of refs) {
                if (!r.queueSlotId || existing.has(r.queueSlotId)) continue;
                toInsert.push({ id: r.trackId ?? '', t: r.t ?? '', a: r.a ?? '', d: '--:--', queueSlotId: r.queueSlotId });
              }
              if (toInsert.length) {
                const insertAt = typeof at === 'number' ? Math.min(Math.max(0, at), queueRef.current.length) : queueRef.current.length;
                const next = [...queueRef.current];
                next.splice(insertAt, 0, ...toInsert);
                actions.setQueue(next);
              }
            }
            break;
          }
          case 'queue_remove': {
            const queueSlotId = action.payload?.queueSlotId;
            if (queueSlotId) actions.setQueue(queueRef.current.filter(q => q.queueSlotId !== queueSlotId));
            break;
          }
          case 'queue_reorder': {
            const { fromIndex, toIndex, queueSlotId } = action.payload || {};
            if (typeof fromIndex === 'number' && typeof toIndex === 'number') {
              const list = [...queueRef.current];
              let from = fromIndex;
              if (queueSlotId) {
                const bySlot = list.findIndex(q => q.queueSlotId === queueSlotId);
                if (bySlot !== -1) from = bySlot;
              }
              if (from >= 0 && from < list.length && toIndex >= 0 && toIndex < list.length) {
                const [moved] = list.splice(from, 1);
                if (moved) {
                  list.splice(toIndex, 0, moved);
                  actions.setQueue(list);
                }
              }
            }
            break;
          }

          case 'sync_request': {
            // Only host responds to sync requests
            if (isHostRef.current) {
              log.info('Responding to sync_request from guest');
              sendSyncResponseToGuest({
                currentTrack: currentTrackRef.current,
                queue: queueRef.current,
                queueIndex: queueIndexRef.current,
                isPlaying: isPlayingRef.current,
                elapsedTime: audioRef.current?.currentTime ?? elapsedTimeRef.current,
                durationTime: durationTimeRef.current,
                hostId: '',
                timestamp: Date.now(),
              });
            }
            break;
          }

          case 'sync_response': {
            // Only guests apply sync responses
            if (!isHostRef.current) {
              const syncData = action.payload ?? {};
              log.info('Applying sync_response from host', { track: syncData.currentTrack?.t });
              if (syncData.queue && syncData.queue.length > 0) {
                actions.setQueue(syncData.queue);
              }
              if (syncData.currentTrack) {
                actions.playTrack(syncData.currentTrack, syncData.queue || [], syncData.queueIndex || 0);
                // After track loads, sync playback position
                setTimeout(() => {
                  if (audioRef.current && typeof syncData.elapsedTime === 'number') {
                    audioRef.current.currentTime = syncData.elapsedTime;
                    if (syncData.isPlaying) {
                      audioRef.current.play().catch((err) => log.debug('Jam sync play() failed', err));
                    }
                  }
                }, 1500);
              }
            }
            break;
          }
        }
      } finally {
        // Reset remote action flag after a tick to allow the state changes to propagate
        setTimeout(() => {
          isRemoteActionRef.current = false;
        }, 200);
      }
    });

    return unregister;
  }, [isJamActive]);

  // Sync Discord Rich Presence with Jam status and join code
  useEffect(() => {
    if (currentTrack) {
      TauriBackendService.updateDiscordPresence(
        currentTrack,
        elapsedTime,
        durationTime,
        isPlaying,
        isJamActive ? joinCode : null
      );
    }
  }, [currentTrack, isPlaying, isJamActive, joinCode, elapsedTime, durationTime]);

  // Listen for Deep Link URLs (e.g. sadda://jam/ROOM_CODE, sadda://playlist/<id>?action=add,
  // sadda://invite/<token>, or links from a configured web host)
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;

    const importRemotePlaylist = async (remoteId: string, action?: string) => {
      // Debounce if same link requested within 2 seconds
      const lastHandled = handledLinksRef.current.get(remoteId);
      if (lastHandled && Date.now() - lastHandled < 2000) {
        log.info('Ignoring duplicate deep link request', { remoteId });
        return;
      }
      handledLinksRef.current.set(remoteId, Date.now());

      const remote = await fetchRemotePlaylist(remoteId);
      if (!remote) {
        showToast('Playlist not found on Sadda Cloud', 'error');
        return;
      }
      if (action === 'add') {
        const ok = await addToUserLibrary(remoteId);
        if (ok) log.info('Added to user library', { remoteId });
      }

      // Deduplicate: check if user already has this playlist in their local library
      const existing = playlistsRef.current.find(
        (p) =>
          getPublishedRemoteId(p.id) === remoteId ||
          p.id === remoteId ||
          (p.title === remote.title && (p.customTracks?.length ?? 0) === remote.tracks.length)
      );

      if (existing) {
        updatePlaylist(existing.id, {
          title: remote.title,
          desc: remote.description || existing.desc,
          coverUrl: remote.coverUrl || existing.coverUrl,
          customTracks: remote.tracks,
        });
        savePublishedRemoteId(existing.id, remoteId);
        openPlaylist(existing.id);
        showToast(`Opened "${remote.title}"`);
        return;
      }

      const localId = createPlaylist({
        title: remote.title,
        desc: remote.description || '',
        coverUrl: remote.coverUrl || '',
        initialCustomTracks: remote.tracks,
        silent: true,
      });
      savePublishedRemoteId(localId, remoteId);
      openPlaylist(localId);
      showToast(`Imported "${remote.title}" from link`);
    };

    const handleInviteToken = async (token: string) => {
      const lastHandled = handledLinksRef.current.get(token);
      if (lastHandled && Date.now() - lastHandled < 2000) {
        return;
      }
      handledLinksRef.current.set(token, Date.now());

      const res = await acceptCollabInvite(token);
      if (!res.ok) {
        const msgs = {
          auth_required: 'Sign in with a Sadda ID to accept this invite',
          invalid: 'This invite link is invalid',
          used: 'This invite has already been used',
          expired: 'This invite has expired',
          error: 'Could not accept the invite — try again',
        } as const;
        if (res.reason === 'auth_required') setAuthStep('signin');
        showToast(msgs[res.reason], 'error');
        return;
      }
      log.info('Collab invite accepted via deep link', res);
      const remote = await fetchRemotePlaylist(res.playlistId);
      if (!remote) {
        showToast('Playlist not found on Sadda Cloud', 'error');
        return;
      }

      // Check if already in library
      const existing = playlistsRef.current.find(
        (p) =>
          getPublishedRemoteId(p.id) === res.playlistId ||
          p.id === res.playlistId ||
          (p.title === remote.title && (p.customTracks?.length ?? 0) === remote.tracks.length)
      );

      if (existing) {
        savePublishedRemoteId(existing.id, res.playlistId);
        openPlaylist(existing.id);
        showToast(`Invitation accepted — "${remote.title}" is in your library`);
        return;
      }

      const localId = createPlaylist({
        title: remote.title,
        desc: remote.description || '',
        coverUrl: remote.coverUrl || '',
        initialCustomTracks: remote.tracks,
        silent: true,
      });
      savePublishedRemoteId(localId, res.playlistId);
      openPlaylist(localId);
      showToast(`Invitation accepted — "${remote.title}" added to your library`);
    };

    const handleDeepLink = (url: string) => {
      log.info('Received deep link URL', { url });
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return;
      }
      // sadda://jam/CODE → host = "jam", path = "/CODE"
      // https://configured-web-host/jam/CODE → host = the web host, path = "/jam/CODE"
      const host = parsed.hostname;
      const seg = parsed.pathname.split('/').filter(Boolean);
      let kind: string | null = null;
      let value: string | null = null;
      if (host === 'jam' || host === 'playlist' || host === 'invite') {
        kind = host;
        value = seg[0] || null;
      } else if (seg.length >= 2 && (seg[0] === 'jam' || seg[0] === 'playlist' || seg[0] === 'invite')) {
        kind = seg[0];
        value = seg[1];
      }
      if (!kind || !value) {
        log.warn('Unhandled deep link', { url });
        return;
      }
      if (kind === 'jam') {
        log.info('Auto-joining Jam session from deep link', { value });
        joinJam(value.toUpperCase());
      } else if (kind === 'playlist') {
        importRemotePlaylist(value, parsed.searchParams.get('action') || undefined);
      } else if (kind === 'invite') {
        handleInviteToken(value);
      }
    };

    TauriBackendService.onDeepLink(handleDeepLink).then((fn) => {
      unlistenFn = fn;
    });

    return () => {
      if (unlistenFn) unlistenFn();
    };
  }, [joinJam, createPlaylist, updatePlaylist, openPlaylist, showToast, setAuthStep]);

  // This component renders nothing — it's a pure logic bridge
  return null;
};
