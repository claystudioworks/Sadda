// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
/* oxlint-disable react-hooks/exhaustive-deps */
import React, { useEffect } from 'react';
import { Track } from '../../types';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { playbackTrackKey } from '../../utils/identity';
import { queryClient } from '../../services/queryClient';
import { queueBridge } from '../bridges';
import { log } from './shared';

export interface PlaybackSystemEffectsDeps {
  currentTrack: Track | null;
  isPlayingRef: React.RefObject<boolean>;
  isPlaying: boolean;
  controlsRef: React.RefObject<{ togglePlayPause: () => void; nextTrack: () => void; prevTrack: () => void; seekTrack: (s: number) => void; toggleShuffle: () => void; toggleRepeatMode: () => void; } | null>;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  setVolumeState: (value: React.SetStateAction<number>) => void;
  isShuffledRef: React.RefObject<boolean>;
  repeatModeRef: React.RefObject<'off' | 'all' | 'one'>;
  volume: number;
  repeatMode: 'off' | 'all' | 'one';
  isShuffled: boolean;
  elapsedTime: number;
  durationTime: number;
  elapsedTimeRef: React.RefObject<number>;
}

export function usePlaybackSystemEffects(deps: PlaybackSystemEffectsDeps): void {
  const { currentTrack, isPlayingRef, isPlaying, controlsRef, audioRef, setVolumeState, isShuffledRef, repeatModeRef, volume, repeatMode, isShuffled, elapsedTime, durationTime, elapsedTimeRef } = deps;

  // MPRIS transport-state sync (Linux; no-ops elsewhere).
  useEffect(() => {
    if (!currentTrack) return;
    import('@tauri-apps/api/core').then(({ invoke }) => {
      // Tauri v2 args are camelCase on the wire (was snake_case: silently dropped).
      invoke('mpris_update', {
        title: currentTrack.t,
        artist: currentTrack.a,
        album: currentTrack.album || null,
        coverUrl: currentTrack.coverUrl || null,
        durationSecs: Number(currentTrack.durationSec) || 0,
        playing: isPlayingRef.current,
        trackKey: playbackTrackKey(currentTrack),
      }).catch(() => {});
    }).catch((err) => log.debug('Loading Tauri core for MPRIS failed', err));
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(async ({ listen }) => {
      try {
        unlisten = await listen<string>('mpris-cmd', (e) => {
          const cmd = e.payload || '';
          const c = controlsRef.current;
          if (!c) return;
          if (cmd === 'play' && !isPlayingRef.current) c.togglePlayPause();
          else if (cmd === 'pause' && isPlayingRef.current) c.togglePlayPause();
          else if (cmd === 'toggle') c.togglePlayPause();
          else if (cmd === 'next') c.nextTrack();
          else if (cmd === 'prev' || cmd === 'previous') c.prevTrack();
          else if (cmd.startsWith('seek-rel:')) {
            const d = parseFloat(cmd.slice(9));
            if (isFinite(d) && audioRef.current) c.seekTrack(Math.max(0, audioRef.current.currentTime + d));
          } else if (cmd.startsWith('seek-abs:')) {
            const t = parseFloat(cmd.slice(9));
            if (isFinite(t)) c.seekTrack(Math.max(0, t));
          } else if (cmd.startsWith('volume:')) {
            const v = parseFloat(cmd.slice(7));
            if (isFinite(v)) setVolumeState(Math.round(Math.max(0, Math.min(1, v)) * 100));
          } else if (cmd === 'shuffle:1' && !isShuffledRef.current) {
            c.toggleShuffle();
          } else if (cmd === 'shuffle:0' && isShuffledRef.current) {
            c.toggleShuffle();
          } else if (cmd.startsWith('repeat:')) {
            const target = cmd.slice(7);
            if (target === 'off' || target === 'all' || target === 'one') {
              const order = ['off', 'all', 'one'] as const;
              let steps = (order.indexOf(target) - order.indexOf(repeatModeRef.current) + 3) % 3;
              while (steps-- > 0) c.toggleRepeatMode();
            }
          }
        });
      } catch { /* noop */ }
    }).catch((err) => log.debug('MPRIS command listener setup failed', err));
    return () => { try { unlisten?.(); } catch { /* noop */ } };
  }, []);

  // OS media keys (Sonora: MPRIS/SMTC transport parity for the web runtime).
  useEffect(() => {
    const ms = navigator.mediaSession;
    if (!ms?.setActionHandler) return;
    try {
      ms.setActionHandler('play', () => controlsRef.current?.togglePlayPause());
      ms.setActionHandler('pause', () => controlsRef.current?.togglePlayPause());
      ms.setActionHandler('previoustrack', () => controlsRef.current?.prevTrack());
      ms.setActionHandler('nexttrack', () => controlsRef.current?.nextTrack());
      ms.setActionHandler('seekto', (d: MediaSessionActionDetails) => {
        if (typeof d?.seekTime === 'number') controlsRef.current?.seekTrack(d.seekTime);
      });
    } catch { /* browser without full MediaSession */ }
    return () => {
      try {
        for (const a of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'] as const) ms.setActionHandler(a, null);
      } catch { /* noop */ }
    };
  }, []);

  // Stay-awake while playing (Sonora `stay_awake` / wake.rs inhibitor).
  useEffect(() => {
    const lockApi = navigator.wakeLock;
    const wanted = localStorage.getItem('sadda_stay_awake') !== 'false';
    let cancelled = false;
    let lock: WakeLockSentinel | null = null;
    const release = async () => { try { await lock?.release(); } catch { /* noop */ } lock = null; };
    if (!isPlaying || !wanted || !lockApi?.request) { release(); return () => { cancelled = true; }; }
    // Wake lock is best-effort: browsers refuse it while the window is hidden.
    lockApi.request('screen').then((l: WakeLockSentinel) => {
      if (cancelled) l.release().catch((err) => log.debug('Releasing wake lock failed', err));
      else lock = l;
    }).catch((err) => log.debug('Wake lock request refused', err));
    const onVis = () => {
      if (document.visibilityState === 'visible' && !lock) {
        lockApi.request('screen').then((l: WakeLockSentinel) => { lock = l; }).catch((err) => log.debug('Wake lock request refused', err));
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVis); release(); };
  }, [isPlaying]);

  // Offline → reconnect handling (Sonora `state/network.rs` parity, minimal).
  useEffect(() => {
    let cancelled = false;
    const probe = async () => {
      if (cancelled || !isTauriEnvironment()) return;
      try {
        const st = await queryClient.fetchQuery({
          queryKey: ['device', 'network-status'],
          queryFn: async () => (await import('@tauri-apps/api/core')).invoke<{ online: boolean }>('network_status'),
          staleTime: 0,
          gcTime: 0,
        });
        if (!cancelled && st?.online) {
          const { TauriBackendService: TBS } = await import('../../utils/tauriBackend');
          TBS.spotifySonoraRestore().catch((err) => log.debug('Restoring Spotify session after reconnect failed', err));
        }
      } catch { /* offline — stay quiet */ }
    };
    const onOnline = () => { probe(); };
    window.addEventListener('online', onOnline);
    const timer = setInterval(probe, 120_000);
    return () => { cancelled = true; window.removeEventListener('online', onOnline); clearInterval(timer); };
  }, []);

  // Output-device recovery (Sonora: auto-resume when Bluetooth reconnects).
  useEffect(() => {
    const mm = navigator.mediaDevices;
    if (!mm?.addEventListener) return;
    const onDev = async () => {
      const a = audioRef.current;
      if (a && a.src && a.paused && !a.ended && isPlayingRef.current) {
        const retry = async (reload: boolean) => {
          if (reload) {
            const at = a.currentTime;
            a.load();
            try { if (isFinite(at) && at > 0) a.currentTime = at; } catch { /* ignore */ }
          }
          await a.play();
        };
        try { await retry(false); log.info('Audio resumed after output-device change'); }
        catch (e) {
          log.warn('Play after devicechange stalled, reloading current src', e);
          try { await retry(true); log.info('Audio reloaded + resumed after output-device change'); }
          catch (e2) { log.warn('Reload + play after devicechange failed', e2); }
        }
      }
    };
    mm.addEventListener('devicechange', onDev);
    return () => { try { mm.removeEventListener('devicechange', onDev); } catch { /* noop */ } };
  }, []);

  // Debounced player-state persistence: QueueContext owns the queue half, we
  // hand it the playback half of the snapshot (values read at fire time).
  useEffect(() => {
    queueBridge.current?.scheduleSave({
      currentTrack,
      volume,
      repeatMode,
      isShuffled,
      isPlaying,
      elapsedTime,
      durationTime,
      readLivePosition: () => (audioRef.current ? Math.floor(audioRef.current.currentTime) : elapsedTimeRef.current),
    });
  }, [currentTrack, volume, repeatMode, isShuffled]);
}
