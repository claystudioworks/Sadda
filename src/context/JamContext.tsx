import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isCloudConfigured } from '../services/supabaseClient';
import { Track } from '../types';
import { useUser } from './UserContext';
import { PlayerContext } from './PlayerContext';
import { createLogger } from '../utils/logger';
import { JamWebRTC, WebRTCSignalPayload } from '../services/jamWebRTC';
import { createJamSession, generateJoinCode, jamChannelName, jamParticipants, parseJoinCode, type JamParticipant } from '../services/jamSession';
import { applyJamQueueAction, jamQueueRef, type JamActionBroadcast, type JamBroadcastPayload, type JamSyncPayload } from '../services/jamProtocol';
import { TauriBackendService } from '../utils/tauriBackend';

const jlog = createLogger('Jam');

export { parseJoinCode, type JamParticipant } from '../services/jamSession';

export type { JamActionBroadcast, JamSyncPayload } from '../services/jamProtocol';

  interface JamContextType {
    // Jam State
    isJamActive: boolean;
    isHost: boolean;
    joinCode: string | null;
    participants: JamParticipant[];
    isJamModalOpen: boolean;
    isJamPanelOpen: boolean;
    isConnecting: boolean;
    lastActionMessage: string | null;
    isWebRTCStreaming: boolean;

    // Actions
    createJam: () => Promise<string>;
    joinJam: (code: string) => Promise<boolean>;
    leaveJam: () => void;
    openJamModal: () => void;
    closeJamModal: () => void;
    toggleJamPanel: () => void;
    closeJamPanel: () => void;

    // WebRTC Local Audio Stream Actions
    startHostLocalStream: (audioElement: HTMLAudioElement, track: Track) => Promise<boolean>;
    stopHostLocalStream: () => void;

    // Cloud room registry (website landing page / live status)
    syncJamRoom: (track: Track | null) => void;
    updateJamRoomTrack: (track: Track | null) => void;

    // Realtime Broadcast Triggers (called by PlayerContext)
    broadcastPlayTrack: (track: Track, queue: Track[], index: number) => void;
    broadcastTogglePlayPause: (isPlaying: boolean, elapsedTime: number) => void;
  broadcastSeek: (elapsedTime: number) => void;
  broadcastAddToQueue: (track: Track) => void;

  // Handler registration for incoming remote actions (consumed by PlayerContext)
  registerRemoteActionHandler: (handler: (action: JamActionBroadcast) => void) => () => void;
  requestSyncFromHost: () => void;
  sendSyncResponseToGuest: (payload: JamSyncPayload) => void;
}

const JamContext = createContext<JamContextType | undefined>(undefined);

export const JamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useUser();
  const [isJamActive, setIsJamActive] = useState<boolean>(false);
  const [isHost, setIsHost] = useState<boolean>(false);
  const [joinCode, setJoinCode] = useState<string | null>(null);
  const [participants, setParticipants] = useState<JamParticipant[]>([]);
  const [isJamModalOpen, setIsJamModalOpen] = useState<boolean>(false);
  const [isJamPanelOpen, setIsJamPanelOpen] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [lastActionMessage, setLastActionMessage] = useState<string | null>(null);

  const [isWebRTCStreaming, setIsWebRTCStreaming] = useState<boolean>(false);

  // V11: Player queue is parent — Jam wires reference-only broadcast in both directions.
  // Read the optional context directly so JamProvider can also mount without a PlayerProvider.
  const applyRemoteQueueUpdate = useContext(PlayerContext)?.applyRemoteQueueUpdate ?? null;
  const applyRemoteQueueUpdateRef = useRef(applyRemoteQueueUpdate);
  useEffect(() => { applyRemoteQueueUpdateRef.current = applyRemoteQueueUpdate; }, [applyRemoteQueueUpdate]);

  // Synchronize Jam Code with Discord Rich Presence state
  useEffect(() => {
    if (isJamActive && joinCode) {
      TauriBackendService.setDiscordJamCode(joinCode);
    } else {
      TauriBackendService.setDiscordJamCode(null);
    }
  }, [isJamActive, joinCode]);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);
  const sessionRef = useRef<ReturnType<typeof createJamSession> | null>(null);
  const remoteHandlersRef = useRef<Set<(action: JamActionBroadcast) => void>>(new Set());
  const notifiedParticipantsRef = useRef<Set<string>>(new Set());

  // Stable User ID & Display metadata
  const currentUserId = useRef<string>(
    user.id && user.id !== 'user_default'
      ? user.id
      : `usr_${Math.random().toString(36).substring(2, 9)}`
  ).current;

  // Bind WebRTC outgoing signaling callback to Supabase broadcast channel & local BroadcastChannel
  useEffect(() => {
    JamWebRTC.setSignalCallback((signalPayload) => {
      const payload: JamActionBroadcast = {
        type: 'webrtc_signal',
        senderId: currentUserId,
        senderName: userNameRef.current,
        payload: signalPayload,
      };

      if (channelRef.current) {
        channelRef.current.send({
          type: 'broadcast',
          event: 'jam_action',
          payload,
        }).catch((err) => jlog.error('Failed to send webrtc_signal via Supabase', err));
      }
      if (broadcastChannelRef.current) {
        try {
          broadcastChannelRef.current.postMessage(payload);
        } catch (err) {
          jlog.error('Failed to send webrtc_signal via BroadcastChannel', err);
        }
      }
    });
  }, [currentUserId]);

  const currentUserName = user.displayName || user.username || 'Music Lover';
  const currentUserAvatar = user.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80';

  const showActionToast = useCallback((msg: string) => {
    setLastActionMessage(msg);
    setTimeout(() => {
      setLastActionMessage((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const registerRemoteActionHandler = useCallback((handler: (action: JamActionBroadcast) => void) => {
    remoteHandlersRef.current.add(handler);
    return () => {
      remoteHandlersRef.current.delete(handler);
    };
  }, []);

  // Helper to notify all registered handlers of incoming remote events
  const triggerRemoteAction = (action: JamActionBroadcast) => {
    remoteHandlersRef.current.forEach((handler) => {
      try {
        handler(action);
      } catch (err) {
        jlog.error('Remote action handler error', err);
      }
    });
  };

  // Stable User Info Refs to prevent setupChannel from recreating on user state changes
  const userNameRef = useRef(currentUserName);
  const userAvatarRef = useRef(currentUserAvatar);
  userNameRef.current = currentUserName;
  userAvatarRef.current = currentUserAvatar;

  // Refs for the cloud room registry (avoid stale closures in intervals/handlers)
  const userRef = useRef(user);
  userRef.current = user;
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const isJamActiveRef = useRef(isJamActive);
  isJamActiveRef.current = isJamActive;
  const joinCodeRef = useRef<string | null>(joinCode);
  joinCodeRef.current = joinCode;
  const participantsRef = useRef<JamParticipant[]>(participants);
  participantsRef.current = participants;
  const currentTrackRef = useRef<Track | null>(null);

  const updateJamRoomTrack = useCallback((track: Track | null) => {
    currentTrackRef.current = track;
  }, []);

  /**
   * Upsert the durable jam_rooms row (host only, requires a real Sadda ID session).
   * RLS: `Hosts can manage their rooms` — auth.uid() must equal host_id, so guests
   * and local-only users are skipped silently.
   */
  const syncJamRoom = useCallback((track: Track | null = currentTrackRef.current) => {
    if (!isHostRef.current || !isJamActiveRef.current || !joinCodeRef.current) return;
    const u = userRef.current;
    if (!u || !u.id || u.id === 'user_default' || !/^[\da-f-]{36}$/i.test(u.id)) return;
    if (!joinCodeRef.current) return;
    const t = track;
    const payload = {
      code: joinCodeRef.current,
      host_id: u.id,
      host_username: userNameRef.current,
      current_track: t
        ? { title: t.t, artist: t.a, album: t.album || null, coverUrl: t.coverUrl || null, durationSec: t.durationSec || null }
        : null,
      listener_count: Math.max(1, participantsRef.current.length),
      is_active: true,
      last_active_at: new Date().toISOString(),
    };
    supabase
      .from('jam_rooms')
      .upsert(payload, { onConflict: 'code' })
      .then(({ error }) => {
        if (error) jlog.warn('jam_rooms upsert failed', error);
      });
  }, []);

  // Heartbeat: keep last_active_at fresh while the host is in a room.
  useEffect(() => {
    if (!isJamActive || !isHost) return;
    syncJamRoom();
    const interval = setInterval(() => syncJamRoom(), 60_000);
    return () => clearInterval(interval);
  }, [isJamActive, isHost, syncJamRoom]);

  /** Best-effort: mark the room inactive when the host leaves/ends. */
  const deactivateRoom = useCallback(() => {
    const u = userRef.current;
    if (!joinCodeRef.current || !u || !u.id || u.id === 'user_default') return;
    supabase
      .from('jam_rooms')
      .update({ is_active: false, last_active_at: new Date().toISOString() })
      .eq('code', joinCodeRef.current)
      .eq('host_id', u.id)
      .then(({ error }) => {
        if (error) jlog.warn('jam_rooms deactivate failed', error);
      });
  }, []);

  // Clean up channel subscription & WebRTC connections
  const cleanupChannel = useCallback(() => {
    JamWebRTC.cleanup();
    setIsWebRTCStreaming(false);
    notifiedParticipantsRef.current.clear();

    if (broadcastChannelRef.current) {
      try {
        broadcastChannelRef.current.close();
      } catch (err) {
        jlog.warn('Error closing BroadcastChannel', err);
      }
      broadcastChannelRef.current = null;
    }

    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();
  }, []);

  // End the jam locally because the session was terminated remotely (host left,
  // host app crashed, or no host is present anymore).
  const endJamRemotely = useCallback(() => {
    jlog.info('Ending jam (remote session end)');
    cleanupChannel();
    setIsJamActive(false);
    setIsHost(false);
    setJoinCode(null);
    setParticipants([]);
    setIsJamPanelOpen(false);
    showActionToast('Jam session has ended.');
  }, [cleanupChannel, showActionToast]);

  // Setup Supabase Realtime Broadcast & Presence (with local BroadcastChannel fallback)
  const setupChannel = useCallback(async (code: string, asHost: boolean): Promise<boolean> => {
    cleanupChannel();
    const channelName = jamChannelName(code);
    jlog.info('Subscribing to Jam channel', { channelName, asHost, userId: currentUserId });

    const handleBroadcastPayload = (payload: JamActionBroadcast) => {
      if (sessionRef.current !== session || !payload || payload.senderId === currentUserId) return;
      jlog.info('Received Jam broadcast action', { type: payload.type, from: payload.senderName });

      if (payload.type === 'end_jam') {
        session.endFrom(payload.senderId);
        return;
      }

      if (payload.type === 'webrtc_signal') {
        const signal = payload.payload as WebRTCSignalPayload;
        if (signal.targetId !== currentUserId && signal.targetId !== 'all') return;

        if (signal.type === 'webrtc_offer') {
          jlog.info('Received WebRTC offer from host');
          JamWebRTC.handleHostOffer(signal.senderId, currentUserId, signal.sdp!);
          setIsWebRTCStreaming(true);
          showActionToast('Live host local audio stream connected!');
        } else if (signal.type === 'webrtc_answer') {
          jlog.info('Received WebRTC answer from guest', { senderId: signal.senderId });
          JamWebRTC.handleGuestAnswer(signal.senderId, signal.sdp!);
        } else if (signal.type === 'webrtc_ice') {
          if (signal.senderId !== currentUserId) {
            JamWebRTC.handleGuestIce(signal.senderId, signal.candidate!)
              .catch(() => JamWebRTC.handleHostIce(signal.candidate!));
          }
        } else if (signal.type === 'webrtc_stream_stopped') {
          jlog.info('Received WebRTC stream stopped');
          JamWebRTC.stopGuestStream();
          setIsWebRTCStreaming(false);
        }
        return;
      }

      if (payload.type === 'play_track') {
        const track = payload.payload?.track;
        const trackTitle = track?.t || 'a track';
        const trackArtist = track?.a ? ` • ${track.a}` : '';
        showActionToast(`${payload.senderName} played ${trackTitle}`);

        if (typeof window !== 'undefined' && window.triggerNotification) {
          window.triggerNotification({
            title: `${payload.senderName} started playing`,
            message: `"${trackTitle}"${trackArtist}`,
            appName: 'Jam',
            icon: track?.coverUrl || 'jam',
            coverUrl: track?.coverUrl,
            duration: 5000,
            action: {
              label: 'Open Jam',
              onClick: () => {
                setIsJamPanelOpen(true);
              },
            },
          });
        }
      } else if (payload.type === 'add_to_queue') {
        const track = payload.payload?.track;
        const trackTitle = track?.t || payload.payload?.t || 'a track';
        const artist = track?.a || payload.payload?.a;
        const trackArtist = artist ? ` • ${artist}` : '';
        const senderAvatar = payload.payload?.senderAvatar || payload.senderAvatar;
        showActionToast(`${payload.senderName} added ${trackTitle} to queue`);
        if (typeof window !== 'undefined' && window.triggerNotification) {
          window.triggerNotification({
            title: `${payload.senderName} added to Jam queue`,
            message: `Added "${trackTitle}"${trackArtist} to the shared queue.`,
            appName: 'Jam',
            icon: senderAvatar || track?.coverUrl || 'jam',
            coverUrl: senderAvatar || track?.coverUrl,
            duration: 6000,
            action: { label: 'Open Jam', onClick: () => { setIsJamPanelOpen(true); } },
          });
        }
      } else if (payload.type === 'add_to_queue_bulk') {
        showActionToast(`${payload.senderName} added ${payload.payload?.refs?.length ?? 0} tracks to queue`);
      } else if (payload.type === 'queue_insert') {
        const count = payload.payload?.refs?.length ?? 0;
        showActionToast(`${payload.senderName} queued ${count} track${count > 1 ? 's' : ''} to play next`);
      } else if (payload.type === 'queue_remove') {
        showActionToast(`${payload.senderName} removed a track from queue`);
      } else if (payload.type === 'toggle_play_pause') {
        showActionToast(`${payload.senderName} ${payload.payload?.isPlaying ? 'resumed' : 'paused'} playback`);
      }

      if (payload.type === 'add_to_queue' || payload.type === 'add_to_queue_bulk' || payload.type === 'queue_insert' ||
          payload.type === 'queue_remove' || payload.type === 'queue_reorder') {
        applyRemoteQueueUpdateRef.current?.((queue) => applyJamQueueAction(queue, payload));
      }
      triggerRemoteAction(payload);
    };

    // Local BroadcastChannel for instant local tab / network fallback
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        const bc = new BroadcastChannel(channelName);
        broadcastChannelRef.current = bc;
        bc.onmessage = (event) => {
          handleBroadcastPayload(event.data as JamActionBroadcast);
        };
      } catch (err) {
        jlog.warn('Failed to initialize local BroadcastChannel', err);
      }
    }

    const channel = supabase.channel(channelName, {
      config: {
        broadcast: { self: false },
        presence: { key: currentUserId },
      },
    });

    const participant = (): JamParticipant => ({
      id: currentUserId,
      name: userNameRef.current,
      avatar: userAvatarRef.current,
      isHost: asHost,
      joinedAt: Date.now(),
    });
    const session = createJamSession({
      asHost,
      participant,
      transport: {
        subscribe: (listener) => { channel.subscribe(listener); },
        track: (presence) => channel.track(presence),
        presence: () => channel.presenceState<Partial<JamParticipant>>(),
        close: () => {
          if (channelRef.current === channel) channelRef.current = null;
          void supabase.removeChannel(channel).catch((err) => jlog.warn('Error removing channel', err));
        },
      },
      onReady: (mode) => {
        if (mode === 'realtime') {
          channelRef.current = channel;
          setParticipants(jamParticipants(channel.presenceState<Partial<JamParticipant>>(), userAvatarRef.current));
        } else setParticipants([participant()]);
        setIsJamActive(true);
        setIsHost(asHost);
        setJoinCode(code);
      },
      onSyncRequest: () => {
        void channel.send({ type: 'broadcast', event: 'jam_action', payload: {
          type: 'sync_request', senderId: currentUserId, senderName: userNameRef.current,
          payload: { requesterId: currentUserId, senderAvatar: userAvatarRef.current },
        } }).catch((err) => jlog.warn('Jam sync request failed', err));
      },
      onEnd: endJamRemotely,
      onTrackError: (err) => jlog.warn('Presence track warning', err),
    });
    sessionRef.current = session;

    // 1. Listen for incoming Broadcast Events via Supabase
    channel.on('broadcast', { event: 'jam_action' }, ({ payload }: { payload: JamActionBroadcast }) => {
      if (channelRef.current === channel) handleBroadcastPayload(payload);
    });

    // 2. Presence Sync: Track connected participants
    channel.on('presence', { event: 'sync' }, () => {
      if (sessionRef.current !== session) return;
      const state = channel.presenceState<Partial<JamParticipant>>();
      session.presenceChanged(state);
      if (channelRef.current === channel) setParticipants(jamParticipants(state, userAvatarRef.current));
    });

    channel.on('presence', { event: 'join' }, ({ key, newPresences }) => {
      if (sessionRef.current !== session) return;
      if (newPresences && Array.isArray(newPresences)) {
        newPresences.forEach((p: Partial<JamParticipant> & { presence_ref?: string }) => {
          const participantId = p.id || key;
          if (!participantId || participantId === currentUserId) return;
          if (notifiedParticipantsRef.current.has(participantId)) return;
          notifiedParticipantsRef.current.add(participantId);

          const participantName = p.name || 'A friend';
          const participantAvatar = p.avatar || userAvatarRef.current;

          showActionToast(`${participantName} joined the Jam`);

          if (typeof window !== 'undefined' && window.triggerNotification) {
            window.triggerNotification({
              title: `${participantName} joined your Jam Room`,
              message: 'Listening together in real-time.',
              appName: 'Jam',
              icon: participantAvatar,
              coverUrl: participantAvatar,
              duration: 6000,
              action: {
                label: 'Open Jam',
                onClick: () => {
                  setIsJamPanelOpen(true);
                },
              },
            });
          }
        });
      }
    });

    channel.on('presence', { event: 'leave' }, ({ leftPresences }) => {
      if (sessionRef.current !== session) return;
      if (leftPresences && leftPresences.length > 0) {
        const p = leftPresences[0];
        showActionToast(`${p.name || 'A listener'} left the Jam`);
      }
    });

    const success = await session.open();
    if (sessionRef.current !== session) return false;
    if (!success) {
      cleanupChannel();
      setParticipants([]);
    }
    return success;
  }, [cleanupChannel, currentUserId, endJamRemotely, showActionToast]);

  // Create a new Jam session
  const createJam = async (): Promise<string> => {
    if (!isCloudConfigured()) {
      showActionToast("Jam needs the Sadda cloud service, which isn't set up in this build.");
      throw new Error('cloud_unavailable');
    }
    setIsConnecting(true);
    const code = generateJoinCode();
    jlog.info('Creating Jam session', { code });

    let success = false;
    try {
      success = await setupChannel(code, true);
    } finally {
      setIsConnecting(false);
    }

    if (success) {
      setIsJamModalOpen(false);
      setIsJamPanelOpen(true);
      window.dispatchEvent(new CustomEvent('open-queue-tab', { detail: 'jam' }));
      showActionToast(`Jam created! Share code: ${code}`);
      return code;
    } else {
      throw new Error('Failed to connect to real-time service.');
    }
  };

  // Join an existing Jam session using code
  const joinJam = async (rawCode: string): Promise<boolean> => {
    const parsed = parseJoinCode(rawCode);
    if (!parsed.valid || !parsed.code) {
      jlog.warn('Invalid jam code format', { rawCode });
      showActionToast('Invalid jam code. Use format ABC-123.');
      return false;
    }
    const cleanCode = parsed.code;
    if (!isCloudConfigured()) {
      showActionToast("Jam needs the Sadda cloud service, which isn't set up in this build.");
      return false;
    }

    setIsConnecting(true);
    jlog.info('Joining Jam session', { cleanCode });

    let success = false;
    try {
      success = await setupChannel(cleanCode, false);
    } finally {
      setIsConnecting(false);
    }

    if (success) {
      setIsJamModalOpen(false);
      setIsJamPanelOpen(true);
      window.dispatchEvent(new CustomEvent('open-queue-tab', { detail: 'jam' }));
      showActionToast(`Joined Jam ${cleanCode}! Syncing audio...`);
      return true;
    } else {
      showActionToast('No active jam found for that code. Check the code and try again.');
      return false;
    }
  };

  // Leave Jam
  const leaveJam = () => {
    jlog.info('Leaving Jam session', { isHost });
    if (isHost) {
      // Tell every listener the session is over so they leave too.
      sendBroadcast('end_jam', { reason: 'host_left' });
      deactivateRoom();
    }
    cleanupChannel();
    setIsJamActive(false);
    setIsHost(false);
    setJoinCode(null);
    setParticipants([]);
    setIsJamPanelOpen(false);
    showActionToast(isHost ? 'Jam ended.' : 'Disconnected from Jam.');
  };

  // Realtime Broadcast Emitters
  const sendBroadcast = (type: JamActionBroadcast['type'], payload: JamBroadcastPayload) => {
    if (!channelRef.current) return;
    const actionData: JamActionBroadcast = {
      type,
      senderId: currentUserId,
      senderName: userNameRef.current,
      payload: {
        ...(typeof payload === 'object' && payload !== null ? payload : { data: payload }),
        senderAvatar: userAvatarRef.current,
      },
    };

    channelRef.current.send({
      type: 'broadcast',
      event: 'jam_action',
      payload: actionData,
    }).catch((err) => {
      jlog.error('Failed to send broadcast', err);
    });
  };

  const broadcastPlayTrack = (track: Track, queue: Track[], index: number) => {
    sendBroadcast('play_track', { track, queue, queueIndex: index, elapsedTime: 0 });
  };

  const broadcastTogglePlayPause = (isPlaying: boolean, elapsedTime: number) => {
    sendBroadcast('toggle_play_pause', { isPlaying, elapsedTime });
  };

  const broadcastSeek = (elapsedTime: number) => {
    sendBroadcast('seek_track', { elapsedTime });
  };

  // V11 reference-only: broadcast trackId+queueSlotId (few bytes), never full cover data URIs — 40+ drag stays ~KB << 1MB limit.
  const broadcastAddToQueue = (track: Track) => {
    sendBroadcast('add_to_queue', jamQueueRef(track));
  };
  const broadcastAddTracksBulk = (refs: JamQueueRef[]) => {
    sendBroadcast('add_to_queue_bulk', { refs });
  };
  const broadcastRemoveFromQueue = (queueSlotId: string) => {
    sendBroadcast('queue_remove', { queueSlotId });
  };
  const broadcastReorderQueue = (fromIndex: number, toIndex: number, queueSlotId: string) => {
    sendBroadcast('queue_reorder', { fromIndex, toIndex, queueSlotId });
  };
  const broadcastQueueInsert = (refs: JamQueueRef[], at: number) => {
    sendBroadcast('queue_insert', { refs, at });
  };

  // V11: PlayerContext (parent) broadcasts reference-only refs via window globals; JamContext (child) owns the Supabase send.
  useEffect(() => {
    if (!isJamActive) return;
    window.__sadda_jam_queue_add = (ref: JamQueueRef) => broadcastAddToQueue({ id: ref.trackId, t: ref.t ?? '', a: ref.a ?? '', d: '', queueSlotId: ref.queueSlotId });
    window.__sadda_jam_queue_add_bulk = (refs: JamQueueRef[]) => broadcastAddTracksBulk(refs);
    window.__sadda_jam_queue_insert = (payload: { refs: JamQueueRef[]; at: number }) => broadcastQueueInsert(payload.refs, payload.at);
    window.__sadda_jam_queue_remove = (ref: JamQueueRef) => broadcastRemoveFromQueue(ref.queueSlotId ?? '');
    window.__sadda_jam_queue_reorder = (ref: JamQueueRef & { fromIndex: number; toIndex: number }) => broadcastReorderQueue(ref.fromIndex, ref.toIndex, ref.queueSlotId ?? '');
    return () => {
      try {
        delete window.__sadda_jam_queue_add;
        delete window.__sadda_jam_queue_add_bulk;
        delete window.__sadda_jam_queue_insert;
        delete window.__sadda_jam_queue_remove;
        delete window.__sadda_jam_queue_reorder;
      } catch {}
    };
  }, [isJamActive, broadcastAddToQueue, broadcastAddTracksBulk, broadcastQueueInsert, broadcastRemoveFromQueue, broadcastReorderQueue]);

  const startHostLocalStream = async (audioElement: HTMLAudioElement, track: Track): Promise<boolean> => {
    if (!isHost || !isJamActive) return false;
    const participantIds = participants.map((p) => p.id);
    const success = await JamWebRTC.startHostLocalStream(audioElement, track, participantIds, currentUserId);
    if (success) {
      setIsWebRTCStreaming(true);
      showActionToast('Broadcasting local track stream via WebRTC!');
    }
    return success;
  };

  const stopHostLocalStream = () => {
    JamWebRTC.stopHostStream(currentUserId);
    setIsWebRTCStreaming(false);
  };

  const requestSyncFromHost = () => {
    sendBroadcast('sync_request', { requesterId: currentUserId });
  };

  const sendSyncResponseToGuest = (syncPayload: JamSyncPayload) => {
    sendBroadcast('sync_response', syncPayload);
  };

  const openJamModal = () => setIsJamModalOpen(true);
  const closeJamModal = () => setIsJamModalOpen(false);
  const toggleJamPanel = () => {
    setIsJamPanelOpen((prev) => !prev);
    window.dispatchEvent(new CustomEvent('open-queue-tab', { detail: 'jam' }));
  };
  const closeJamPanel = () => setIsJamPanelOpen(false);

  useEffect(() => cleanupChannel, [cleanupChannel]);

  return (
    <JamContext.Provider
      value={{
        isJamActive,
        isHost,
        joinCode,
        participants,
        isJamModalOpen,
        isJamPanelOpen,
        isConnecting,
        lastActionMessage,
        isWebRTCStreaming,
        createJam,
        joinJam,
        leaveJam,
        openJamModal,
        closeJamModal,
        toggleJamPanel,
        closeJamPanel,
        startHostLocalStream,
        stopHostLocalStream,
        syncJamRoom,
        updateJamRoomTrack,
        broadcastPlayTrack,
        broadcastTogglePlayPause,
        broadcastSeek,
        broadcastAddToQueue,
        registerRemoteActionHandler,
        requestSyncFromHost,
        sendSyncResponseToGuest,
      }}
    >
      {children}
    </JamContext.Provider>
  );
};

export const useJam = () => {
  const context = useContext(JamContext);
  if (!context) {
    throw new Error('useJam must be used within a JamProvider');
  }
  return context;
};
