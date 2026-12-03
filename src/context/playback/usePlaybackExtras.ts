// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import React, { useCallback } from 'react';
import { Track } from '../../types';
import { EqState, EQ_PRESETS, NUM_BANDS, detectPreset } from '../../lib/equalizerUtils';
import { type StreamTier } from '../../utils/backend/audio';
import { log, AudioLoadPhase, PlaybackError } from './shared';

export interface PlaybackExtrasDeps {
  setCurrentTrackState: (value: React.SetStateAction<Track | null>) => void;
  currentTrackRef: React.RefObject<Track | null>;
  setPlaybackError: (value: React.SetStateAction<PlaybackError | null>) => void;
  bumpPlaybackSeq: () => void;
  cancelFade: (restoreVolume: boolean) => void;
  audioErrorRetryRef: React.RefObject<number>;
  excludedTiersRef: React.RefObject<StreamTier[]>;
  consecutiveFailuresRef: React.RefObject<number>;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  activePlayingTrackKeyRef: React.RefObject<string | null>;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  setLoadPhase: (phase: AudioLoadPhase) => void;
  dspAnalyserRef: React.RefObject<AnalyserNode | null>;
  setEqStateInternal: (value: React.SetStateAction<EqState>) => void;
}

export function usePlaybackExtras(deps: PlaybackExtrasDeps): { setCurrentTrack: (track: Track) => void; retryPlayback: () => void; getAnalyser: () => AnalyserNode | null; setEqBand: (band: number, db: number) => void; setEqPreset: (preset: string) => void; setEqEnabled: (enabled: boolean) => void; resetEq: () => void } {
  const { setCurrentTrackState, currentTrackRef, setPlaybackError, bumpPlaybackSeq, cancelFade, audioErrorRetryRef, excludedTiersRef, consecutiveFailuresRef, audioRef, activePlayingTrackKeyRef, setIsPlaying, setLoadPhase, dspAnalyserRef, setEqStateInternal } = deps;

  const setCurrentTrack = useCallback((track: Track) => {
    setCurrentTrackState(track);
    currentTrackRef.current = track;
  }, []);

  // Retry from the player bar's error row: run the normal load path again
  // for the current track (fresh resolve, load phases, error reporting).
  // A replay would first try the source that just failed.
  const retryPlayback = useCallback(() => {
    const track = currentTrackRef.current;
    setPlaybackError(null);
    if (!track) return;
    log.info('[Track Playback] Retry requested', { title: track.t, artist: track.a });
    bumpPlaybackSeq();
    cancelFade(true);
    audioErrorRetryRef.current = 0;
    excludedTiersRef.current = [];
    consecutiveFailuresRef.current = 0;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    // Forget the active key so the [currentTrack] effect treats the copied
    // object as a real track change, not a metadata-only update.
    activePlayingTrackKeyRef.current = null;
    setIsPlaying(true);
    setLoadPhase('resolving');
    setCurrentTrackState({ ...track });
  }, [bumpPlaybackSeq, cancelFade, setLoadPhase]);

  const getAnalyser = useCallback((): AnalyserNode | null => dspAnalyserRef.current, []);

  // EQ setters
  const setEqBand = useCallback((band: number, db: number) => {
    setEqStateInternal(prev => {
      const gains = [...prev.gains];
      gains[band] = Math.max(-12, Math.min(12, db));
      return { ...prev, gains, preset: detectPreset(gains) };
    });
  }, []);

  const setEqPreset = useCallback((preset: string) => {
    const gains = EQ_PRESETS[preset] ?? Array(NUM_BANDS).fill(0);
    setEqStateInternal(prev => ({ ...prev, gains: [...gains], preset }));
  }, []);

  const setEqEnabled = useCallback((enabled: boolean) => {
    setEqStateInternal(prev => ({ ...prev, enabled }));
  }, []);

  const resetEq = useCallback(() => {
    setEqStateInternal({ enabled: true, gains: Array(NUM_BANDS).fill(0), preset: 'Flat' });
  }, []);

  return { setCurrentTrack, retryPlayback, getAnalyser, setEqBand, setEqPreset, setEqEnabled, resetEq };
}
