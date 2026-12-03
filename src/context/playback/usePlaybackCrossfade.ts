// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import React, { useRef, useCallback, useEffect } from 'react';
import { Track } from '../../types';
import { TauriBackendService } from '../../utils/tauriBackend';
import { type LyricsResult } from '../../services/metadata/lyrics';
import { sliderToGain } from '../../lib/volumeUtils';
import { EqState } from '../../lib/equalizerUtils';
import { trackNameKey } from '../../utils/identity';
import { cleanTrackMetadata } from '../../utils/artistFilter';
import { type StreamTier } from '../../utils/backend/audio';
import { type ActiveStream } from '../../services/audio/playbackFailure';
import { uiBridge, queueBridge } from '../bridges';
import { log, pickShuffledTrackIndex, rampAudioVolume, AudioLoadPhase } from './shared';
import { applyOutputPrefs } from '../../services/audio/outputPrefs';
import { DISPLAY_PREF_KEYS, readPref } from '../../utils/displayPrefs';
import { useStableCallback } from '../../hooks/useStableCallback';
import { nextQueueIndex } from '../queue/queueModel';

export interface PlaybackCrossfadeDeps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  volumeRef: React.RefObject<number>;
  lastAdvanceSeqRef: React.RefObject<number>;
  setCurrentTrackState: (value: React.SetStateAction<Track | null>) => void;
  setCurrentLyrics: (value: React.SetStateAction<LyricsResult | null>) => void;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  setDurationTime: (value: React.SetStateAction<number>) => void;
  trackStartTimeRef: React.RefObject<number>;
  hasScrobbledRef: React.RefObject<boolean>;
  prevTrackRef: React.RefObject<Track | null>;
  activePlayingTrackKeyRef: React.RefObject<string | null>;
  audioErrorRetryRef: React.RefObject<number>;
  excludedTiersRef: React.RefObject<StreamTier[]>;
  activeStreamRef: React.RefObject<ActiveStream | null>;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  audioDspEnabled: boolean;
  eqState: EqState;
  loadPhaseRef: React.RefObject<AudioLoadPhase>;
  repeatModeRef: React.RefObject<'off' | 'all' | 'one'>;
  isShuffledRef: React.RefObject<boolean>;
  recentShuffleHistoryRef: React.RefObject<string[]>;
}

interface Crossfade {
  shadow: HTMLAudioElement;
  url: string;
  queue: Track[];
  fromIndex: number;
  idx: number;
  stream: ActiveStream;
  timer?: ReturnType<typeof setInterval>;
}

export function usePlaybackCrossfade(deps: PlaybackCrossfadeDeps) {
  const { audioRef, volumeRef, lastAdvanceSeqRef, setCurrentTrackState, setCurrentLyrics, setElapsedTime, setDurationTime, trackStartTimeRef, hasScrobbledRef, prevTrackRef, activePlayingTrackKeyRef, audioErrorRetryRef, excludedTiersRef, activeStreamRef, setIsPlaying, syncDiscordPresence, audioDspEnabled, eqState, loadPhaseRef, repeatModeRef, isShuffledRef, recentShuffleHistoryRef } = deps;

  // ── Crossfade / seamless overlap engine ────────────────────────────────
  const xfRef = useRef<Crossfade | null>(null);
  const pendingFadeRef = useRef<symbol | null>(null);
  const suppressResolveRef = useRef(false);

  // Selection generation token — the "request guard" for playback.
  const playbackSeqRef = useRef(0);
  const bumpPlaybackSeq = useCallback(() => { playbackSeqRef.current += 1; }, []);

  const cancelFade = useCallback((restoreVolume: boolean) => {
    pendingFadeRef.current = null;
    const f = xfRef.current;
    xfRef.current = null;
    if (!f) return;
    clearInterval(f.timer);
    try { f.shadow.pause(); f.shadow.removeAttribute('src'); f.shadow.load(); } catch {}
    if (restoreVolume && audioRef.current) {
      try { rampAudioVolume(audioRef.current, sliderToGain(volumeRef.current)); } catch {}
    }
  }, []);

  useEffect(() => () => cancelFade(false), [cancelFade]);

  const readCrossfadeSecs = useCallback((): number => {
    try {
      const v = parseFloat(localStorage.getItem('sadda_crossfade_secs') || '0');
      if (!isFinite(v) || v < 2) return 0;
      return Math.min(12, v);
    } catch { return 0; }
  }, []);

  const finishFade = useCallback(() => {
    const f = xfRef.current;
    if (!f) return false;
    const qb = queueBridge.current;
    if (qb?.queueRef.current !== f.queue || qb.queueIndexRef.current !== f.fromIndex ||
        repeatModeRef.current === 'one' || uiBridge.current?.sleepTimerRef.current === 'end_of_track') {
      cancelFade(true);
      return false;
    }
    xfRef.current = null;
    clearInterval(f.timer);
    const el = audioRef.current;
    const shadowTime = (() => { try { return f.shadow.currentTime || 0; } catch { return 0; } })();
    const g = (() => { try { return sliderToGain(volumeRef.current); } catch { return 1; } })();
    // Seam on the primary element: same buffered URL, resume where the
    // shadow is. No listener/DSP rewiring needed — everything keeps working.
    lastAdvanceSeqRef.current = playbackSeqRef.current;
    bumpPlaybackSeq();
    suppressResolveRef.current = true;
    try { f.shadow.pause(); } catch {}
    const clean = cleanTrackMetadata(f.queue[f.idx]);
    queueBridge.current?.setQueueIndex(f.idx);
    setCurrentTrackState(clean);
    setCurrentLyrics(
      clean.syncedLyrics || clean.lyrics
        ? { plainLyrics: clean.lyrics, syncedLyrics: clean.syncedLyrics }
        : null
    );
    setElapsedTime(Math.floor(shadowTime));
    setDurationTime(clean.durationSec ? Number(clean.durationSec) : 0);
    trackStartTimeRef.current = Math.floor(Date.now() / 1000) - Math.floor(shadowTime);
    hasScrobbledRef.current = false;
    prevTrackRef.current = clean;
    activePlayingTrackKeyRef.current = trackNameKey(clean);
    if (el) {
      try {
        // The seam skips loadAudioStream, so reset recovery state here.
        audioErrorRetryRef.current = 0;
        excludedTiersRef.current = [];
        activeStreamRef.current = f.stream;
        el.src = f.url;
        el.currentTime = Math.max(0, shadowTime - 0.15);
        rampAudioVolume(el, g); // glide back up after the seam (audio.rs RAMP)
        el.play().then(() => {
          setIsPlaying(true);
          syncDiscordPresence(clean, true, Math.floor(shadowTime));
        }).catch((err) => log.debug('play() after crossfade seam failed', err));
      } catch {}
    }
    try { f.shadow.removeAttribute('src'); f.shadow.load(); } catch {}
    // Keep the prefetch pipeline warm (playTrack normally does this).
    try {
      const qq = queueBridge.current?.queueRef.current;
      if (qq && qq.length > 2) {
        const n1 = qq[(f.idx + 1) % qq.length];
        if (n1) TauriBackendService.prefetchAudioStream(n1);
      }
    } catch {}
    return true;
  }, [bumpPlaybackSeq, cancelFade, syncDiscordPresence]);

  const beginFade = useCallback(async (queue: Track[], fromIndex: number, nextIdx: number, secs: number) => {
    const request = Symbol();
    pendingFadeRef.current = request;
    const seq = playbackSeqRef.current;
    const isCurrent = () => {
      const qb = queueBridge.current;
      const audio = audioRef.current;
      return pendingFadeRef.current === request && playbackSeqRef.current === seq &&
        qb?.queueRef.current === queue && qb.queueIndexRef.current === fromIndex &&
        audio && !audio.paused && !audio.ended;
    };
    let shadow: HTMLAudioElement | undefined;
    try {
      const detailed = await TauriBackendService.resolveAudioStreamDetailed(queue[nextIdx]);
      const url = detailed?.url;
      if (!url || !isCurrent()) return;
      const g = sliderToGain(volumeRef.current);
      shadow = new Audio();
      shadow.crossOrigin = 'anonymous';
      shadow.preload = 'auto';
      shadow.src = url;
      applyOutputPrefs(shadow); // same speed + output device as the main player
      shadow.volume = 0;
      await shadow.play();
      if (!isCurrent()) return;
      const fade: Crossfade = {
        shadow, url, queue, fromIndex, idx: nextIdx,
        stream: { source: detailed.source, tier: detailed.tier },
      };
      xfRef.current = fade;
      const step = 0.1 / secs;
      let p = 0;
      fade.timer = setInterval(() => {
        if (!xfRef.current) return;
        p = Math.min(1, p + step);
        try {
          if (audioRef.current) audioRef.current.volume = g * (1 - p);
          fade.shadow.volume = g * p;
        } catch {}
        if (p >= 1) finishFade();
      }, 100);
    } catch (error) {
      log.debug('Could not start crossfade', error);
    } finally {
      if (pendingFadeRef.current === request) pendingFadeRef.current = null;
      if (shadow && xfRef.current?.shadow !== shadow) {
        try { shadow.pause(); shadow.removeAttribute('src'); shadow.load(); } catch {}
      }
    }
  }, [finishFade]);

  const maybeBeginFade = useStableCallback((el: HTMLAudioElement) => {
    try {
      // B10: the fade-in shadow is a raw Audio() element outside the DSP
      // graph (EQ/compressor/analyser). Fading while DSP is live would
      // audibly shift tone mid-fade — advance gaplessly instead.
      if (audioDspEnabled && eqState.enabled) return;
      const secs = readCrossfadeSecs();
      if (secs <= 0 || xfRef.current || pendingFadeRef.current || loadPhaseRef.current !== 'idle') return;
      if (!isFinite(el.duration) || el.duration <= 0) return;
      const remaining = el.duration - el.currentTime;
      if (!(remaining <= secs && remaining > 1)) return;
      const qq = queueBridge.current?.queueRef.current;
      const idx = queueBridge.current?.queueIndexRef.current ?? 0;
      const repeat = repeatModeRef.current;
      if (!qq || repeat === 'one' || uiBridge.current?.sleepTimerRef.current === 'end_of_track') return;
      const next = nextQueueIndex(qq, idx, {
        repeat,
        shuffle: isShuffledRef.current,
        hideExplicit: readPref(DISPLAY_PREF_KEYS.hideExplicit, 'false') === 'true',
        pickShuffled: () => pickShuffledTrackIndex(qq, idx, recentShuffleHistoryRef.current,
          uiBridge.current?.shuffleStyleRef.current ?? 'fewer-repeats'),
      });
      if (next !== null && next !== idx) void beginFade(qq, idx, next, secs);
    } catch { /* never break playback */ }
  });

  return { suppressResolveRef, playbackSeqRef, bumpPlaybackSeq, cancelFade, finishFade, maybeBeginFade };
}
