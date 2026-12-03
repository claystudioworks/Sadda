// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import type { AlbumTarget } from '../../types';
import React, { useCallback } from 'react';
import { Track } from '../../types';
import { TauriBackendService } from '../../utils/tauriBackend';
import { scrobbleToCatalog } from '../../services/catalogService';
import { recordPlayEvent } from '../../services/favoriteArtists';
import { logPlayEvent as logPlayEventGranular } from '../../services/recommendation/playEventsService';
import { cleanTrackMetadata } from '../../utils/artistFilter';
import { isSoundCloudTrack } from '../../utils/trackSource';
import { redactUrl } from '../../utils/logger';
import { type ActiveStream } from '../../services/audio/playbackFailure';
import { accountQueryKey, queryClient } from '../../services/queryClient';
import { uiBridge, libraryBridge } from '../bridges';
import { log, AudioLoadPhase, PlaybackError } from './shared';

export interface PlaybackReplayDeps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  playbackSeqRef: React.RefObject<number>;
  setLoadPhase: (phase: AudioLoadPhase) => void;
  setPlaybackError: (value: React.SetStateAction<PlaybackError | null>) => void;
  setStreamBadge: (value: React.SetStateAction<{ source: string; quality: string; } | null>) => void;
  activeStreamRef: React.RefObject<ActiveStream | null>;
  hasScrobbledRef: React.RefObject<boolean>;
  activePlaylistIdRef: { current: string | null; };
  activeAlbumDataRef: { current: AlbumTarget | null; };
  activeArtistNameRef: { current: string | null; };
  fireLastfmScrobble: (track: Track | null, startTimestampSec?: number) => void;
  trackStartTimeRef: React.RefObject<number>;
}

export function usePlaybackReplay(deps: PlaybackReplayDeps): { replayTrack: (track: Track) => void; recordTrackPlayAndScrobble: (track: Track, elapsedSec: number, durationSec: number) => void } {
  const { audioRef, setElapsedTime, setIsPlaying, syncDiscordPresence, playbackSeqRef, setLoadPhase, setPlaybackError, setStreamBadge, activeStreamRef, hasScrobbledRef, activePlaylistIdRef, activeAlbumDataRef, activeArtistNameRef, fireLastfmScrobble, trackStartTimeRef } = deps;

  const replayTrack = useCallback((track: Track) => {
    const replaySeq = playbackSeqRef.current;
    const isCurrent = () => playbackSeqRef.current === replaySeq;
    const currentSrc = audioRef.current?.src || track.audioUrl || 'resolving stream...';
    log.info(`[Track Playback] Replaying: "${track.t}" by "${track.a}" | Source Link: ${redactUrl(currentSrc)}`);
    setElapsedTime(0);
    setIsPlaying(true);
    syncDiscordPresence(track, true, 0);

    // Re-resolve and play. Every outcome settles the loading state: replay
    // bumps the playback seq, so the original load (if one was still
    // resolving) discards its result and will not clear the spinner itself.
    const resolveAndPlay = (reason: string) => {
      if (!isCurrent()) return;
      setLoadPhase('resolving');
      TauriBackendService.resolveAudioStreamOutcome(track, true).then((outcome) => {
        if (!isCurrent()) return;
        if (!outcome.ok || !audioRef.current) {
          log.warn(`[Track Playback] Replay (${reason}): no playable source`, {
            title: track.t,
            artist: track.a,
            id: track.id ?? null,
            reason: outcome.ok ? 'no audio element' : outcome.reason,
            attempts: outcome.attempts,
          });
          setLoadPhase('idle');
          setIsPlaying(false);
          setPlaybackError({ kind: 'no-source', trackTitle: track.t, reason: outcome.ok ? undefined : outcome.reason });
          return;
        }
        const resolvedUrl = outcome.stream.url;
        log.info(`[Track Playback] Replay (${reason}) resolved: "${track.t}" by "${track.a}" | Source: ${outcome.stream.source} | Link: ${redactUrl(resolvedUrl)}`);
        setStreamBadge(outcome.stream.quality ? { source: outcome.stream.source, quality: outcome.stream.quality } : null);
        activeStreamRef.current = { source: outcome.stream.source, tier: outcome.stream.tier };
        audioRef.current.src = resolvedUrl;
        setLoadPhase('buffering');
        audioRef.current.play().then(() => {
          if (!isCurrent()) return;
          setLoadPhase('idle');
          setIsPlaying(true);
          syncDiscordPresence(track, true, 0);
        }).catch((err) => {
          if (!isCurrent() || err?.name === 'AbortError') return;
          log.warn(`[Track Playback] Replay (${reason}) play() rejected`, {
            title: track.t,
            url: redactUrl(resolvedUrl),
            error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          });
          // A source failure also fired `error`; play-time recovery owns it.
          if (err?.name === 'NotSupportedError') return;
          setLoadPhase('idle');
          setIsPlaying(false);
          setPlaybackError({ kind: 'playback-failed', trackTitle: track.t });
        });
      }).catch((err) => {
        if (!isCurrent()) return;
        log.error(`[Track Playback] Replay (${reason}) resolve threw`, {
          title: track.t,
          error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        });
        setLoadPhase('idle');
        setIsPlaying(false);
        setPlaybackError({ kind: 'no-source', trackTitle: track.t, reason: 'error' });
      });
    };

    setTimeout(() => {
      if (!isCurrent() || !audioRef.current) return;
      if (audioRef.current.src) {
        audioRef.current.currentTime = 0;
        audioRef.current
          .play()
          .then(() => {
            if (!isCurrent()) return;
            setLoadPhase('idle');
            setIsPlaying(true);
            syncDiscordPresence(track, true, 0);
          })
          .catch((err) => {
            if (!isCurrent() || err?.name === 'AbortError' || err?.message?.includes('interrupted')) return;
            log.warn('Replay play failed, re-resolving stream', err);
            resolveAndPlay('stale src');
          });
      } else {
        log.info(`[Track Playback] Replaying with missing src, resolving stream: "${track.t}" by "${track.a}"`);
        resolveAndPlay('missing src');
      }
    }, 50);
  }, [setLoadPhase, syncDiscordPresence]);

  const recordTrackPlayAndScrobble = useCallback((track: Track, elapsedSec: number, durationSec: number) => {
    if (!track || hasScrobbledRef.current) return;
    hasScrobbledRef.current = true;
    const clean = cleanTrackMetadata(track);

    log.info(`[Track Play Qualified] "${clean.t}" by "${clean.a}" reached playback threshold (${elapsedSec}s / ${durationSec}s)`);

    // 1. Record authentic listening event for Artist Play Counts & Top Artists ranking
    recordPlayEvent(clean, elapsedSec * 1000, durationSec * 1000, libraryBridge.current?.activeRecentUserIdRef.current ?? null);
    // 1b. Granular event for recommendation engine (§2)
    try {
      let ctxType: string | undefined;
      let ctxId: string | undefined;
      const navPlaylistId = activePlaylistIdRef.current;
      if (navPlaylistId) { ctxType = 'playlist'; ctxId = navPlaylistId; }
      else if (activeAlbumDataRef.current) {
        const alb = activeAlbumDataRef.current;
        ctxType = 'album';
        ctxId = alb.id || `${alb.artist}:::${alb.album}`;
      }
      else if (activeArtistNameRef.current) {
        ctxType = 'artist';
        ctxId = activeArtistNameRef.current.toLowerCase();
      }
      else { ctxType = 'queue'; ctxId = 'queue'; }
      void logPlayEventGranular({
        userId: libraryBridge.current?.activeRecentUserIdRef.current ?? undefined,
        track: clean,
        msPlayed: elapsedSec * 1000,
        trackDurationMs: durationSec * 1000,
        source: clean.sourcePlatform || 'unknown',
        contextType: ctxType,
        contextId: ctxId,
      });
    } catch {}

    // 1c. Report the listen back to a Subsonic server when the track came from there.
    try {
      const sid = clean.id || '';
      if (sid.startsWith('sub_')) {
        import('../../services/scrobbleService').then(({ reportSubsonicScrobble }) => {
          reportSubsonicScrobble(sid);
        }).catch((err) => log.debug('Subsonic scrobble failed', err));
      }
    } catch {}

    // 2. Add to Recently Played UI list
    libraryBridge.current?.addToRecentlyPlayed(clean);
    const account = libraryBridge.current?.activeRecentUserIdRef.current;
    if (account) {
      for (const resource of ['stations', 'favorite-artists', 'lastfm']) {
        void queryClient.invalidateQueries({ queryKey: accountQueryKey(account, resource), refetchType: 'none' });
      }
    }

    // 3. Scrobble to Catalog
    scrobbleToCatalog({
      title: clean.t,
      artist: clean.a,
      album: clean.album,
      durationMs: durationSec * 1000
    });

    // 4. Scrobble to Last.fm if connected
    fireLastfmScrobble(clean, trackStartTimeRef.current);

    // 5. Fan-out to Libre.fm / ListenBrainz / Maloja (Sonora parity).
    if (uiBridge.current && !uiBridge.current.privateSessionRef.current) {
      const ui = uiBridge.current;
      const scAllowed = ui.scrobbleSettingsRef.current.autoSyncLastfm
        && !(isSoundCloudTrack(clean) && !ui.scrobbleSettingsRef.current.scrobbleSoundCloud);
      if (scAllowed) {
        import('../../services/scrobbleService').then(({ fireExtraScrobbles }) => {
          fireExtraScrobbles(
            {
              title: clean.t,
              artist: clean.a,
              album: clean.album,
              durationMs: durationSec * 1000,
            },
            trackStartTimeRef.current
          );
        }).catch((err) => log.debug('Extra scrobble services failed', err));
      }
    }
  }, [fireLastfmScrobble]);

  return { replayTrack, recordTrackPlayAndScrobble };
}
