// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* eslint-disable react-hooks/exhaustive-deps */
import React, { useRef, useCallback, useEffect } from 'react';
import { Track } from '../../types';
import { TauriBackendService } from '../../utils/tauriBackend';
import { getStoredLfmSession, updateLastfmNowPlaying, scrobbleLastfmTrackOutcome } from '../../services/lastfmService';
import { enqueuePendingScrobble, flushPendingScrobbles } from '../../services/pendingScrobbles';
import { sendPendingScrobble } from '../../services/scrobbleService';
import { isSoundCloudTrack } from '../../utils/trackSource';
import { uiBridge } from '../bridges';
import { log } from './shared';

export interface PlaybackReportingDeps {
  currentTrackRef: React.RefObject<Track | null>;
  isPlayingRef: React.RefObject<boolean>;
  audioRef: React.RefObject<HTMLAudioElement | null>;
}

export function usePlaybackReporting(deps: PlaybackReportingDeps): { trackStartTimeRef: React.RefObject<number>; hasScrobbledRef: React.RefObject<boolean>; fireLastfmNowPlaying: (track: Track | null) => void; fireLastfmScrobble: (track: Track | null, startTimestampSec?: number) => void; audioErrorRetryRef: React.RefObject<number>; consecutiveFailuresRef: React.RefObject<number>; syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void } {
  const { currentTrackRef, isPlayingRef, audioRef } = deps;

  // ── Scrobbling helpers ─────────────────────────────────────────────────
  const lastScrobbleRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const trackStartTimeRef = useRef<number>(Math.floor(Date.now() / 1000));
  const hasScrobbledRef = useRef<boolean>(false);

  const fireLastfmNowPlaying = useCallback((track: Track | null) => {
    if (!track) return;
    if (!uiBridge.current) return;
    const ui = uiBridge.current;
    if (!ui.privateSessionRef.current) {
      import('../../services/scrobbleService').then(({ updateExtraNowPlaying }) => {
        updateExtraNowPlaying({
          title: track.t,
          artist: track.a,
          album: track.album,
          durationMs: (track.durationSec || 180) * 1000,
        });
      }).catch((err) => log.debug('Extra now-playing services failed', err));
    }
    if (ui.privateSessionRef.current) {
      log.debug('Skipping Last.fm now playing: Private Session is active');
      return;
    }
    if (!ui.scrobbleSettingsRef.current.autoSyncLastfm) {
      log.debug('Skipping Last.fm now playing: autoSyncLastfm is disabled');
      return;
    }
    if (isSoundCloudTrack(track) && !ui.scrobbleSettingsRef.current.scrobbleSoundCloud) {
      log.debug('Skipping Last.fm now playing: scrobbleSoundCloud is disabled');
      return;
    }
    const session = getStoredLfmSession();
    if (!session) return;
    updateLastfmNowPlaying(session, {
      title: track.t,
      artist: track.a,
      album: track.album,
      durationMs: (track.durationSec || 180) * 1000,
    }).then(ok => { if (ok) log.info('Last.fm now playing updated', { title: track.t }); });
  }, []);

  const fireLastfmScrobble = useCallback((track: Track | null, startTimestampSec?: number) => {
    if (!track) return;
    if (!uiBridge.current) return;
    const ui = uiBridge.current;
    if (ui.privateSessionRef.current) {
      log.debug('Skipping Last.fm scrobble: Private Session is active');
      return;
    }
    if (!ui.scrobbleSettingsRef.current.autoSyncLastfm) {
      log.debug('Skipping Last.fm scrobble: autoSyncLastfm is disabled');
      return;
    }
    if (isSoundCloudTrack(track) && !ui.scrobbleSettingsRef.current.scrobbleSoundCloud) {
      log.debug('Skipping Last.fm scrobble: scrobbleSoundCloud is disabled');
      return;
    }
    const session = getStoredLfmSession();
    if (!session) {
      log.warn('Cannot scrobble to Last.fm: session key not found in storage');
      return;
    }
    const key = `${track.t}||${track.a}`;
    const now = Date.now();
    if (lastScrobbleRef.current.key === key && now - lastScrobbleRef.current.at < 60 * 1000) return;
    lastScrobbleRef.current = { key, at: now };
    const info = {
      title: track.t,
      artist: track.a,
      album: track.album,
      durationMs: (track.durationSec || 180) * 1000,
    };
    const ts = startTimestampSec || trackStartTimeRef.current;
    scrobbleLastfmTrackOutcome(session, info, ts).then((outcome) => {
      if (outcome === 'ok') {
        log.info('Scrobbled to Last.fm', { title: track.t, artist: track.a });
        // Delivery works right now: drain anything queued while offline.
        void flushPendingScrobbles(sendPendingScrobble, { force: true });
      } else if (outcome === 'retry') {
        enqueuePendingScrobble('lastfm', info, ts);
      }
    });
  }, []);

  // Offline-safe scrobbling (Spotify PendingEvents parity): retry queued
  // scrobbles shortly after start, whenever the network comes back, and on a
  // slow timer for anything still backing off.
  useEffect(() => {
    const flush = (force: boolean) => {
      void flushPendingScrobbles(sendPendingScrobble, { force }).catch((err) =>
        log.debug('Pending scrobble flush failed', err)
      );
    };
    const startup = window.setTimeout(() => flush(true), 15_000);
    const timer = window.setInterval(() => flush(false), 5 * 60_000);
    const onOnline = () => flush(true);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearTimeout(startup);
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // Guards against an infinite re-resolve loop when an expired/throttled
  // stream URL keeps erroring.
  const audioErrorRetryRef = useRef(0);
  const consecutiveFailuresRef = useRef(0);
  // Consecutive unrecoverable failures (Sonora policy: stop after 3 instead
  // of skipping the whole queue when the connection drops). Reset on play.

  const syncDiscordPresence = useCallback((
    track: Track | null = currentTrackRef.current,
    playing: boolean = isPlayingRef.current,
    positionSec?: number,
    durSec?: number
  ) => {
    if (!uiBridge.current) return;
    const discordEnabled = uiBridge.current.discordRpcEnabledRef.current;
    const privateSession = uiBridge.current.privateSessionRef.current;
    if (!discordEnabled || !track || privateSession) {
      TauriBackendService.clearDiscordPresence();
      return;
    }

    const pos = positionSec ?? (audioRef.current ? Math.floor(audioRef.current.currentTime) : 0);
    const dur = durSec ?? (audioRef.current && !isNaN(audioRef.current.duration) && audioRef.current.duration > 0
      ? Math.floor(audioRef.current.duration)
      : (track.durationSec ? Number(track.durationSec) : undefined));

    TauriBackendService.updateDiscordPresence(track, pos, dur, playing);
  }, []);

  return { trackStartTimeRef, hasScrobbledRef, fireLastfmNowPlaying, fireLastfmScrobble, audioErrorRetryRef, consecutiveFailuresRef, syncDiscordPresence };
}
