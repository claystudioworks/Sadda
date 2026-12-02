// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* eslint-disable react-hooks/exhaustive-deps */
import React, { useEffect } from 'react';
import { Track } from '../../types';
import { TauriBackendService } from '../../utils/tauriBackend';
import { sliderToGain } from '../../lib/volumeUtils';
import { trackNameKey } from '../../utils/identity';
import { redactUrl } from '../../utils/logger';
import { type StreamTier } from '../../utils/backend/audio';
import { classifyMediaFailure, planRecovery, type ActiveStream } from '../../services/audio/playbackFailure';
import { type LoadWatchdog } from '../../services/audio/loadWatchdog';
import { traceEvent, reportPlaybackFailure, markPlaybackTraceOk, describeAudioElement, describeError } from '../../services/audio/playbackTrace';
import { uiBridge, queueBridge } from '../bridges';
import { log, MEDIA_ERROR_KINDS, isPlayEarned, pickShuffledTrackIndex, rampAudioVolume, AudioLoadPhase, PlaybackError } from './shared';
import { anchorFromMedia, publishPosition } from './positionClock';
import { registerMediaElement } from '../../services/audio/outputPrefs';
import { spotifyNativeControl } from '../../utils/backend/spotify';
import { isTauriEnvironment } from '../../utils/tauriBackend';

export interface PlaybackAudioElementDeps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  currentTrackRef: React.RefObject<Track | null>;
  consecutiveFailuresRef: React.RefObject<number>;
  audioErrorRetryRef: React.RefObject<number>;
  excludedTiersRef: React.RefObject<StreamTier[]>;
  setLoadPhase: (phase: AudioLoadPhase) => void;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  setPlaybackError: (value: React.SetStateAction<PlaybackError | null>) => void;
  isPlayingRef: React.RefObject<boolean>;
  controlsRef: React.RefObject<{ togglePlayPause: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (s: number) => void; toggleShuffle: () => void; toggleRepeatMode: () => void; } | null>;
  activeStreamRef: React.RefObject<ActiveStream | null>;
  playbackSeqRef: React.RefObject<number>;
  setStreamBadge: (value: React.SetStateAction<{ source: string; quality: string; } | null>) => void;
  loadWatchdogTimeoutRef: React.RefObject<(phase: 'resolving' | 'buffering') => void>;
  loadPhaseRef: React.RefObject<AudioLoadPhase>;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  /** Raw 1 Hz state setter for the `timeupdate` tick (does not touch the position clock). */
  setElapsedTimeTick: (value: number) => void;
  hasScrobbledRef: React.RefObject<boolean>;
  recordTrackPlayAndScrobble: (track: Track, elapsedSec: number, durationSec: number) => void;
  maybeBeginFade: (el: HTMLAudioElement) => void;
  setDurationTime: (value: React.SetStateAction<number>) => void;
  pendingSeekRef: React.RefObject<{ trackKey: string; position: number; } | null>;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  xfRef: React.RefObject<{ shadow: HTMLAudioElement; url: string; track: Track; idx: number; stream: ActiveStream; timer: ReturnType<typeof setInterval> | null; done: boolean; } | null>;
  lastAdvanceSeqRef: React.RefObject<number>;
  finishFade: () => void;
  repeatModeRef: React.RefObject<'off' | 'all' | 'one'>;
  replayTrack: (track: Track) => void;
  isShuffledRef: React.RefObject<boolean>;
  recentShuffleHistoryRef: React.RefObject<string[]>;
  playTrack: (track: Track, newQueue?: Track[], index?: number) => void;
  loadWatchdogRef: React.RefObject<LoadWatchdog | null>;
  isPlaying: boolean;
  currentTrack: Track | null;
  volume: number;
}

export function usePlaybackAudioElement(deps: PlaybackAudioElementDeps): void {
  const { audioRef, currentTrackRef, consecutiveFailuresRef, audioErrorRetryRef, excludedTiersRef, setLoadPhase, setIsPlaying, setPlaybackError, isPlayingRef, controlsRef, activeStreamRef, playbackSeqRef, setStreamBadge, loadWatchdogTimeoutRef, loadPhaseRef, setElapsedTime, setElapsedTimeTick, hasScrobbledRef, recordTrackPlayAndScrobble, maybeBeginFade, setDurationTime, pendingSeekRef, syncDiscordPresence, xfRef, lastAdvanceSeqRef, finishFade, repeatModeRef, replayTrack, isShuffledRef, recentShuffleHistoryRef, playTrack, loadWatchdogRef, isPlaying, currentTrack, volume } = deps;

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => listen<{
      kind: 'playing' | 'paused' | 'position' | 'ended' | 'unavailable' | 'stopped';
      trackId: string;
      positionMs?: number | null;
    }>('spotify-native-event', ({ payload }) => {
      const cur = currentTrackRef.current;
      if (activeStreamRef.current?.source !== 'spotify' || !cur || cur.id !== payload.trackId) return;
      if (typeof payload.positionMs === 'number') {
        const seconds = payload.positionMs / 1000;
        setElapsedTimeTick(Math.floor(seconds));
        publishPosition({ position: seconds, playing: payload.kind === 'playing' ? true : payload.kind === 'paused' ? false : undefined });
        const duration = Number(cur.durationSec) || 180;
        if (!hasScrobbledRef.current && isPlayEarned(seconds, duration)) {
          recordTrackPlayAndScrobble(cur, seconds, duration);
        }
        try {
          navigator.mediaSession?.setPositionState?.({ duration, position: Math.min(seconds, duration), playbackRate: 1 });
        } catch { /* unsupported by this WebView */ }
      }
      switch (payload.kind) {
        case 'playing':
          setIsPlaying(true);
          setLoadPhase('idle');
          publishPosition({ playing: true });
          break;
        case 'paused':
          setIsPlaying(false);
          publishPosition({ playing: false });
          break;
        case 'ended':
          publishPosition({ playing: false });
          audioRef.current?.dispatchEvent(new Event('ended'));
          break;
        case 'unavailable': {
          activeStreamRef.current = null;
          void spotifyNativeControl('stop');
          void TauriBackendService.resolveAudioStreamOutcome(cur).then(outcome => {
            if (currentTrackRef.current?.id !== cur.id || !audioRef.current) return;
            if (!outcome.ok) {
              setLoadPhase('idle');
              setIsPlaying(false);
              setPlaybackError({ kind: 'playback-failed', trackTitle: cur.t });
              return;
            }
            activeStreamRef.current = { source: outcome.stream.source, tier: outcome.stream.tier };
            setStreamBadge({ source: outcome.stream.source, quality: outcome.stream.quality });
            audioRef.current.src = outcome.stream.url;
            void audioRef.current.play();
          });
          break;
        }
        default:
          break;
      }
    })).then(stop => {
      if (disposed) stop(); else unlisten = stop;
    }).catch(error => log.debug('Spotify native event listener unavailable', error));
    return () => { disposed = true; unlisten?.(); };
  }, [audioRef, activeStreamRef, controlsRef, currentTrackRef, repeatModeRef, setElapsedTimeTick, setIsPlaying, setLoadPhase, setPlaybackError, setStreamBadge, hasScrobbledRef, recordTrackPlayAndScrobble]);

  // Initialize Audio Element
  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audioRef.current = audio;
    // Saved playback speed + output device (outputPrefs.ts).
    const unregisterOutput = registerMediaElement(audio);
    log.info('Audio element created');

    audio.onplay = () => {
      const cur = currentTrackRef.current;
      consecutiveFailuresRef.current = 0;
      if (cur) {
        log.info(`[Track Playback] Playing: "${cur.t}" by "${cur.a}" | Source Link: ${redactUrl(audio.src || cur.audioUrl || 'N/A')}`);
      }
    };

    // Recovery is exhausted for the current track. Policy unchanged from
    // before: stop after 3 tracks failed in a row, stay paused when the user
    // paused, otherwise skip to the next track.
    const giveUpOnTrack = (cur: Track) => {
      audioErrorRetryRef.current = 0;
      excludedTiersRef.current = [];
      const consecutive = consecutiveFailuresRef.current + 1;
      consecutiveFailuresRef.current = consecutive;
      // Sonora policy: three unrecoverable failures in a row (e.g. the
      // connection dropped) stop playback instead of skipping the queue.
      if (consecutive >= 3) {
        log.error(`[Track Playback] ${consecutive} consecutive failures — stopping playback`);
        reportPlaybackFailure('stopped-after-failures', { consecutiveFailures: consecutive, audio: describeAudioElement(audio) }, cur);
        consecutiveFailuresRef.current = 0;
        try { audio.pause(); } catch {}
        setLoadPhase('idle');
        setIsPlaying(false);
        setPlaybackError({ kind: 'stopped-after-failures', trackTitle: cur.t });
        uiBridge.current?.showToast(
          uiBridge.current.languageRef.current === 'ar'
            ? 'توقف التشغيل بعد عدة أخطاء متتالية. تحقق من اتصالك.'
            : 'Playback stopped after several tracks failed in a row. Check your connection.',
          'error'
        );
        return;
      }
      // Sonora policy: pausing while a track fails keeps playback paused —
      // never auto-skip-and-play over an explicit pause.
      if (!isPlayingRef.current) {
        log.info(`[Track Playback] Recovery exhausted while paused — staying paused (failure ${consecutive}/3)`);
        reportPlaybackFailure('recovery-exhausted', { consecutiveFailures: consecutive, whilePaused: true, audio: describeAudioElement(audio) }, cur);
        setLoadPhase('idle');
        setPlaybackError({ kind: 'playback-failed', trackTitle: cur.t });
        return;
      }
      log.error(`[Track Playback] Recovery exhausted for "${cur.t}" — skipping to next track`);
      reportPlaybackFailure('recovery-exhausted', { consecutiveFailures: consecutive, action: 'skip-to-next', audio: describeAudioElement(audio) }, cur);
      // Settle the phase now: the skip below starts a new load, and nothing
      // may stay "loading" if it does not (e.g. end of the queue).
      setLoadPhase('idle');
      uiBridge.current?.showToast(
        uiBridge.current.languageRef.current === 'ar'
          ? `تعذر تشغيل "${cur.t}"، تم التخطي`
          : `Couldn't play "${cur.t}", skipped`,
        'info'
      );
      setTimeout(() => { controlsRef.current?.nextTrack(); }, 150);
    };

    // Play-time recovery (docs/PLAYBACK_FAILURES.md). Runs for a MediaError
    // on a stream that already resolved (expired URL, 403, decoder error),
    // for a recovery step that failed, and for the buffering watchdog.
    // First a refresh (evict every cache layer, resolve again), then a
    // fallback that excludes the tier that failed, so the source chain
    // (YouTube, SoundCloud, preview, web) really moves on.
    const recoverFromPlaybackFailure = (opts: { stalled?: boolean } = {}) => {
      if (activeStreamRef.current?.source === 'spotify') return;
      const cur = currentTrackRef.current;
      if (!cur) return;
      // MediaError's fields are non-enumerable, so logging the object itself
      // printed `{}` — spell out what went wrong.
      const mediaErr = opts.stalled ? null : audio.error;
      const stream = activeStreamRef.current;
      const failure = classifyMediaFailure({
        code: mediaErr?.code ?? null,
        message: mediaErr?.message ?? null,
        stream,
        stalled: opts.stalled,
      });
      const attempt = audioErrorRetryRef.current;
      const step = planRecovery({ failure, attempt, stream, excluded: excludedTiersRef.current });
      log.error('[Track Playback] Audio element error', {
        title: cur.t,
        code: mediaErr?.code ?? null,
        kind: opts.stalled ? 'STALL' : mediaErr ? (MEDIA_ERROR_KINDS[mediaErr.code] ?? 'UNKNOWN') : 'SYNTHETIC',
        message: mediaErr?.message || null,
        failure,
        source: stream?.source ?? null,
        tier: stream?.tier ?? null,
        networkState: audio.networkState,
        readyState: audio.readyState,
        attempt,
        next: step.action,
        exclude: step.excludeTiers,
        src: redactUrl(audio.src),
      });

      traceEvent('media:error', opts.stalled ? 'Buffering stalled' : `Audio element error: ${mediaErr ? (MEDIA_ERROR_KINDS[mediaErr.code] ?? 'UNKNOWN') : 'no MediaError'}`, {
        code: mediaErr?.code ?? null,
        message: mediaErr?.message || null,
        failure,
        source: stream?.source ?? null,
        tier: stream?.tier ?? null,
        audio: describeAudioElement(audio),
      }, cur);
      traceEvent('recovery:plan', `Recovery attempt ${attempt + 1}: ${step.action}`, { failure, excludeTiers: step.excludeTiers }, cur);

      if (step.action === 'give-up') {
        giveUpOnTrack(cur);
        return;
      }

      audioErrorRetryRef.current = attempt + 1;
      excludedTiersRef.current = step.excludeTiers;
      // Keep the position when a stream dies mid-song (expired URL, stall).
      const resumeAt = Number.isFinite(audio.currentTime) && audio.currentTime > 1 ? audio.currentTime : 0;
      const errSeq = playbackSeqRef.current;
      log.info(`[Track Playback] Recovery #${attempt + 1} (${step.action}, ${failure}): "${cur.t}" by "${cur.a}"`, {
        exclude: step.excludeTiers,
      });
      setLoadPhase('resolving');

      (async () => {
        // Every cache layer, or the resolve hands back the same dead URL.
        await TauriBackendService.evictStreamCache(cur);
        return TauriBackendService.resolveAudioStreamDetailed(cur, {
          forceBypassCache: true,
          excludeTiers: step.excludeTiers,
        });
      })()
        .then((fresh) => {
          if (playbackSeqRef.current !== errSeq) return;
          if (!isPlayingRef.current && !audio.src) {
            setLoadPhase('idle');
            return;
          }
          if (!fresh) {
            log.warn(`[Track Playback] ${step.action} found no source`, { title: cur.t, exclude: step.excludeTiers });
            traceEvent('recovery:fail', `${step.action} found no source`, { excludeTiers: step.excludeTiers }, cur);
            giveUpOnTrack(cur);
            return;
          }
          if (audio.src === fresh.url) {
            // Same URL again: count it as a failed step and move on.
            log.warn(`[Track Playback] ${step.action} returned the same URL`, { title: cur.t, source: fresh.source });
            traceEvent('recovery:fail', `${step.action} returned the same (dead) URL`, { source: fresh.source, tier: fresh.tier ?? null }, cur);
            recoverFromPlaybackFailure(opts);
            return;
          }
          log.info(`[Track Playback] Recovered via ${step.action}: "${cur.t}" | Source: ${fresh.source} | Tier: ${fresh.tier ?? 'unknown'} | Link: ${redactUrl(fresh.url)}`);
          traceEvent('recovery:resolved', `${step.action} found a new stream`, { source: fresh.source, tier: fresh.tier ?? null, url: redactUrl(fresh.url), resumeAt }, cur);
          activeStreamRef.current = { source: fresh.source, tier: fresh.tier };
          setStreamBadge(fresh.quality ? { source: fresh.source, quality: fresh.quality } : null);
          audio.src = fresh.url;
          if (resumeAt > 0) {
            audio.addEventListener('loadedmetadata', () => {
              try { audio.currentTime = resumeAt; } catch { /* seek unsupported: start over */ }
            }, { once: true });
          }
          if (!isPlayingRef.current) {
            // Paused while recovery resolved: keep the new source ready for
            // the next play, but never start playback over a pause.
            setLoadPhase('idle');
            return;
          }
          // `playing` clears the phase; the watchdog bounds the wait.
          setLoadPhase('buffering');
          audio.play().catch((err) => {
            // A source error also fires `error`, which continues the chain.
            if (err?.name === 'AbortError') return;
            traceEvent('play:rejected', `play() after ${step.action} rejected`, { error: describeError(err) }, cur);
            log.warn(`[Track Playback] play() after ${step.action} rejected`, {
              title: cur.t,
              error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
            });
          });
        })
        .catch((err) => {
          if (playbackSeqRef.current !== errSeq) return;
          traceEvent('recovery:fail', `${step.action} threw`, { error: describeError(err) }, cur);
          log.warn(`[Track Playback] ${step.action} threw`, {
            title: cur.t,
            error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          });
          recoverFromPlaybackFailure(opts);
        });
    };

    audio.onerror = () => {
      if (!audio.src || audio.src === '' || audio.src === window.location.href) {
        return;
      }
      recoverFromPlaybackFailure();
    };

    // Spinner guarantee: a phase that outlives its watchdog limit ends in an
    // error (resolving) or in play-time recovery (buffering). See
    // services/audio/loadWatchdog.ts.
    loadWatchdogTimeoutRef.current = (phase) => {
      if (loadPhaseRef.current !== phase) return;
      const cur = currentTrackRef.current;
      traceEvent('watchdog', `${phase} watchdog fired`, { phase, audio: describeAudioElement(audio) }, cur);
      if (phase === 'resolving') {
        log.error('[Track Playback] Resolve watchdog fired — no outcome in time, showing an error', {
          title: cur?.t ?? null,
        });
        reportPlaybackFailure('resolve-timeout', { watchdog: 'resolving' }, cur);
        // A late result for this load must not start playing over the error.
        playbackSeqRef.current += 1;
        setLoadPhase('idle');
        setIsPlaying(false);
        if (cur) setPlaybackError({ kind: 'no-source', trackTitle: cur.t, reason: 'timeout' });
        return;
      }
      // Buffering: paused, or audio is ready and only the `playing` event
      // was missed. Neither is a failure.
      const HAVE_FUTURE_DATA = 3;
      if (audio.paused || audio.readyState >= HAVE_FUTURE_DATA) {
        setLoadPhase('idle');
        return;
      }
      log.warn('[Track Playback] Buffering watchdog fired — treating as a stalled stream', {
        title: cur?.t ?? null,
        networkState: audio.networkState,
        readyState: audio.readyState,
        src: redactUrl(audio.src),
      });
      recoverFromPlaybackFailure({ stalled: true });
    };

    const handleTimeUpdate = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      // While resolving, the element still holds the previous (paused,
      // rewound) source; its ticks must not move the new track's clock.
      if (loadPhaseRef.current === 'resolving') return;
      const elapsed = Math.floor(audio.currentTime);
      setElapsedTimeTick(elapsed);
      // Silent drift correction: notifies subscribers only on a real jump.
      anchorFromMedia(audio);
      try {
        const ms = navigator.mediaSession;
        if (ms?.setPositionState && isFinite(audio.duration) && audio.duration > 0) {
          ms.setPositionState({
            duration: audio.duration,
            playbackRate: audio.playbackRate || 1,
            position: Math.min(Math.max(audio.currentTime || 0, 0), audio.duration),
          });
        }
      } catch { /* widgets without position support */ }

      const cur = currentTrackRef.current;
      if (cur && !hasScrobbledRef.current) {
        const dur = audio.duration || cur.durationSec || 180;
        if (isPlayEarned(elapsed, dur)) {
          recordTrackPlayAndScrobble(cur, elapsed, dur);
        }
      }
      maybeBeginFade(audio);
    };

    const handleLoadedMetadata = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      if (!isNaN(audio.duration)) {
        const dur = Math.floor(audio.duration);
        setDurationTime(dur);

        const pending = pendingSeekRef.current;
        if (pending) {
          pendingSeekRef.current = null;
          const cur = currentTrackRef.current;
          const curKey = cur ? trackNameKey(cur) : '';
          if (cur && curKey === pending.trackKey && pending.position > 1 && dur > 1) {
            const target = Math.min(pending.position, dur - 1);
            audio.currentTime = target;
            setElapsedTime(Math.floor(target));
            log.info('[Track Playback] Restored playback position', {
              seconds: Math.floor(target),
              title: cur.t,
            });
          }
        }

        if (currentTrackRef.current) {
          syncDiscordPresence(currentTrackRef.current, isPlayingRef.current, Math.floor(audio.currentTime), dur);
        }
      }
    };

    const handleEnded = (event: Event) => {
      if (activeStreamRef.current?.source === 'spotify' && event.isTrusted) return;
      // Crossfade seam: a fade already moved playback to the next track.
      if (xfRef.current) {
        const entrySeq0 = playbackSeqRef.current;
        lastAdvanceSeqRef.current = entrySeq0;
        finishFade();
        return;
      }
      const entrySeq = playbackSeqRef.current;
      if (lastAdvanceSeqRef.current === entrySeq) return;
      lastAdvanceSeqRef.current = entrySeq;
      const hideExplicit = localStorage.getItem('sadda_hide_explicit') === 'true';
      const isBlocked = (t?: Track | null) => hideExplicit && !!t?.explicit;
      const skipBlocked = (from: number, dir: 1 | -1, qq: Track[]): number => {
        if (!hideExplicit || qq.length === 0) return from;
        let i = from;
        for (let n = 0; n < qq.length; n++) {
          if (!isBlocked(qq[i])) return i;
          i = (i + dir + qq.length) % qq.length;
        }
        return from;
      };
      // 0. Sleep Timer Check
      if (uiBridge.current && uiBridge.current.sleepTimerRef.current === 'end_of_track') {
        uiBridge.current.setSleepTimerState(null);
        setIsPlaying(false);
        if (activeStreamRef.current?.source === 'spotify') void spotifyNativeControl('stop');
        if (audioRef.current) audioRef.current.pause();
        return;
      }

      const curTrack = currentTrackRef.current;
      if (curTrack && !hasScrobbledRef.current) {
        const elapsed = Math.floor(audio.currentTime);
        const dur = audio.duration || curTrack.durationSec || 180;
        if (isPlayEarned(elapsed, dur)) {
          recordTrackPlayAndScrobble(curTrack, elapsed, dur);
        }
      }

      const mode = repeatModeRef.current;
      const q = queueBridge.current?.queueRef.current ?? [];
      const idx = queueBridge.current?.queueIndexRef.current ?? 0;

      // 1. Repeat Single Track Mode
      if (mode === 'one' && curTrack) {
        if (isBlocked(curTrack)) {
          setIsPlaying(false);
          setElapsedTime(0);
          return;
        }
        if (activeStreamRef.current?.source === 'spotify') {
          void spotifyNativeControl('seek', 0).then(() => spotifyNativeControl('resume'));
        } else {
          replayTrack(curTrack);
        }
        return;
      }

      // 2. User queue (Add to queue / Play next) plays before the context
      // resumes, shuffle or not (Spotify user-queue semantics).
      const queuedIdx = idx + 1;
      if (q[queuedIdx]?.queuedByUser && !isBlocked(q[queuedIdx])) {
        queueBridge.current?.setQueueIndex(queuedIdx);
        playTrack(q[queuedIdx], q, queuedIdx);
        return;
      }

      // 3. Shuffle Mode
      if (isShuffledRef.current && q.length > 1) {
        const randIdx = pickShuffledTrackIndex(
          q,
          idx,
          recentShuffleHistoryRef.current,
          uiBridge.current?.shuffleStyleRef.current ?? 'fewer-repeats'
        );
        const playIdx = skipBlocked(randIdx, 1, q);
        if (isBlocked(q[playIdx])) {
          setIsPlaying(false);
          setElapsedTime(0);
          return;
        }
        queueBridge.current?.setQueueIndex(playIdx);
        playTrack(q[playIdx], q, playIdx);
        return;
      }

      // 4. Repeat Off at end of Queue
      if (mode === 'off' && idx === q.length - 1) {
        setIsPlaying(false);
        setElapsedTime(0);
        if (activeStreamRef.current?.source === 'spotify') void spotifyNativeControl('stop');
        if (audioRef.current) {
          audioRef.current.currentTime = 0;
        }
        return;
      }

      // 5. Repeat All or next track in Queue
      if (q.length > 0) {
        const nextIdx = skipBlocked((idx + 1) % q.length, 1, q);
        if (isBlocked(q[nextIdx])) {
          setIsPlaying(false);
          setElapsedTime(0);
          return;
        }
        if (nextIdx === idx && curTrack) {
          if (isBlocked(curTrack)) {
            setIsPlaying(false);
            setElapsedTime(0);
            return;
          }
          if (activeStreamRef.current?.source === 'spotify') {
            void spotifyNativeControl('seek', 0).then(() => spotifyNativeControl('resume'));
          } else {
            replayTrack(curTrack);
          }
        } else {
          queueBridge.current?.setQueueIndex(nextIdx);
          playTrack(q[nextIdx], q, nextIdx);
        }
      }
    };

    // Safety net for the spinner: once audio is actually playing, nothing is
    // loading any more — whichever code path started it (initial load,
    // replay, error recovery, crossfade seam). Without this, a path that
    // forgot to clear the flag also froze the progress bar, because
    // handleTimeUpdate ignores ticks while resolving.
    const handlePlaying = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      markPlaybackTraceOk(currentTrackRef.current, { currentTime: +audio.currentTime.toFixed(2), readyState: audio.readyState });
      if (loadPhaseRef.current !== 'idle') setLoadPhase('idle');
      // Audio is coming out, so any earlier failure no longer applies.
      setPlaybackError((prev) => (prev === null ? prev : null));
    };

    // Mid-play stall (network ran dry): show the buffering ring until the
    // element reports `playing` again. Only while actually playing — a
    // `waiting` during resolving belongs to the old source.
    const handleWaiting = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      traceEvent('media', 'waiting (buffer underrun)', { currentTime: +audio.currentTime.toFixed(2), readyState: audio.readyState }, currentTrackRef.current);
      if (loadPhaseRef.current === 'idle' && !audio.paused) setLoadPhase('buffering');
    };

    // Paused before the first audio arrived (pause key, media key, MPRIS):
    // nothing is loading any more. `audio.paused` is re-checked because the
    // event is queued: if play() was called again since, it is stale.
    const handlePause = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      if (audio.paused && loadPhaseRef.current === 'buffering') setLoadPhase('idle');
    };

    // Diagnostics only: a stream that stalls mid-load or mid-play used to
    // leave no trace in the log at all.
    const handleStalled = () => {
      if (activeStreamRef.current?.source === 'spotify') return;
      traceEvent('media', 'stalled (no data arriving)', describeAudioElement(audio), currentTrackRef.current);
      log.warn('[Track Playback] Network stalled', {
        title: currentTrackRef.current?.t ?? null,
        networkState: audio.networkState,
        readyState: audio.readyState,
        src: redactUrl(audio.src),
      });
    };

    // Data still arriving while buffering means slow, not stuck: restart
    // the buffering watchdog instead of failing a slow connection.
    const handleProgress = () => {
      if (loadPhaseRef.current === 'buffering') loadWatchdogRef.current?.arm('buffering');
    };

    // Trace-only lifecycle events: where in the load a failing stream got to.
    const traceMedia = (e: Event) => {
      const data: Record<string, unknown> = { readyState: audio.readyState, networkState: audio.networkState };
      if (e.type === 'loadedmetadata' || e.type === 'durationchange') data.duration = Number.isFinite(audio.duration) ? +audio.duration.toFixed(2) : String(audio.duration);
      if (e.type === 'emptied' || e.type === 'abort') data.src = redactUrl(audio.src);
      traceEvent('media', e.type, data, currentTrackRef.current);
    };
    const TRACED_MEDIA_EVENTS = ['loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'abort', 'emptied', 'suspend'] as const;
    TRACED_MEDIA_EVENTS.forEach((type) => audio.addEventListener(type, traceMedia));

    // Position clock transitions (positionClock.ts): re-anchor whenever the
    // element starts, stops, stalls, seeks or changes rate. While resolving,
    // the element still holds the previous source, so its events are ignored
    // (the track-change reset already froze the clock at 0).
    const anchorTransition = () => {
      if (loadPhaseRef.current === 'resolving') return;
      anchorFromMedia(audio);
    };
    const CLOCK_EVENTS = ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange', 'ended'] as const;

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('playing', handlePlaying);
    audio.addEventListener('waiting', handleWaiting);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('stalled', handleStalled);
    audio.addEventListener('progress', handleProgress);
    // After handlePlaying, so a `playing` that ends the resolve phase anchors.
    CLOCK_EVENTS.forEach((type) => audio.addEventListener(type, anchorTransition));

    return () => {
      TRACED_MEDIA_EVENTS.forEach((type) => audio.removeEventListener(type, traceMedia));
      CLOCK_EVENTS.forEach((type) => audio.removeEventListener(type, anchorTransition));
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('waiting', handleWaiting);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('stalled', handleStalled);
      audio.removeEventListener('progress', handleProgress);
      loadWatchdogRef.current?.disarm();
      unregisterOutput();
      audio.pause();
    };
     
  }, []);

  // Discord Rich Presence synchronization effect (transport-driven half).
  useEffect(() => {
    if (uiBridge.current?.discordRpcEnabledRef.current && isPlaying && currentTrack) {
      syncDiscordPresence(currentTrack, isPlaying);
    } else if (!uiBridge.current?.discordRpcEnabledRef.current) {
      TauriBackendService.clearDiscordPresence();
    } else if (!currentTrack) {
      TauriBackendService.clearDiscordPresence();
    }
  }, [isPlaying, currentTrack, syncDiscordPresence]);

  // Clean up Discord activity when app closes
  useEffect(() => {
    const handleBeforeUnload = () => {
      TauriBackendService.clearDiscordPresence();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      TauriBackendService.clearDiscordPresence();
    };
  }, []);

  // Sync Volume — apply perceptual (cubic) curve so the slider feels linear.
  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      rampAudioVolume(el, sliderToGain(volume));
    }
  }, [volume]);
}
