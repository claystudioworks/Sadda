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
import { useJam } from '../context/JamContext';
import { canBroadcastJamPlayback, jamPlaybackEffects, shouldBroadcastJamSeek, type JamActionBroadcast } from '../services/jamProtocol';
import { useUser } from '../context/UserContext';
import { isLocalTrack } from '../services/jamWebRTC';
import type { Track } from '../types';
import { fetchRemotePlaylist, addToUserLibrary, acceptCollabInvite, getPublishedRemoteId, savePublishedRemoteId } from '../services/saddaCloud';
import { TauriBackendService } from '../utils/tauriBackend';
import { createLogger } from '../utils/logger';
import { accountQueryKey, fetchTransientQuery } from '../services/queryClient';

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
  const { user, setAuthStep } = useUser();
  const accountRef = useRef(user.id);
  accountRef.current = user.id;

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
    if (!canBroadcastJamPlayback(isJamActive, isHost, isRemoteActionRef.current)) return;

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
    if (!canBroadcastJamPlayback(isJamActive, isHost, isRemoteActionRef.current)) return;
    if (isPlaying !== prevIsPlayingRef.current) {
      log.info('Broadcasting toggle_play_pause', { isPlaying });
      broadcastTogglePlayPause(isPlaying, elapsedTime);
    }
    prevIsPlayingRef.current = isPlaying;
  }, [isPlaying, isJamActive, isHost]);

  // Debounced seek broadcast (host only).
  const seekBroadcastTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastBroadcastedSeekRef = useRef<number>(0);
  useEffect(() => {
    if (!canBroadcastJamPlayback(isJamActive, isHost, isRemoteActionRef.current)) return;
    if (!shouldBroadcastJamSeek(elapsedTime, lastBroadcastedSeekRef.current)) return;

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
        const effects = jamPlaybackEffects(action, {
          currentTrack: currentTrackRef.current,
          queue: queueRef.current,
          queueIndex: queueIndexRef.current,
          isPlaying: isPlayingRef.current,
          elapsedTime: audioRef.current?.currentTime ?? elapsedTimeRef.current,
          durationTime: durationTimeRef.current,
        }, isHostRef.current);
        for (const effect of effects) {
          switch (effect.type) {
            case 'queue': actions.setQueue(effect.queue); break;
            case 'play': actions.playTrack(effect.track, effect.queue, effect.index); break;
            case 'toggle': actions.togglePlayPause(); break;
            case 'seek': actions.seekTrack(effect.seconds); break;
            case 'position':
              if (audioRef.current) audioRef.current.currentTime = effect.seconds;
              break;
            case 'position_after_load':
              setTimeout(() => {
                const audio = audioRef.current;
                if (!audio || !isJamActiveRef.current) return;
                audio.currentTime = effect.seconds;
                if (effect.play) audio.play().catch((err) => log.debug('Jam sync play() failed', err));
              }, 1500);
              break;
            case 'sync_response': sendSyncResponseToGuest(effect.payload); break;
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
    let live = true;
    const isCurrentAccount = () => accountRef.current === user.id;
    const readPlaylist = (id: string) => fetchTransientQuery(accountQueryKey(user.id, 'cloud-playlist'),
      signal => fetchRemotePlaylist(id, signal));

    const importRemotePlaylist = async (remoteId: string, action?: string) => {
      // Debounce if same link requested within 2 seconds
      const lastHandled = handledLinksRef.current.get(remoteId);
      if (lastHandled && Date.now() - lastHandled < 2000) {
        log.info('Ignoring duplicate deep link request', { remoteId });
        return;
      }
      handledLinksRef.current.set(remoteId, Date.now());

      const remote = await readPlaylist(remoteId).catch(() => null);
      if (!isCurrentAccount()) return;
      if (!remote) {
        showToast('Playlist not found on Sadda Cloud', 'error');
        return;
      }
      if (action === 'add') {
        const ok = await addToUserLibrary(remoteId);
        if (!isCurrentAccount()) return;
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
      if (!isCurrentAccount()) return;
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
      const remote = await readPlaylist(res.playlistId).catch(() => null);
      if (!isCurrentAccount()) return;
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
      if (live) unlistenFn = fn;
      else fn?.();
    });

    return () => {
      live = false;
      if (unlistenFn) unlistenFn();
    };
  }, [joinJam, createPlaylist, updatePlaylist, openPlaylist, showToast, setAuthStep, user.id]);

  // This component renders nothing — it's a pure logic bridge
  return null;
};
