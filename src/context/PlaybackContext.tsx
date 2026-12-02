import React, { createContext, useContext, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { PlayerClockProvider } from './PlayerClockContext';
import { publishPosition } from './playback/positionClock';
import { Track } from '../types';
import { useNavigation } from './NavigationContext';
import type { LyricsResult } from '../services/metadata/lyrics';
import { type LyricsHit, type LyricsState } from '../services/lyrics/index';
import { EqState } from '../lib/equalizerUtils';
import { trackNameKey } from '../utils/identity';
import { isLegacyDemoTrack } from '../utils/legacyDemoData';
import type { StreamTier } from '../utils/backend/audio';
import { type ActiveStream } from '../services/audio/playbackFailure';
import { spotifyNativeControl } from '../utils/backend/spotify';
import { sliderToGain } from '../lib/volumeUtils';
import { createLoadWatchdog, type LoadWatchdog } from '../services/audio/loadWatchdog';
import { playbackBridge, PlaybackBridgeApi } from './bridges';

import { usePlaybackLyrics } from './playback/usePlaybackLyrics';
import { usePlaybackDsp } from './playback/usePlaybackDsp';
import { usePlaybackReporting } from './playback/usePlaybackReporting';
import { usePlaybackCrossfade } from './playback/usePlaybackCrossfade';
import { usePlaybackReplay } from './playback/usePlaybackReplay';
import { usePlaybackActions } from './playback/usePlaybackActions';
import { usePlaybackStreamLoader } from './playback/usePlaybackStreamLoader';
import { usePlaybackUserScope } from './playback/usePlaybackUserScope';
import { usePlaybackAudioElement } from './playback/usePlaybackAudioElement';
import { usePlaybackSystemEffects } from './playback/usePlaybackSystemEffects';
import { usePlaybackExtras } from './playback/usePlaybackExtras';
import { log } from './playback/shared';
import type { AudioLoadPhase, PlaybackError } from './playback/shared';
export { isPlayEarned, pickShuffledTrackIndex } from './playback/shared';
export type { AudioLoadPhase, PlaybackError } from './playback/shared';

export interface PlaybackValue {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  currentTrack: Track | null;
  isPlaying: boolean;
  /** True while `loadPhase` is not `idle`. Kept for existing consumers. */
  isLoadingAudio: boolean;
  loadPhase: AudioLoadPhase;
  playbackError: PlaybackError | null;
  dismissPlaybackError: () => void;
  /** Resolve the current track again from scratch and play it. */
  retryPlayback: () => void;
  streamBadge: { source: string; quality: string } | null;
  volume: number;
  setVolume: (vol: number) => void;
  repeatMode: 'off' | 'all' | 'one';
  toggleRepeatMode: () => void;
  isShuffled: boolean;
  toggleShuffle: () => void;
  playTrack: (track: Track, newQueue?: Track[], index?: number) => void;
  startTrackRadio: (track: Track) => Promise<void>;
  playPlaylist: (playlistId: string) => void;
  togglePlayPause: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seekTrack: (seconds: number) => void;
  getAnalyser: () => AnalyserNode | null;
  currentLyrics: LyricsResult | null;
  /** Sonora `state::Lyrics` parity: web-engine state machine + ranked hits.
      In Tauri the Rust chain answers (single result); the web engine drives
      these through `LyricsStore` (follow/prefetch/paint/remember). */
  lyricsState: LyricsState;
  lyricHits: LyricsHit[];
  currentLyricHit: LyricsHit | undefined;
  chooseLyric: (index: number) => void;
  lyricsRevision: number;
  audioQuality: 'normal' | 'high' | 'extreme';
  setAudioQuality: (quality: 'normal' | 'high' | 'extreme') => void;
  audioDspEnabled: boolean;
  toggleAudioDsp: () => void;
  eqState: EqState;
  setEqBand: (band: number, db: number) => void;
  setEqPreset: (preset: string) => void;
  setEqEnabled: (enabled: boolean) => void;
  resetEq: () => void;
  // Internal seams (downward consumers: metadata editor, merged provider).
  setCurrentTrack: (track: Track) => void;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  currentTrackRef: { current: Track | null };
  isPlayingRef: { current: boolean };
  volumeRef: { current: number };
  elapsedTimeRef: { current: number };
  durationTimeRef: { current: number };
}

const PlaybackContext = createContext<PlaybackValue | undefined>(undefined);

export function usePlayback(): PlaybackValue {
  const ctx = useContext(PlaybackContext);
  if (!ctx) throw new Error('usePlayback must be used within a PlaybackProvider');
  return ctx;
}

export const PlaybackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // ── Restored player state (parsed once at boot, shared by init states) ──
  const savedPlayerState = useMemo(() => {
    try {
      const bootUserId = (() => { try { return localStorage.getItem('sadda_user_profile_v1') ? (() => { try { return JSON.parse(localStorage.getItem('sadda_user_profile_v1')!).id || null; } catch { return null; } })() : null; } catch { return null; } })();
      // Prefer the account store; fall back to the pre-isolation global blob (read-only here).
      const scoped = bootUserId ? localStorage.getItem(`sadda_last_player_state_${bootUserId}`) : null;
      const saved = scoped ?? localStorage.getItem('sadda_last_player_state');
      if (saved) return JSON.parse(saved);
    } catch { }
    return null;
  }, []);

  const [currentTrack, setCurrentTrackState] = useState<Track | null>(() => {
    if (savedPlayerState?.currentTrack && !isLegacyDemoTrack(savedPlayerState.currentTrack)) {
      return savedPlayerState.currentTrack;
    }
    return null;
  });

  const [volume, setVolumeState] = useState<number>(() => {
    if (typeof savedPlayerState?.volume === 'number') return savedPlayerState.volume;
    return 70;
  });

  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>(() => {
    if (savedPlayerState?.repeatMode) return savedPlayerState.repeatMode;
    return 'off';
  });

  const [isShuffled, setIsShuffled] = useState<boolean>(() => {
    if (typeof savedPlayerState?.isShuffled === 'boolean') return savedPlayerState.isShuffled;
    return false;
  });

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  // Resolving (finding a stream) and buffering (waiting for audio from a
  // stream that is already set) used to share one boolean that was cleared
  // as soon as `src` was assigned, before any sound. The ref is written
  // synchronously so event handlers always see the latest phase.
  const [loadPhase, setLoadPhaseState] = useState<AudioLoadPhase>('idle');
  const loadPhaseRef = useRef<AudioLoadPhase>('idle');
  // Spinner guarantee (#11): every phase change re-arms the watchdog, so no
  // path can leave the player resolving or buffering forever. The timeout
  // handler is installed by the audio-element effect below.
  const loadWatchdogTimeoutRef = useRef<(phase: 'resolving' | 'buffering') => void>(() => {});
  const loadWatchdogRef = useRef<LoadWatchdog | null>(null);
  if (loadWatchdogRef.current === null) {
    loadWatchdogRef.current = createLoadWatchdog((phase) => loadWatchdogTimeoutRef.current(phase));
  }
  const setLoadPhase = useCallback((phase: AudioLoadPhase) => {
    loadPhaseRef.current = phase;
    setLoadPhaseState(phase);
    loadWatchdogRef.current?.arm(phase);
  }, []);
  // The stream currently in the audio element and the tiers that already
  // failed for this track: play-time recovery uses both to move down the
  // source chain instead of re-resolving the same dead source.
  const activeStreamRef = useRef<ActiveStream | null>(null);
  const excludedTiersRef = useRef<StreamTier[]>([]);
  const isLoadingAudio = loadPhase !== 'idle';
  const [playbackError, setPlaybackError] = useState<PlaybackError | null>(null);
  const dismissPlaybackError = useCallback(() => { setPlaybackError(null); }, []);
  // V4 deterministic guard: coalesce handleEnded ↔ nextTrack race via seq, not wall time.
  const lastAdvanceSeqRef = useRef<number>(-1);
  const [streamBadge, setStreamBadge] = useState<{ source: string; quality: string } | null>(null);
  const [elapsedTime, setElapsedTimeState] = useState<number>(() => {
    const savedTrack = savedPlayerState?.currentTrack as Track | undefined;
    if (
      savedTrack &&
      !isLegacyDemoTrack(savedTrack) &&
      typeof savedPlayerState?.elapsedTime === 'number' &&
      savedPlayerState.elapsedTime > 0
    ) {
      return savedPlayerState.elapsedTime;
    }
    return 0;
  });
  const [durationTime, setDurationTime] = useState<number>(() => {
    if (typeof savedPlayerState?.durationTime === 'number' && savedPlayerState.durationTime > 0) {
      return savedPlayerState.durationTime;
    }
    return 180;
  });

  // Latest-value mirrors
  const isPlayingRef = useRef(isPlaying);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  const volumeRef = useRef(volume);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => {
    if (activeStreamRef.current?.source === 'spotify') {
      void spotifyNativeControl('volume', sliderToGain(volume));
    }
  }, [volume]);
  const elapsedTimeRef = useRef(elapsedTime);
  useEffect(() => { elapsedTimeRef.current = elapsedTime; }, [elapsedTime]);
  const durationTimeRef = useRef(durationTime);
  useEffect(() => { durationTimeRef.current = durationTime; }, [durationTime]);

  // Timestamped position clock (positionClock.ts). Programmatic position
  // changes (track change, seek, restore, crossfade seam) freeze the
  // snapshot at the new value; the <audio> element's own events resume it.
  // The per-tick path in usePlaybackAudioElement uses setElapsedTimeState
  // directly and anchors from the element instead.
  const setElapsedTime = useCallback((value: React.SetStateAction<number>) => {
    const next = typeof value === 'function' ? value(elapsedTimeRef.current) : value;
    elapsedTimeRef.current = next;
    setElapsedTimeState(next);
    publishPosition({ position: next, playing: false });
  }, []);
  // Seed the clock from the restored state once, before any producer runs.
  const clockSeededRef = useRef(false);
  if (!clockSeededRef.current) {
    clockSeededRef.current = true;
    publishPosition({ position: elapsedTime, playing: false, duration: durationTime });
  }
  useEffect(() => { publishPosition({ duration: durationTime }); }, [durationTime]);

  // Playback position to restore after restart: seek once the saved track's stream loads.
  const pendingSeekRef = useRef<{ trackKey: string; position: number } | null>(null);
  useEffect(() => {
    const savedTrack = savedPlayerState?.currentTrack as Track | undefined;
    if (savedTrack && typeof savedPlayerState?.elapsedTime === 'number' && savedPlayerState.elapsedTime > 1) {
      pendingSeekRef.current = {
        trackKey: trackNameKey(savedTrack),
        position: savedPlayerState.elapsedTime,
      };
      log.info('[Player State] Will restore playback position after restart', {
        seconds: Math.floor(savedPlayerState.elapsedTime),
        title: savedTrack.t,
      });
    }
     
  }, []);
  const { currentLyrics, setCurrentLyrics, lyricsStoreRef, lyricsState, setLyricsState, lyricHits, setLyricHits, currentLyricHit, setCurrentLyricHit, lyricsRevision, chooseLyric } = usePlaybackLyrics();
  const { audioQuality, setAudioQuality, audioDspEnabled, toggleAudioDsp, audioRef, audioCtxRef, dspAnalyserRef, controlsRef, eqState, setEqStateInternal, initWebAudioDSP, applyLoudnessDb } = usePlaybackDsp();

  const repeatModeRef = useRef(repeatMode);
  useEffect(() => { repeatModeRef.current = repeatMode; }, [repeatMode]);

  const isShuffledRef = useRef(isShuffled);
  useEffect(() => { isShuffledRef.current = isShuffled; }, [isShuffled]);

  const currentTrackRef = useRef(currentTrack);
  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);

  const recentShuffleHistoryRef = useRef<string[]>([]);
  const { trackStartTimeRef, hasScrobbledRef, fireLastfmNowPlaying, fireLastfmScrobble, audioErrorRetryRef, consecutiveFailuresRef, syncDiscordPresence } = usePlaybackReporting({ currentTrackRef, isPlayingRef, audioRef });

  // Prefetch upcoming tracks when the current track loads
  // (kept inside the [currentTrack] effect below, see loadAudioStream).

  const prevTrackRef = useRef<Track | null>(null);
  const activePlayingTrackKeyRef = useRef<string | null>(null);
  const { xfRef, suppressResolveRef, playbackSeqRef, bumpPlaybackSeq, cancelFade, finishFade, maybeBeginFade } = usePlaybackCrossfade({ audioRef, volumeRef, lastAdvanceSeqRef, setCurrentTrackState, setCurrentLyrics, setElapsedTime, setDurationTime, trackStartTimeRef, hasScrobbledRef, prevTrackRef, activePlayingTrackKeyRef, audioErrorRetryRef, excludedTiersRef, activeStreamRef, setIsPlaying, syncDiscordPresence, audioDspEnabled, eqState, loadPhaseRef, repeatModeRef, isShuffledRef, recentShuffleHistoryRef });

  // Navigation refs (scrobble context attribution): stable ref objects from
  // the Navigation domain — read at event time, never render deps.
  const { activePlaylistIdRef, activeArtistNameRef, activeAlbumDataRef } = useNavigation();
  const { replayTrack, recordTrackPlayAndScrobble } = usePlaybackReplay({ audioRef, setElapsedTime, setIsPlaying, syncDiscordPresence, playbackSeqRef, setLoadPhase, setPlaybackError, setStreamBadge, activeStreamRef, hasScrobbledRef, activePlaylistIdRef, activeAlbumDataRef, activeArtistNameRef, fireLastfmScrobble, trackStartTimeRef });
  const { playTrack, startTrackRadio, playPlaylist, togglePlayPause, toggleRepeatMode, toggleShuffle, nextTrack, prevTrack, seekTrack, setVolume } = usePlaybackActions({ bumpPlaybackSeq, cancelFade, currentTrack, replayTrack, audioRef, activeStreamRef, setCurrentTrackState, setCurrentLyrics, setElapsedTime, setDurationTime, setIsPlaying, setLoadPhase, recentShuffleHistoryRef, syncDiscordPresence, isPlaying, audioCtxRef, currentTrackRef, repeatModeRef, setRepeatMode, isShuffledRef, setIsShuffled, playbackSeqRef, lastAdvanceSeqRef, setVolumeState, controlsRef });
  usePlaybackStreamLoader({ currentTrack, audioRef, activePlayingTrackKeyRef, setLoadPhase, setPlaybackError, isLoadingAudio, suppressResolveRef, prevTrackRef, setCurrentLyrics, trackStartTimeRef, hasScrobbledRef, audioErrorRetryRef, fireLastfmNowPlaying, setLyricHits, setLyricsState, setCurrentLyricHit, lyricsStoreRef, setCurrentTrackState, setElapsedTime, setDurationTime, excludedTiersRef, activeStreamRef, playbackSeqRef, setIsPlaying, initWebAudioDSP, syncDiscordPresence, setStreamBadge, applyLoudnessDb, volume });
  usePlaybackUserScope({ audioRef, setIsPlaying, setCurrentTrackState, setElapsedTime, pendingSeekRef });
  usePlaybackAudioElement({ audioRef, currentTrackRef, consecutiveFailuresRef, audioErrorRetryRef, excludedTiersRef, setLoadPhase, setIsPlaying, setPlaybackError, isPlayingRef, controlsRef, activeStreamRef, playbackSeqRef, setStreamBadge, loadWatchdogTimeoutRef, loadPhaseRef, setElapsedTime, setElapsedTimeTick: setElapsedTimeState, hasScrobbledRef, recordTrackPlayAndScrobble, maybeBeginFade, setDurationTime, pendingSeekRef, syncDiscordPresence, xfRef, lastAdvanceSeqRef, finishFade, repeatModeRef, replayTrack, isShuffledRef, recentShuffleHistoryRef, playTrack, loadWatchdogRef, isPlaying, currentTrack, volume });
  usePlaybackSystemEffects({ currentTrack, isPlayingRef, isPlaying, controlsRef, audioRef, setVolumeState, isShuffledRef, repeatModeRef, volume, repeatMode, isShuffled, elapsedTime, durationTime, elapsedTimeRef });
  const { setCurrentTrack, retryPlayback, getAnalyser, setEqBand, setEqPreset, setEqEnabled, resetEq } = usePlaybackExtras({ setCurrentTrackState, currentTrackRef, setPlaybackError, bumpPlaybackSeq, cancelFade, audioErrorRetryRef, excludedTiersRef, consecutiveFailuresRef, audioRef, activePlayingTrackKeyRef, setIsPlaying, setLoadPhase, dspAnalyserRef, setEqStateInternal });

  // Playback bridge for upward consumers (UI sleep timer, Discord presence).
  playbackBridge.current = {
    audioRef,
    currentTrackRef,
    isPlayingRef,
    syncDiscordPresence,
    pausePlayback: () => {
      if (audioRef.current) audioRef.current.pause();
      setIsPlaying(false);
    },
  } satisfies PlaybackBridgeApi;
  void playbackBridge;

  const playbackValue = useMemo<PlaybackValue>(() => ({
    audioRef,
    currentTrack,
    isPlaying,
    isLoadingAudio,
    loadPhase,
    playbackError,
    dismissPlaybackError,
    retryPlayback,
    streamBadge,
    volume,
    setVolume,
    repeatMode,
    toggleRepeatMode,
    isShuffled,
    toggleShuffle,
    playTrack,
    startTrackRadio,
    playPlaylist,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTrack,
    getAnalyser,
    currentLyrics,
    lyricsState,
    lyricHits,
    currentLyricHit,
    chooseLyric,
    lyricsRevision,
    audioQuality,
    setAudioQuality,
    audioDspEnabled,
    toggleAudioDsp,
    eqState,
    setEqBand,
    setEqPreset,
    setEqEnabled,
    resetEq,
    setCurrentTrack,
    syncDiscordPresence,
    currentTrackRef,
    isPlayingRef,
    volumeRef,
    elapsedTimeRef,
    durationTimeRef,
  }), [
    currentTrack, isPlaying, isLoadingAudio, loadPhase, playbackError, dismissPlaybackError,
    retryPlayback, streamBadge, volume, setVolume,
    repeatMode, toggleRepeatMode, isShuffled, toggleShuffle, playTrack,
    startTrackRadio, playPlaylist, togglePlayPause, nextTrack, prevTrack, seekTrack,
    getAnalyser, currentLyrics, lyricsState, lyricHits, currentLyricHit, chooseLyric,
    lyricsRevision, audioQuality, setAudioQuality, audioDspEnabled,
    toggleAudioDsp, eqState, setEqBand, setEqPreset, setEqEnabled, resetEq,
    setCurrentTrack, syncDiscordPresence, currentTrackRef, isPlayingRef, volumeRef,
    elapsedTimeRef, durationTimeRef,
  ]);

  return (
    <PlaybackContext.Provider value={playbackValue}>
      <PlayerClockProvider elapsedTime={elapsedTime} durationTime={durationTime}>
        {children}
      </PlayerClockProvider>
    </PlaybackContext.Provider>
  );
};
