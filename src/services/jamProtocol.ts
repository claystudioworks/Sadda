import type { Track } from '../types';

export interface JamSyncPayload {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  elapsedTime: number;
  durationTime: number;
  hostId: string;
  timestamp: number;
}

export interface JamActionBroadcast {
  type: 'play_track' | 'toggle_play_pause' | 'seek_track' | 'add_to_queue' | 'add_to_queue_bulk' | 'queue_insert' | 'queue_remove' | 'queue_reorder' | 'sync_request' | 'sync_response' | 'queue_change' | 'end_jam' | 'webrtc_signal';
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  payload?: JamBroadcastPayload;
}

export interface JamBroadcastPayload {
  track?: Track & { trackId?: string };
  currentTrack?: Track | null;
  queue?: Track[];
  queueIndex?: number;
  isPlaying?: boolean;
  elapsedTime?: number;
  reason?: string;
  requesterId?: string;
  refs?: JamQueueRef[];
  queueSlotId?: string;
  fromIndex?: number;
  toIndex?: number;
  trackId?: string;
  senderAvatar?: string;
  at?: number;
  t?: string;
  a?: string;
}

export function jamQueueRef(track: Track): JamQueueRef {
  const { id, queueSlotId, t, a } = track;
  return { trackId: id, queueSlotId, t, a };
}

/** Apply a remote queue mutation by slot (the same track can occur more than once). */
export function applyJamQueueAction(queue: Track[], action: JamActionBroadcast): Track[] {
  const payload = action.payload;
  if (!payload) return queue;
  switch (action.type) {
    case 'add_to_queue': {
      const { track } = payload;
      const slot = track?.queueSlotId || payload.queueSlotId;
      if ((!slot && !track) || (slot && queue.some((item) => item.queueSlotId === slot))) return queue;
      return [...queue, {
        ...track,
        id: track?.trackId || track?.id || payload.trackId || `ref_${slot}`,
        t: track?.t || payload.t || 'Unknown',
        a: track?.a || payload.a || 'Unknown Artist',
        d: track?.d || '--:--',
        queueSlotId: slot,
      }];
    }
    case 'add_to_queue_bulk':
    case 'queue_insert': {
      const slots = new Set(queue.map((track) => track.queueSlotId));
      const tracks: Track[] = [];
      for (const ref of payload.refs ?? []) {
        const { queueSlotId, trackId, t, a } = ref;
        if (!queueSlotId || slots.has(queueSlotId)) continue;
        slots.add(queueSlotId);
        tracks.push({ id: trackId, t: t ?? '', a: a ?? '', d: '--:--', queueSlotId });
      }
      if (!tracks.length) return queue;
      const at = action.type === 'queue_insert' && typeof payload.at === 'number' && Number.isInteger(payload.at)
        ? Math.min(Math.max(0, payload.at), queue.length) : queue.length;
      return [...queue.slice(0, at), ...tracks, ...queue.slice(at)];
    }
    case 'queue_remove': {
      if (!payload.queueSlotId || !queue.some((track) => track.queueSlotId === payload.queueSlotId)) return queue;
      return queue.filter((track) => track.queueSlotId !== payload.queueSlotId);
    }
    case 'queue_reorder': {
      const { fromIndex, toIndex, queueSlotId } = payload;
      const bySlot = queueSlotId ? queue.findIndex((track) => track.queueSlotId === queueSlotId) : -1;
      const from = bySlot >= 0 ? bySlot : fromIndex;
      if (from === undefined || toIndex === undefined || !Number.isInteger(from) || !Number.isInteger(toIndex) ||
          from < 0 || from >= queue.length || toIndex < 0 || toIndex >= queue.length || from === toIndex) return queue;
      const next = [...queue];
      const [moved] = next.splice(from, 1);
      next.splice(toIndex, 0, moved);
      return next;
    }
    default: return queue;
  }
}

type PlaybackState = Omit<JamSyncPayload, 'hostId' | 'timestamp'>;

export function canBroadcastJamPlayback(active: boolean, asHost: boolean, applyingRemoteAction: boolean): boolean {
  return active && asHost && !applyingRemoteAction;
}

export function shouldBroadcastJamSeek(elapsed: number, lastBroadcast: number): boolean {
  return Math.abs(elapsed - lastBroadcast) >= 3;
}

type PlaybackEffect =
  | { type: 'queue'; queue: Track[] }
  | { type: 'play'; track: Track; queue: Track[]; index: number }
  | { type: 'toggle' }
  | { type: 'position' | 'seek'; seconds: number }
  | { type: 'position_after_load'; seconds: number; play: boolean }
  | { type: 'sync_response'; payload: JamSyncPayload };

/** Decide what the player should do without touching audio, React, timers or transport. */
export function jamPlaybackEffects(action: JamActionBroadcast, state: PlaybackState, asHost: boolean, now = Date.now()): PlaybackEffect[] {
  const payload = action.payload ?? {};
  if (asHost) {
    return action.type === 'sync_request'
      ? [{ type: 'sync_response', payload: { ...state, hostId: '', timestamp: now } }] : [];
  }
  switch (action.type) {
    case 'play_track':
      return payload.track && payload.queue ? [
        { type: 'queue', queue: payload.queue },
        { type: 'play', track: payload.track, queue: payload.queue, index: payload.queueIndex ?? 0 },
      ] : [];
    case 'toggle_play_pause': {
      const effects: PlaybackEffect[] = [];
      if (typeof payload.isPlaying === 'boolean' && payload.isPlaying !== state.isPlaying) effects.push({ type: 'toggle' });
      if (typeof payload.elapsedTime === 'number' && Math.abs(payload.elapsedTime - state.elapsedTime) > 2) {
        effects.push({ type: 'position', seconds: payload.elapsedTime });
      }
      return effects;
    }
    case 'seek_track':
      return typeof payload.elapsedTime === 'number' ? [{ type: 'seek', seconds: payload.elapsedTime }] : [];
    case 'sync_response': {
      const effects: PlaybackEffect[] = [];
      if (payload.queue) effects.push({ type: 'queue', queue: payload.queue });
      if (payload.currentTrack) {
        effects.push({ type: 'play', track: payload.currentTrack, queue: payload.queue ?? [], index: payload.queueIndex ?? 0 });
        if (typeof payload.elapsedTime === 'number') {
          effects.push({ type: 'position_after_load', seconds: payload.elapsedTime, play: payload.isPlaying === true });
        }
      }
      return effects;
    }
    default: return [];
  }
}
