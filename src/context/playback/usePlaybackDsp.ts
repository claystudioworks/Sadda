// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { EqState, BAND_FREQS_HZ, EQ_FILTER_Q, NUM_BANDS, loadEqState, saveEqState } from '../../lib/equalizerUtils';
import { log } from './shared';
import { registerAudioContext } from '../../services/audio/outputPrefs';
import { NormalizationLevel, NORMALIZATION_CHANGE_EVENT, loadNormalizationLevel, normalizationGain } from '../../lib/loudness';

// Spotify-style brickwall limiter. Only in the graph for Loud mode (which may
// boost quiet tracks) or while the EQ is boosting a band; otherwise the chain
// is gain + EQ only, like Spotify's default Normal level.
function configureLimiter(c: DynamicsCompressorNode, t: number) {
  c.threshold.setValueAtTime(-1.0, t);
  c.knee.setValueAtTime(0, t);
  c.ratio.setValueAtTime(20, t);
  c.attack.setValueAtTime(0.001, t);
  c.release.setValueAtTime(0.1, t);
}

function needsLimiter(level: NormalizationLevel, eqActive: boolean, gains: number[]): boolean {
  return level === 'loud' || (eqActive && gains.some((g) => g > 0));
}

export function usePlaybackDsp(): { audioQuality: 'normal' | 'high' | 'extreme'; setAudioQuality: (_quality: 'normal' | 'high' | 'extreme') => void; audioDspEnabled: boolean; toggleAudioDsp: () => void; audioRef: React.RefObject<HTMLAudioElement | null>; audioCtxRef: React.RefObject<AudioContext | null>; dspAnalyserRef: React.RefObject<AnalyserNode | null>; controlsRef: React.RefObject<{ togglePlayPause: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (s: number) => void; toggleShuffle: () => void; toggleRepeatMode: () => void; } | null>; eqState: EqState; setEqStateInternal: (value: React.SetStateAction<EqState>) => void; initWebAudioDSP: () => void; applyLoudnessDb: (lufs?: number | null, peak?: number | null) => void } {
  // ── Audio Sound Quality & DSP ──────────────────────────────────────────
  const audioQuality: 'normal' | 'high' | 'extreme' = 'extreme';
  const setAudioQuality = useCallback((_quality: 'normal' | 'high' | 'extreme') => { /* fixed at extreme (legacy) */ }, []);
  const [audioDspEnabled, setAudioDspEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sadda_audio_dsp');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });

  const toggleAudioDsp = useCallback(() => {
    setAudioDspEnabled((prev) => {
      const next = !prev;
      try { localStorage.setItem('sadda_audio_dsp', String(next)); } catch { }
      return next;
    });
  }, []);

  // HTML5 Real Audio Element & Web Audio DSP Ref
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const limiterRef = useRef<DynamicsCompressorNode | null>(null);
  const limiterEngagedRef = useRef<boolean>(false);
  const dspAnalyserRef = useRef<AnalyserNode | null>(null);

  // 10-Band EQ filter nodes (peaking biquad, one per band — Sonora equalizer.rs)
  const eqFilterRefs = useRef<BiquadFilterNode[]>([]);
  const loudnessGainRef = useRef<GainNode | null>(null);
  // Stable indirection for OS media-key handlers (registered once; assigned
  // below after the control callbacks are defined to avoid TDZ issues).
  const controlsRef = useRef<{ togglePlayPause: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (s: number) => void; toggleShuffle: () => void; toggleRepeatMode: () => void } | null>(null);

  // EQ state — persisted to localStorage
  const [eqState, setEqStateInternal] = useState<EqState>(() => loadEqState());

  // Spotify "Volume level": quiet / normal / loud / off — persisted, changed from Settings.
  const [normalizationLevel, setNormalizationLevel] = useState<NormalizationLevel>(() => loadNormalizationLevel());
  const normalizationLevelRef = useRef<NormalizationLevel>(normalizationLevel);
  const lastLoudnessRef = useRef<{ lufs: number | null; peak: number | null }>({ lufs: null, peak: null });
  useEffect(() => {
    const onChange = (e: Event) => {
      const level = (e as CustomEvent<NormalizationLevel>).detail;
      if (level) setNormalizationLevel(level);
    };
    window.addEventListener(NORMALIZATION_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(NORMALIZATION_CHANGE_EVENT, onChange);
  }, []);

  const initWebAudioDSP = useCallback(() => {
    if (audioCtxRef.current || !audioRef.current) {
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch((err) => log.debug('Resuming AudioContext failed', err));
      }
      return;
    }
    try {
      const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) return;
      const ctx = new AudioContextClass();
      const source = ctx.createMediaElementSource(audioRef.current);

      const loudness = ctx.createGain();
      loudness.gain.setValueAtTime(1.0, ctx.currentTime);
      loudnessGainRef.current = loudness;

      const isEqActive = audioDspEnabled && eqState.enabled;
      const eqFilters: BiquadFilterNode[] = BAND_FREQS_HZ.map((freq, i) => {
        const f = ctx.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.setValueAtTime(freq, ctx.currentTime);
        f.Q.setValueAtTime(EQ_FILTER_Q, ctx.currentTime);
        const gain = isEqActive ? (eqState.gains[i] ?? 0) : 0;
        f.gain.setValueAtTime(gain, ctx.currentTime);
        return f;
      });
      eqFilterRefs.current = eqFilters;

      const limiter = ctx.createDynamicsCompressor();
      configureLimiter(limiter, ctx.currentTime);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;

      source.connect(loudness);
      loudness.connect(eqFilters[0]);
      for (let i = 0; i < eqFilters.length - 1; i++) {
        eqFilters[i].connect(eqFilters[i + 1]);
      }
      const eqOut = eqFilters[eqFilters.length - 1];
      const engage = needsLimiter(normalizationLevelRef.current, isEqActive, eqState.gains);
      if (engage) {
        eqOut.connect(limiter);
        limiter.connect(analyser);
      } else {
        eqOut.connect(analyser);
      }
      limiterEngagedRef.current = engage;
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      // With DSP on, audio leaves through the context: route it to the saved output device.
      registerAudioContext(ctx);
      limiterRef.current = limiter;
      dspAnalyserRef.current = analyser;

      if (ctx.state === 'suspended') {
        ctx.resume().catch((err) => log.debug('Resuming AudioContext failed', err));
      }
      log.debug('WebAudio Studio DSP + Master Equalizer initialized');
    } catch (e) {
      log.warn('WebAudio DSP init notice', e);
    }
  }, [audioDspEnabled, eqState.enabled, eqState.gains]);

  // Per-track normalization gain. `lufs` is the stream's `loudness_db`, which
  // YouTube reports RELATIVE to -14 LUFS (see lib/loudness.ts).
  const applyLoudnessDb = useCallback((lufs?: number | null, peak?: number | null) => {
    lastLoudnessRef.current = { lufs: lufs ?? null, peak: peak ?? null };
    const ctx = audioCtxRef.current;
    const node = loudnessGainRef.current;
    if (!ctx || !node) return;
    const gain = normalizationGain(lufs, peak, normalizationLevelRef.current);
    node.gain.setTargetAtTime(gain, ctx.currentTime, 0.04);
  }, []);

  // Level changed in Settings: re-apply the current track's gain immediately.
  useEffect(() => {
    normalizationLevelRef.current = normalizationLevel;
    const { lufs, peak } = lastLoudnessRef.current;
    applyLoudnessDb(lufs, peak);
  }, [normalizationLevel, applyLoudnessDb]);

  // Splice the limiter in or out when Loud mode or EQ boost changes.
  useEffect(() => {
    const ctx = audioCtxRef.current;
    const filters = eqFilterRefs.current;
    const limiter = limiterRef.current;
    const analyser = dspAnalyserRef.current;
    if (!ctx || !limiter || !analyser || filters.length !== NUM_BANDS) return;
    const engage = needsLimiter(normalizationLevel, audioDspEnabled && eqState.enabled, eqState.gains);
    if (engage === limiterEngagedRef.current) return;
    const eqOut = filters[filters.length - 1];
    try {
      eqOut.disconnect();
      limiter.disconnect();
      if (engage) {
        eqOut.connect(limiter);
        limiter.connect(analyser);
      } else {
        eqOut.connect(analyser);
      }
      limiterEngagedRef.current = engage;
    } catch (e) {
      log.warn('Limiter rewire failed', e);
    }
  }, [normalizationLevel, audioDspEnabled, eqState.enabled, eqState.gains]);

  // Live EQ & DSP update: push gain changes to the filter nodes.
  useEffect(() => {
    const ctx = audioCtxRef.current;
    const filters = eqFilterRefs.current;
    if (!ctx || filters.length !== NUM_BANDS) return;
    const isEqActive = audioDspEnabled && eqState.enabled;
    filters.forEach((f, i) => {
      const db = isEqActive ? (eqState.gains[i] ?? 0) : 0;
      f.gain.setTargetAtTime(db, ctx.currentTime, 0.01);
    });
    saveEqState(eqState);
  }, [eqState, audioDspEnabled]);

  return { audioQuality, setAudioQuality, audioDspEnabled, toggleAudioDsp, audioRef, audioCtxRef, dspAnalyserRef, controlsRef, eqState, setEqStateInternal, initWebAudioDSP, applyLoudnessDb };
}
