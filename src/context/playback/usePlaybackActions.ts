// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import React, { useCallback } from 'react';
import { Track } from '../../types';
import { TauriBackendService } from '../../utils/tauriBackend';
import { spotifyNativeControl } from '../../utils/backend/spotify';
import { sliderToGain } from '../../lib/volumeUtils';
import { type ActiveStream } from '../../services/audio/playbackFailure';
import { type LyricsResult } from '../../services/metadata/lyrics';
import { playbackTrackKey, trackNameKey } from '../../utils/identity';
import { cleanTrackMetadata } from '../../utils/artistFilter';
import { uiBridge, queueBridge, libraryBridge } from '../bridges';
import { log, pickShuffledTrackIndex, AudioLoadPhase } from './shared';
import { getLivePosition } from './positionClock';
import { carryOverUserQueue, isSameQueue, nextQueueIndex, shouldRestartOnPrevious } from '../queue/queueModel';

export interface PlaybackActionsDeps {
  bumpPlaybackSeq: () => void;
  cancelFade: (restoreVolume: boolean) => void;
  currentTrack: Track | null;
  replayTrack: (track: Track) => void;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  activeStreamRef: React.RefObject<ActiveStream | null>;
  setCurrentTrackState: (value: React.SetStateAction<Track | null>) => void;
  setCurrentLyrics: (value: React.SetStateAction<LyricsResult | null>) => void;
  setElapsedTime: (value: React.SetStateAction<number>) => void;
  setDurationTime: (value: React.SetStateAction<number>) => void;
  setIsPlaying: (value: React.SetStateAction<boolean>) => void;
  setLoadPhase: (phase: AudioLoadPhase) => void;
  recentShuffleHistoryRef: React.RefObject<string[]>;
  syncDiscordPresence: (track?: Track | null, playing?: boolean, positionSec?: number, durSec?: number) => void;
  isPlaying: boolean;
  audioCtxRef: React.RefObject<AudioContext | null>;
  currentTrackRef: React.RefObject<Track | null>;
  repeatModeRef: React.RefObject<'off' | 'all' | 'one'>;
  setRepeatMode: (value: React.SetStateAction<'off' | 'all' | 'one'>) => void;
  isShuffledRef: React.RefObject<boolean>;
  setIsShuffled: (value: React.SetStateAction<boolean>) => void;
  playbackSeqRef: React.RefObject<number>;
  lastAdvanceSeqRef: React.RefObject<number>;
  setVolumeState: (value: React.SetStateAction<number>) => void;
  controlsRef: React.RefObject<{ togglePlayPause: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (s: number) => void; toggleShuffle: () => void; toggleRepeatMode: () => void; } | null>;
}

export function usePlaybackActions(deps: PlaybackActionsDeps): { playTrack: (track: Track, newQueue?: Track[], index?: number) => void; startTrackRadio: (track: Track) => Promise<void>; playPlaylist: (playlistId: string) => void; togglePlayPause: () => void; toggleRepeatMode: () => void; toggleShuffle: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (seconds: number) => void; setVolume: (vol: number) => void } {
  const { bumpPlaybackSeq, cancelFade, currentTrack, replayTrack, audioRef, activeStreamRef, setCurrentTrackState, setCurrentLyrics, setElapsedTime, setDurationTime, setIsPlaying, setLoadPhase, recentShuffleHistoryRef, syncDiscordPresence, isPlaying, audioCtxRef, currentTrackRef, repeatModeRef, setRepeatMode, isShuffledRef, setIsShuffled, playbackSeqRef, lastAdvanceSeqRef, setVolumeState, controlsRef } = deps;

  const playTrack = useCallback((track: Track, newQueue?: Track[], index?: number) => {
    bumpPlaybackSeq();
    cancelFade(true);
    const cleanTrack = cleanTrackMetadata(track);
    const qb = queueBridge.current;
    // A new context (album, playlist, radio…) keeps the user's upcoming
    // queued tracks right after the new starting track (Spotify user queue).
    // Navigating within the current queue passes the same queue: no-op.
    let contextQueue = newQueue;
    if (newQueue && qb && !isSameQueue(newQueue, qb.queueRef.current)) {
      contextQueue = carryOverUserQueue(qb.queueRef.current, qb.queueIndexRef.current, newQueue, index ?? 0);
    }
    const cleanQueue = contextQueue ? contextQueue.map(cleanTrackMetadata) : undefined;
    log.info('Play track', {
      title: cleanTrack.t,
      artist: cleanTrack.a,
      newQueueSize: cleanQueue?.length ?? qb?.queueRef.current.length ?? 0,
      index: index ?? qb?.queueIndexRef.current ?? 0,
    });
    if (cleanQueue) {
      qb?.setQueue(cleanQueue);
      qb?.setQueueIndex(index ?? 0);
      if (cleanQueue.length > 1) {
        const startIdx = index ?? 0;
        const nextTrack1 = cleanQueue[(startIdx + 1) % cleanQueue.length];
        const nextTrack2 = cleanQueue[(startIdx + 2) % cleanQueue.length];
        if (nextTrack1) TauriBackendService.prefetchAudioStream(nextTrack1);
        if (nextTrack2 && cleanQueue.length > 2) TauriBackendService.prefetchAudioStream(nextTrack2);
      }
    }

    // Check exact identity: match ID if present, otherwise compare normalized title & artist
    const isSameTrack = currentTrack && (
      (currentTrack.id && cleanTrack.id)
        ? currentTrack.id === cleanTrack.id
        : (
            trackNameKey(currentTrack) === trackNameKey(cleanTrack) &&
            (index === undefined || index === qb?.queueIndexRef.current)
          )
    );

    if (isSameTrack) {
      log.info('Replay same track', { title: cleanTrack.t });
      if (activeStreamRef.current?.source === 'spotify') {
        void spotifyNativeControl('seek', 0).then(() => spotifyNativeControl('resume'));
        setElapsedTime(0);
        setIsPlaying(true);
        return;
      }
      replayTrack(cleanTrack);
      return;
    }

    if (activeStreamRef.current?.source === 'spotify') {
      // A new Spotify load replaces the current track in the native player.
      // Sending an asynchronous stop here could arrive after that load.
      if (!cleanTrack.id?.startsWith('sp_')) void spotifyNativeControl('stop');
      activeStreamRef.current = null;
    }

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }

    setCurrentTrackState(cleanTrack);
    setCurrentLyrics(
      cleanTrack.syncedLyrics || cleanTrack.lyrics
        ? { plainLyrics: cleanTrack.lyrics, syncedLyrics: cleanTrack.syncedLyrics }
        : null
    );
    setElapsedTime(0);
    setDurationTime(track.durationSec ? Number(track.durationSec) : 0);
    setIsPlaying(true);
    setLoadPhase('resolving');

    const trackKey = playbackTrackKey(cleanTrack);
    recentShuffleHistoryRef.current = [...recentShuffleHistoryRef.current.slice(-30), trackKey];

    syncDiscordPresence(track, true, 0);
  }, [bumpPlaybackSeq, cancelFade, currentTrack, replayTrack, setLoadPhase, syncDiscordPresence]);

  const startTrackRadio = useCallback(async (track: Track) => {
    const clean = cleanTrackMetadata(track);
    if (uiBridge.current) {
      uiBridge.current.showToast(
        uiBridge.current.languageRef.current === 'ar' ? `جاري تشغيل راديو "${clean.t}"...` : `Starting radio for "${clean.t}"...`,
        'info'
      );
    }

    let videoId = '';
    if (clean.id && clean.id.startsWith('yt_')) {
      videoId = clean.id.replace('yt_', '');
    } else {
      try {
        const results = await TauriBackendService.searchYouTubeMusicWeb(`${clean.t} ${clean.a}`);
        if (results && results.length > 0 && results[0].id) {
          videoId = results[0].id.replace('yt_', '');
        }
      } catch (err) {
        log.warn('Failed to resolve videoId for radio', err);
      }
    }

    if (!videoId && clean.id) {
      videoId = clean.id;
    }

    if (!videoId) {
      playTrack(clean);
      return;
    }

    try {
      const radioTracks = await TauriBackendService.fetchTrackRadio(videoId);
      if (radioTracks && radioTracks.length > 0) {
        const fullQueue = [
          clean,
          ...radioTracks.filter(
            (t) => t.id !== clean.id && t.t.toLowerCase() !== clean.t.toLowerCase()
          ),
        ];
        playTrack(clean, fullQueue, 0);
        if (uiBridge.current) {
          uiBridge.current.showToast(
            uiBridge.current.languageRef.current === 'ar'
              ? `تم تشغيل الراديو (${fullQueue.length} أغنية)`
              : `Radio started (${fullQueue.length} tracks)`,
            'success'
          );
        }
      } else {
        playTrack(clean);
      }
    } catch (err) {
      log.warn('Error starting track radio', err);
      playTrack(clean);
    }
  }, [playTrack]);

  const playPlaylist = useCallback((playlistId: string) => {
    const playlists = libraryBridge.current?.playlistsRef.current;
    const pl = playlists?.find((p) => p.id === playlistId);
    if (!pl) return;

    const trackList: Track[] = pl.customTracks || [];
    if (trackList.length === 0) return;
    playTrack(trackList[0], trackList, 0);
  }, [playTrack]);

  const togglePlayPause = useCallback(() => {
    if (!audioRef.current) return;
    cancelFade(true);

    if (activeStreamRef.current?.source === 'spotify') {
      void spotifyNativeControl(isPlaying ? 'pause' : 'resume');
      setIsPlaying(!isPlaying);
      if (currentTrack) syncDiscordPresence(currentTrack, !isPlaying, Math.floor(getLivePosition()));
      return;
    }

    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
      if (currentTrack) {
        syncDiscordPresence(currentTrack, false, Math.floor(audioRef.current.currentTime));
      }
    } else {
      const qb = queueBridge.current;
      const queue = qb?.queueRef.current ?? [];
      const queueIndex = qb?.queueIndexRef.current ?? 0;
      const trackToPlay = currentTrack || (queue.length > 0 ? queue[0] : null);
      if (!trackToPlay) return;

      if (!currentTrack) {
        bumpPlaybackSeq(); // play from empty state = new selection
        setCurrentTrackState(trackToPlay);
      }

      const currentSrc = audioRef.current.src;
      if (currentSrc && currentSrc !== window.location.href && currentSrc !== '') {
        if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume().catch((err) => log.debug('Resuming AudioContext failed', err));
        }
        audioRef.current
          .play()
          .then(() => {
            setIsPlaying(true);
            if (currentTrackRef.current) {
              syncDiscordPresence(currentTrackRef.current, true, Math.floor(audioRef.current?.currentTime || 0));
            }
          })
          .catch((err) => {
            if (err?.name === 'AbortError') return;
            log.warn('Play error, re-resolving stream', err);
            playTrack(trackToPlay, queue, queueIndex);
          });
      } else {
        playTrack(trackToPlay, queue, queueIndex);
      }
    }
    log.info('Toggle play/pause', { playing: !isPlaying });
  }, [bumpPlaybackSeq, cancelFade, currentTrack, isPlaying, playTrack, syncDiscordPresence]);

  const toggleRepeatMode = useCallback(() => {
    const next = repeatModeRef.current === 'off' ? 'all' : repeatModeRef.current === 'all' ? 'one' : 'off';
    setRepeatMode(next);
    log.debug('Toggle repeat mode', { next });
    TauriBackendService.setMprisRepeat(next);
  }, []);

  const toggleShuffle = useCallback(() => {
    const next = !isShuffledRef.current;
    setIsShuffled(next);
    log.debug('Toggle shuffle', { next });
    TauriBackendService.setMprisShuffle(next);
  }, []);

  const nextTrack = useCallback(() => {
    const qb = queueBridge.current;
    const queue = qb?.queueRef.current ?? [];
    if (queue.length === 0) return;
    cancelFade(true);
    const entrySeq = playbackSeqRef.current;
    if (lastAdvanceSeqRef.current === entrySeq) {
      return;
    }
    lastAdvanceSeqRef.current = entrySeq;
    const queueIndex = qb?.queueIndexRef.current ?? 0;
    // User-queued tracks first (even in shuffle); at the end of the queue
    // with repeat off there is nothing to skip to — same rule the Next
    // button's disabled state uses (queueModel.canSkipNext).
    const nextIdx = nextQueueIndex(queue, queueIndex, {
      repeat: repeatModeRef.current,
      shuffle: isShuffledRef.current,
      pickShuffled: () => pickShuffledTrackIndex(
        queue,
        queueIndex,
        recentShuffleHistoryRef.current,
        uiBridge.current?.shuffleStyleRef.current ?? 'fewer-repeats'
      ),
    });
    if (nextIdx === null) {
      log.info('Next track: end of queue, nothing to skip to', { from: queueIndex });
      lastAdvanceSeqRef.current = -1;
      return;
    }
    log.info('Next track', { from: queueIndex, to: nextIdx, shuffle: isShuffledRef.current, userQueued: !!queue[nextIdx]?.queuedByUser });
    qb?.setQueueIndex(nextIdx);
    playTrack(queue[nextIdx], queue, nextIdx);
  }, [cancelFade, playTrack]);

  const prevTrack = useCallback(() => {
    const qb = queueBridge.current;
    const queue = qb?.queueRef.current ?? [];
    if (queue.length === 0) return;
    cancelFade(true);
    const queueIndex = qb?.queueIndexRef.current ?? 0;
    // Spotify rule: Previous restarts the current track once you're a few
    // seconds in, or when there's nothing before it.
    if (audioRef.current && currentTrackRef.current && shouldRestartOnPrevious(getLivePosition(), queueIndex, repeatModeRef.current, isShuffledRef.current)) {
      log.info('Previous track: restarting current track', { index: queueIndex });
      if (activeStreamRef.current?.source === 'spotify') void spotifyNativeControl('seek', 0);
      else audioRef.current.currentTime = 0;
      setElapsedTime(0);
      return;
    }
    const entrySeq = playbackSeqRef.current;
    if (lastAdvanceSeqRef.current === entrySeq) return;
    lastAdvanceSeqRef.current = entrySeq;
    if (isShuffledRef.current && queue.length > 1) {
      const randIdx = pickShuffledTrackIndex(
        queue,
        queueIndex,
        recentShuffleHistoryRef.current,
        uiBridge.current?.shuffleStyleRef.current ?? 'fewer-repeats'
      );
      log.info('Previous track', { from: queueIndex, to: randIdx, shuffle: true, style: uiBridge.current?.shuffleStyleRef.current ?? 'fewer-repeats' });
      qb?.setQueueIndex(randIdx);
      playTrack(queue[randIdx], queue, randIdx);
      return;
    }
    const prevIdx = (queueIndex - 1 + queue.length) % queue.length;
    log.info('Previous track', { from: queueIndex, to: prevIdx, shuffle: false });
    qb?.setQueueIndex(prevIdx);
    playTrack(queue[prevIdx], queue, prevIdx);
  }, [cancelFade, playTrack]);

  const seekTrack = useCallback((seconds: number) => {
    log.debug('Seek', { seconds });
    cancelFade(true);
    setElapsedTime(seconds);
    if (activeStreamRef.current?.source === 'spotify') {
      void spotifyNativeControl('seek', seconds);
    } else if (audioRef.current) {
      audioRef.current.currentTime = seconds;
    }
    if (currentTrack) {
      syncDiscordPresence(currentTrack, isPlaying, Math.floor(seconds));
    }
  }, [cancelFade, currentTrack, isPlaying, syncDiscordPresence]);

  const setVolume = useCallback((vol: number) => {
    log.debug('Set volume', { vol });
    setVolumeState(vol);
    if (activeStreamRef.current?.source === 'spotify') void spotifyNativeControl('volume', sliderToGain(vol));
  }, []);

  // Late assignment: control callbacks are defined above (avoids TDZ).
  controlsRef.current = { togglePlayPause, nextTrack, prevTrack, seekTrack, toggleShuffle, toggleRepeatMode };

  return { playTrack, startTrackRadio, playPlaylist, togglePlayPause, toggleRepeatMode, toggleShuffle, nextTrack, prevTrack, seekTrack, setVolume };
}
