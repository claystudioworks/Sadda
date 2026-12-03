// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import type { LyricsStore } from '../../services/lyrics/index';
import React, { useEffect, useRef } from 'react';
import { Track } from '../../types';
import { TauriBackendService, isTauriEnvironment, localFileToPlayableUrl } from '../../utils/tauriBackend';
import { spotifyNativeControl, spotifyNativePlay } from '../../utils/backend/spotify';
import { sliderToGain } from '../../lib/volumeUtils';
import { type LyricsResult } from '../../services/metadata/lyrics';
import { type LyricsHit, type LyricsState } from '../../services/lyrics/index';
import { playbackTrackKey, trackNameKey } from '../../utils/identity';
import { isAudioPreviewUrl } from '../../utils/trackSource';
import { redactUrl } from '../../utils/logger';
import { type StreamTier } from '../../utils/backend/audio';
import { type ActiveStream } from '../../services/audio/playbackFailure';
import { beginPlaybackTrace, traceEvent, reportPlaybackFailure, describeAudioElement, describeError } from '../../services/audio/playbackTrace';
import { uiBridge, queueBridge } from '../bridges';
import { log, AudioLoadPhase, PlaybackError } from './shared';

export interface PlaybackStreamLoaderDeps {
  currentTrack: Track | null;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  activePlayingTrackKeyRef: React.RefObject<string | null>;
  setLoadPhase: (phase: AudioLoadPhase) => void;
  setPlaybackError: (value: React.SetStateAction<PlaybackError | null>) => void;
  isLoadingAudio: boolean;
  suppressResolveRef: React.RefObject<boolean>;
  prevTrackRef: React.RefObject<Track | null>;
  setCurrentLyrics: (value: React.SetStateAction<LyricsResult | null>) => void;
  trackStartTimeRef: React.RefObject<number>;
  hasScrobbledRef: React.RefObject<boolean>;
  audioErrorRetryRef: React.RefObject<number>;
  fireLastfmNowPlaying: (track: Track | null) => void;
  setLyricsState: (value: React.SetStateAction<LyricsState>) => void;
  setLyricHits: (value: React.SetStateAction<LyricsHit[]>) => void;
  setCurrentLyricHit: (value: React.SetStateAction<LyricsHit | undefined>) => void;
  lyricsStoreRef: React.RefObject<LyricsStore>;
  setCurrentTrackState: (value: React.SetStateAction<Track | null>) => void;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  setDurationTime: (value: React.SetStateAction<number>) => void;
  excludedTiersRef: React.RefObject<StreamTier[]>;
  activeStreamRef: React.RefObject<ActiveStream | null>;
  playbackSeqRef: React.RefObject<number>;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  initWebAudioDSP: () => void;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  setStreamBadge: (value: React.SetStateAction<{ source: string; quality: string; } | null>) => void;
  applyLoudnessDb: (lufs?: number | null, peak?: number | null) => void;
  volume: number;
}

export function usePlaybackStreamLoader(deps: PlaybackStreamLoaderDeps): void {
  const { currentTrack, audioRef, activePlayingTrackKeyRef, setLoadPhase, setPlaybackError, isLoadingAudio, suppressResolveRef, prevTrackRef, setCurrentLyrics, trackStartTimeRef, hasScrobbledRef, audioErrorRetryRef, fireLastfmNowPlaying, setLyricsState, setLyricHits, setCurrentLyricHit, lyricsStoreRef, setCurrentTrackState, setElapsedTime, setDurationTime, excludedTiersRef, activeStreamRef, playbackSeqRef, setIsPlaying, initWebAudioDSP, syncDiscordPresence, setStreamBadge, applyLoudnessDb, volume } = deps;

  // The in-flight load (stream resolve + lyrics + cover) for the active track.
  // It lives outside the effect on purpose: the effect below also re-runs for
  // metadata-only updates of the SAME track (cover art resolved, metadata
  // edited, crossfade seam). Those re-runs must not cancel the load — when an
  // effect cleanup cancelled it, the resolve result was discarded, no src was
  // ever set, and the player spun forever (issue #1). Only a real track
  // change, a cleared track or unmount cancels it.
  const activeTrackLoadRef = useRef<{ cancelled: boolean } | null>(null);
  useEffect(() => () => {
    if (activeTrackLoadRef.current) activeTrackLoadRef.current.cancelled = true;
  }, []);

  // Fetch Live Lyrics, Resolve Audio Stream & Scrobble to Catalog when currentTrack changes
  useEffect(() => {
    if (!currentTrack) {
      if (activeStreamRef.current?.source === 'spotify') {
        void spotifyNativeControl('stop');
        activeStreamRef.current = null;
      }
      // Track cleared (account switch / sign-out): abandon any in-flight load.
      if (activeTrackLoadRef.current) {
        activeTrackLoadRef.current.cancelled = true;
        activeTrackLoadRef.current = null;
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.currentTime = 0;
        }
      }
      activePlayingTrackKeyRef.current = null;
      setLoadPhase('idle');
      setPlaybackError(null);
      return;
    }

    const targetTitle = currentTrack.t;
    const targetArtist = currentTrack.a;
    const trackIdentityKey = trackNameKey(currentTrack);

    // If only non-audio metadata (e.g. coverUrl) updated on the already active track, do not interrupt audio playback!
    const isMetadataUpdateOnly = activePlayingTrackKeyRef.current === trackIdentityKey && audioRef.current && (audioRef.current.src || isLoadingAudio);

    if (isMetadataUpdateOnly) {
      if (suppressResolveRef.current) {
        suppressResolveRef.current = false;
        setLoadPhase('idle');
      }
      if ('mediaSession' in navigator && currentTrack.coverUrl) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentTrack.t,
          artist: currentTrack.a,
          album: currentTrack.album || 'sadda',
          artwork: [{ src: currentTrack.coverUrl, sizes: '512x512', type: 'image/png' }]
        });
      }
      return;
    }

    // Real track change: cancel the previous track's load, start a new one.
    if (activeTrackLoadRef.current) activeTrackLoadRef.current.cancelled = true;
    const load = { cancelled: false };
    activeTrackLoadRef.current = load;

    activePlayingTrackKeyRef.current = trackIdentityKey;
    prevTrackRef.current = currentTrack;

    // Instantly reset lyrics on track change so stale previous lyrics never linger
    setCurrentLyrics(
      currentTrack.syncedLyrics || currentTrack.lyrics
        ? { plainLyrics: currentTrack.lyrics, syncedLyrics: currentTrack.syncedLyrics }
        : null
    );

    // Track metadata reset
    trackStartTimeRef.current = Math.floor(Date.now() / 1000);
    hasScrobbledRef.current = false;
    audioErrorRetryRef.current = 0;
    setPlaybackError(null);
    log.info('Track selected', { title: targetTitle, artist: targetArtist });
    beginPlaybackTrace(currentTrack);

    // MediaSession metadata update (sync, lightweight)
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.t,
        artist: currentTrack.a,
        album: currentTrack.album || 'sadda',
        artwork: currentTrack.coverUrl ? [{ src: currentTrack.coverUrl, sizes: '512x512', type: 'image/png' }] : []
      });
    }
    // MPRIS widget sync (Linux; no-op elsewhere).
    import('@tauri-apps/api/core').then(({ invoke }) => {
      // Tauri v2 args are camelCase on the wire (was snake_case: silently dropped).
      invoke('mpris_update', {
        title: currentTrack.t,
        artist: currentTrack.a,
        album: currentTrack.album || null,
        coverUrl: currentTrack.coverUrl || null,
        durationSecs: Number(currentTrack.durationSec) || 0,
        playing: true,
        trackKey: playbackTrackKey(currentTrack),
      }).catch(() => {});
    }).catch((err) => log.debug('Loading Tauri core for MPRIS failed', err));

    // Defer non-audio side effects so they don't compete with
    // audio stream resolution for network bandwidth and CPU
    setTimeout(() => {
      if (load.cancelled) return;

      fireLastfmNowPlaying(currentTrack);

      if (isTauriEnvironment()) {
        // Tauri: the Rust chain answers (lrclib/word-timed/youtube/genius
        // with Sonora-style ranking server-side).
        TauriBackendService.fetchLyrics(currentTrack)
          .then((lyrics) => {
            if (!load.cancelled) {
              setCurrentLyrics(lyrics || {});
              const hasText = !!(lyrics?.plainLyrics || lyrics?.syncedLyrics?.length);
              setLyricsState(
                hasText ? { kind: 'ready' }
                  : lyrics?.instrumental ? { kind: 'instrumental' } : { kind: 'missing' }
              );
              setLyricHits([]);
              setCurrentLyricHit(undefined);
            }
          })
          .catch(() => {
            if (!load.cancelled) {
              setCurrentLyrics({});
              setLyricsState({ kind: 'failed', reason: 'network' });
            }
          });
      } else {
        // Web: Sonora `state::Lyrics::follow` — embedded instant, stored
        // cache, then parallel providers with progressive paint + ranking.
        lyricsStoreRef.current.follow(currentTrack);
      }

      if (!currentTrack.coverUrl) {
        import('../../services/catalogService').then(({ resolveHighResAlbumImage }) => {
          resolveHighResAlbumImage(targetArtist, currentTrack.album || targetTitle).then((img) => {
            if (img && !load.cancelled) {
              setCurrentTrackState((prev) => (
                prev && trackNameKey(prev) === trackIdentityKey
                  ? { ...prev, coverUrl: img }
                  : prev
              ));
            }
          }).catch((err) => log.debug('Album art lookup failed', err));
        }).catch((err) => log.debug('Loading album art service failed', err));
      }
    }, 0);

    // Audio stream resolution runs at highest priority
    const loadAudioStream = async () => {
      log.time('loadAudioStream');
      // Crossfade seam: state was already switched by finishFade and the
      // element is playing — skip re-resolution entirely.
      if (suppressResolveRef.current) {
        suppressResolveRef.current = false;
        setLoadPhase('idle');
        log.timeEnd('loadAudioStream');
        return;
      }
      if (!audioRef.current) { log.timeEnd('loadAudioStream'); return; }

      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      setElapsedTime(0);
      setDurationTime(currentTrack.durationSec ? Number(currentTrack.durationSec) : 0);
      // A new track starts with a clean recovery slate.
      audioErrorRetryRef.current = 0;
      excludedTiersRef.current = [];
      activeStreamRef.current = null;
      setLoadPhase('resolving');

      log.info('Resolving audio stream', { title: targetTitle, artist: targetArtist });
      traceEvent('resolve:start', 'Resolving audio stream', {
        hasAudioUrl: !!currentTrack.audioUrl,
        audioUrlIsPreview: currentTrack.audioUrl ? isAudioPreviewUrl(currentTrack.audioUrl) : null,
        tauri: isTauriEnvironment(),
      }, currentTrack);

      const streamSeq = playbackSeqRef.current;
      // A stale play() outcome (the user already moved on) must not touch the
      // phase or the error: the newer load owns them now.
      const isStale = () => load.cancelled || playbackSeqRef.current !== streamSeq;
      // Settle a play() rejection. AbortError means the source changed or the
      // user paused before audio started, which is not a failure.
      // NotAllowedError is the autoplay policy (e.g. restoring the last track
      // at startup without a click): nothing plays, but it is not an error
      // worth a banner either.
      const onPlayRejected = (err: unknown, source: string, url: string) => {
        if (isStale()) return;
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
        // NotSupportedError: the source failed. The element fired `error`
        // first, and play-time recovery owns the phase and the error row
        // now (it falls back to the next source). Settling here used to
        // show "playback failed" while recovery was still running.
        if (name === 'NotSupportedError') {
          log.debug('[Track Playback] play() rejected by a source failure; recovery handles it', { title: targetTitle, source });
          return;
        }
        setLoadPhase('idle');
        if (name === 'AbortError') {
          traceEvent('play:rejected', 'play() aborted (source changed or paused) — not a failure', { source }, currentTrack);
          return;
        }
        traceEvent('play:rejected', `play() rejected: ${name || 'unknown'}`, {
          source,
          url: redactUrl(url),
          error: describeError(err),
          audio: describeAudioElement(audioRef.current),
        }, currentTrack);
        if (name === 'NotAllowedError') {
          traceEvent('note', 'Autoplay policy blocked playback (needs a user gesture); not reported as a failure', undefined, currentTrack);
        }
        log.warn('[Track Playback] play() rejected', {
          title: targetTitle,
          source,
          url: redactUrl(url),
          error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        });
        setIsPlaying(false);
        if (name !== 'NotAllowedError') {
          reportPlaybackFailure('play-rejected', { source, error: describeError(err) }, currentTrack);
          setPlaybackError({ kind: 'playback-failed', trackTitle: targetTitle });
        }
      };

      // Premium Spotify tracks decode through the native librespot sink.
      // Free accounts and a failed native start use the ordinary source ladder.
      if (isTauriEnvironment() && currentTrack.id?.startsWith('sp_')) {
        try {
          audioRef.current.removeAttribute('src');
          audioRef.current.load();
          activeStreamRef.current = { source: 'spotify', tier: 'local' };
          await spotifyNativePlay(currentTrack.id, sliderToGain(volume));
          if (isStale()) {
            await spotifyNativeControl('stop');
            log.timeEnd('loadAudioStream');
            return;
          }
          setStreamBadge({ source: 'Spotify', quality: '320 kbps' });
          setLoadPhase('idle');
          log.timeEnd('loadAudioStream');
          return;
        } catch (error) {
          activeStreamRef.current = null;
          log.debug('Spotify native playback unavailable; trying other sources', error);
        }
      }

      // Single-resolution invariant: direct audioUrl (local/preview) is handled HERE.
      if (currentTrack.audioUrl && !isAudioPreviewUrl(currentTrack.audioUrl)) {
        try {
          const playableUrl = await localFileToPlayableUrl(currentTrack.audioUrl);
          if (isStale()) {
            log.warn('Discarded direct stream response, player track changed', { title: targetTitle });
            log.timeEnd('loadAudioStream');
            return;
          }
          if (playableUrl && audioRef.current) {
            log.info(`[Track Playback] Direct stream ready: "${targetTitle}" by "${targetArtist}" | Source Link: ${redactUrl(playableUrl)}`);
            activeStreamRef.current = { source: 'local', tier: 'local' };
            traceEvent('src:set', 'Direct/local URL set on audio element', { url: redactUrl(playableUrl), tier: 'local' }, currentTrack);
            audioRef.current.src = playableUrl;
            setLoadPhase('buffering');
            setIsPlaying(true);
            initWebAudioDSP();
            await audioRef.current.play().then(() => {
              if (!isStale()) setLoadPhase('idle');
              audioErrorRetryRef.current = 0;
              syncDiscordPresence(currentTrack, true, Math.floor(audioRef.current?.currentTime || 0));
            }).catch((err) => onPlayRejected(err, 'local', playableUrl));
            log.timeEnd('loadAudioStream');
            return;
          }
        } catch (err) {
          traceEvent('note', 'Direct playable URL failed, falling back to resolver', { error: describeError(err) }, currentTrack);
          log.warn('Direct playable URL failed, falling back to resolver', err);
        }
      }
      const resolveStartedAt = Date.now();
      const outcome = await TauriBackendService.resolveAudioStreamOutcome(currentTrack);
      if (outcome.ok) {
        traceEvent('resolve:ok', `Stream resolved via ${outcome.stream.tier ?? 'unknown'} (${outcome.stream.source})`, {
          tier: outcome.stream.tier ?? null,
          source: outcome.stream.source,
          quality: outcome.stream.quality || null,
          url: redactUrl(outcome.stream.url),
          ms: Date.now() - resolveStartedAt,
          failedTiersBefore: outcome.attempts.length,
        }, currentTrack);
      } else {
        traceEvent('resolve:fail', `No playable source (${outcome.reason})`, {
          reason: outcome.reason,
          elapsedMs: outcome.elapsedMs,
          attempts: outcome.attempts,
        }, currentTrack);
      }

      if (isStale()) {
        // Normal skip path (user moved on mid-resolve) — debug, not warn.
        log.debug('Discarded stream response, player track changed', { title: targetTitle });
        log.timeEnd('loadAudioStream');
        return;
      }

      if (outcome.ok && audioRef.current) {
        const detailed = outcome.stream;
        const resolvedUrl = detailed.url;
        setStreamBadge(detailed.quality ? { source: detailed.source, quality: detailed.quality } : null);
        applyLoudnessDb(detailed.loudness_db ?? null, detailed.loudness_peak ?? null);
        log.info(`[Track Playback] Stream ready: "${targetTitle}" by "${targetArtist}" | Source: ${detailed.source || 'unknown'}`);
        log.debug('[Track Playback] Stream URL', { url: redactUrl(resolvedUrl), tier: detailed.tier ?? null });
        activeStreamRef.current = { source: detailed.source, tier: detailed.tier };
        traceEvent('src:set', 'Resolved URL set on audio element', { url: redactUrl(resolvedUrl), tier: detailed.tier ?? null }, currentTrack);
        audioRef.current.src = resolvedUrl;
        // The URL is known; the spinner gives way to the buffering ring
        // until the element reports `playing` (or play() settles).
        setLoadPhase('buffering');
        setIsPlaying(true);
        initWebAudioDSP();
        audioRef.current.play().then(() => {
          if (!isStale()) setLoadPhase('idle');
          audioErrorRetryRef.current = 0;
          syncDiscordPresence(currentTrack, true, Math.floor(audioRef.current?.currentTime || 0));
        }).catch((err) => onPlayRejected(err, detailed.source || 'unknown', resolvedUrl));
      } else {
        setStreamBadge(null);
        const reason = outcome.ok ? undefined : outcome.reason;
        log.warn('[Track Playback] Stream resolution failed — no playable source', {
          title: targetTitle,
          artist: targetArtist,
          id: currentTrack.id ?? null,
          hadAudioUrl: !!currentTrack.audioUrl,
          tauri: isTauriEnvironment(),
          reason: reason ?? 'no audio element',
          attempts: outcome.attempts,
          elapsedMs: outcome.ok ? null : outcome.elapsedMs,
        });
        setLoadPhase('idle');
        setIsPlaying(false);
        reportPlaybackFailure(reason === 'timeout' ? 'resolve-timeout' : 'no-source', {
          reason: reason ?? 'no audio element',
          attempts: outcome.attempts,
          elapsedMs: outcome.ok ? null : outcome.elapsedMs,
        }, currentTrack);
        setPlaybackError({ kind: 'no-source', trackTitle: targetTitle, reason });
        uiBridge.current?.showToast(
          uiBridge.current.languageRef.current === 'ar'
            ? `تعذر العثور على مصدر لتشغيل "${targetTitle}"`
            : `Couldn't find a playable source for "${targetTitle}"`,
          'error'
        );
      }

      log.timeEnd('loadAudioStream');

      // Prefetch upcoming tracks (next 4 items in queue) in background
      const q = queueBridge.current?.queueRef.current;
      const idx = queueBridge.current?.queueIndexRef.current ?? 0;
      if (q && q.length > 1) {
        const prefetchCount = Math.min(4, q.length - 1);
        for (let i = 1; i <= prefetchCount; i++) {
          const nextTrack = q[(idx + i) % q.length];
          if (nextTrack && nextTrack !== currentTrack) {
            setTimeout(() => {
              log.debug(`Prefetching upcoming queue track #${i}`, { title: nextTrack.t, artist: nextTrack.a });
              TauriBackendService.prefetchAudioStream(nextTrack);
              // Sonora `state::Lyrics::prefetch`: warm the next sheet while idle.
              if (!isTauriEnvironment() && i === 1) lyricsStoreRef.current.prefetch(nextTrack);
            }, (i - 1) * 300);
          }
        }
      }
    };

    loadAudioStream().catch((err) => {
      // An unexpected throw used to become an unhandled rejection and leave
      // the spinner up forever. Settle the UI and say why in the log.
      if (load.cancelled) return;
      log.error('[Track Playback] Stream load failed unexpectedly', {
        title: targetTitle,
        artist: targetArtist,
        id: currentTrack.id ?? null,
        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      });
      log.timeEnd('loadAudioStream');
      traceEvent('note', 'Stream load threw', { error: describeError(err), stack: err instanceof Error ? err.stack?.split(/\r?\n/).slice(0, 6).join(' | ') : null }, currentTrack);
      reportPlaybackFailure('unexpected-throw', { error: describeError(err) }, currentTrack);
      setStreamBadge(null);
      setLoadPhase('idle');
      setIsPlaying(false);
      setPlaybackError({ kind: 'playback-failed', trackTitle: targetTitle });
    });

    // No cleanup on purpose: a re-run for the same track must not cancel or
    // pause the load (see activeTrackLoadRef). A real track change cancels
    // the previous load above, and loadAudioStream pauses/rewinds itself.
  }, [currentTrack]);
}
