/**
 * bridges.ts — cross-domain "latest value" bridges for the split player
 * contexts.
 *
 * The old PlayerContext kept ~200 fields in ONE provider so every handler
 * could close over every other piece of state. After the split, domains are
 * nested (UI → Navigation → Playback → Queue → Library) and only downward
 * access is possible via context hooks. These module-level refs give
 * upward/event-time access (the same pattern the old code already used for
 * `controlsRef` and `livePlayerRef`):
 *
 *   - `uiBridge.current.*`        read by Playback / Library at event time
 *   - `playbackBridge.current.*`  read by UI (sleep timer, Discord presence)
 *   - `queueBridge.current.*`     read by Playback (queue access from above)
 *   - `libraryBridge.current.*`   read by Playback / Navigation (scrobble
 *                                 attribution, shared playlists)
 *
 * Providers assign `bridge.current = {…}` on every render (cheap object
 * mirror, like the old controlsRef assignment). They are only dereferenced
 * inside event handlers/effects, never during render — context hooks remain
 * the render-time source of truth so reactivity is unchanged.
 */

import type { Track, Playlist } from '../types';
import { SharedPlaylistResult } from '../services/saddaCloud';

// ── UI domain ───────────────────────────────────────────────────────────────

export interface ScrobbleSettings {
  autoSyncLastfm: boolean;
  scrobbleSoundCloud: boolean;
}

export const DEFAULT_SCROBBLE_SETTINGS: ScrobbleSettings = {
  autoSyncLastfm: true,
  scrobbleSoundCloud: true,
};

export type ShuffleStyle = 'fewer-repeats' | 'standard';

export interface UiBridgeApi {
  showToast: (
    text: string,
    optionsOrType?:
      | 'info'
      | 'success'
      | 'error'
      | {
        type?: 'info' | 'success' | 'error';
        duration?: number;
        action?: { label: string; onClick: () => void };
      }
  ) => void;
  languageRef: { current: string };
  scrobbleSettingsRef: { current: ScrobbleSettings };
  privateSessionRef: { current: boolean };
  discordRpcEnabledRef: { current: boolean };
  sleepTimerRef: { current: number | 'end_of_track' | null };
  setSleepTimerState: (v: number | 'end_of_track' | null) => void;
  shuffleStyleRef: { current: ShuffleStyle };
  /** Styled confirm dialog (replaces window.confirm) — resolves on close. */
  requestConfirm: (req: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
  }) => Promise<boolean>;
}

export const uiBridge: { current: UiBridgeApi | null } = { current: null };

// ── Playback domain ─────────────────────────────────────────────────────────

export interface PlaybackBridgeApi {
  audioRef: { current: HTMLAudioElement | null };
  currentTrackRef: { current: Track | null };
  isPlayingRef: { current: boolean };
  syncDiscordPresence: (
    track?: Track | null,
    playing?: boolean,
    positionSec?: number,
    durSec?: number
  ) => void;
  /** Pause + mark paused (used by the sleep timer and privacy switches). */
  pausePlayback: () => void;
}

export const playbackBridge: { current: PlaybackBridgeApi | null } = { current: null };

// ── Queue domain ────────────────────────────────────────────────────────────

export interface PlaybackSaveSnapshot {
  currentTrack: Track | null;
  volume: number;
  repeatMode: 'off' | 'all' | 'one';
  isShuffled: boolean;
  isPlaying: boolean;
  elapsedTime: number;
  durationTime: number;
  /** Live audio position read at save time (audio element ownership). */
  readLivePosition?: () => number;
}

export interface QueueBridgeApi {
  queueRef: { current: Track[] };
  queueIndexRef: { current: number };
  setQueue: (q: Track[] | ((prev: Track[]) => Track[])) => void;
  setQueueIndex: (i: number) => void;
  /** (Re-)arm the debounced player-state persistence with a playback snapshot. */
  scheduleSave: (snapshot: PlaybackSaveSnapshot) => void;
}

export const queueBridge: { current: QueueBridgeApi | null } = { current: null };

// ── Library domain ──────────────────────────────────────────────────────────

export interface LibraryBridgeApi {
  /** Combined playlists (Liked Songs + Local Files + user playlists). */
  playlistsRef: { current: Playlist[] };
  activeRecentUserIdRef: { current: string | null };
  addToRecentlyPlayed: (track: Track) => void;
  /** Import a shared/remote playlist into the library, returns its id. */
  ensureSharedPlaylist: (shared: SharedPlaylistResult) => string | null;
  /** Throttled SoundCloud + Spotify library sync (used by nav to liked songs). */
  autoSyncLikes: () => void;
}

export const libraryBridge: { current: LibraryBridgeApi | null } = { current: null };