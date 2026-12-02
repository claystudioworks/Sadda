/** Discord/MPRIS/deep-links/downloads — split out of utils/tauriBackend.ts. */
import {
  Track,
  ResolvedTrack,
  ArtistPageData,
  AlbumPageData,
  ExploreChartsData,
  PodcastShow,
  PodcastEpisode,
  PodcastsHomeData,
  RawTrackInput,
  CanonicalTrackEntity,
  UnifiedSearchSectionedResponse,
  FuzzyCorrection,
  SearchArtist,
  SearchAlbum,
} from '../../types';
import { LyricsResult } from '../../services/metadata/lyrics';
import { ITunesMetadataPlugin } from '../../services/metadata/itunes';
import { LyricsPlugin } from '../../services/metadata/lyrics';
import { AudioResolverService } from '../../services/audio/audioResolver';
import { AudioCacheService } from '../../services/audioCache';
import { isAudioPreviewUrl } from '../trackSource';
import { localFileToPlayableUrl } from '../localFile';
import { createLogger } from '../logger';
import { TauriBackendService, isTauriEnvironment } from '../tauriBackend';

const log = createLogger('TauriBackend');

export async function downloadTrack(
    track: Track,
    audioUrlOrAlbumName?: string,
    trackNumber?: number,
    targetDir?: string
  ): Promise<string | null> {
    log.info('downloadTrack: start', { title: track.t, artist: track.a });
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('download_track', {
          track,
          albumName: track.album || (audioUrlOrAlbumName && !audioUrlOrAlbumName.startsWith('http') ? audioUrlOrAlbumName : null),
          trackNumber: trackNumber ?? null,
          targetDir: targetDir || null,
        });
      } catch (err) {
        log.error('Tauri download_track error:', err);
        throw err;
      }
    }

    const fallbackUrl = track.audioUrl || (audioUrlOrAlbumName && audioUrlOrAlbumName.startsWith('http') ? audioUrlOrAlbumName : '');
    if (fallbackUrl) {
      log.debug('downloadTrack: web fallback (browser download)');
      const a = document.createElement('a');
      a.href = fallbackUrl;
      a.download = `${track.a} - ${track.t}.mp3`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return 'Downloaded via browser';
    }
    return null;
  }

let lastDiscordPresenceState: { key: string; time: number } | null = null;

let activeJamCode: string | null = null;

export function setDiscordJamCode(code: string | null): void {
    activeJamCode = code;
  }

export async function setDiscordPrefs(showPaused: boolean): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_discord_prefs', { showPaused });
    } catch {
      // Non-fatal: backend keeps defaults
    }
  }

export async function setMprisShuffle(on: boolean): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('mpris_shuffle', { on });
    } catch { /* noop */ }
  }

export async function setMprisRepeat(kind: 'off' | 'all' | 'one'): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('mpris_repeat', { kind });
    } catch { /* noop */ }
  }

export async function updateDiscordPresence(
    track: Track,
    positionSec?: number,
    durationSec?: number,
    isPlaying: boolean = true,
    jamCode?: string | null
  ): Promise<void> {
    if (isTauriEnvironment()) {
      if (jamCode !== undefined) {
        activeJamCode = jamCode;
      }
      const effectiveJamCode = activeJamCode;

      const finalDuration = durationSec ?? (track.durationSec ? Number(track.durationSec) : null);
      const finalPosition = Math.floor(positionSec ?? 0);
      const isSoundCloud = Boolean(
        track.id?.startsWith('sc_') ||
        track.id?.startsWith('soundcloud_') ||
        track.id?.includes('soundcloud') ||
        track.album?.toLowerCase().includes('soundcloud') ||
        track.audioUrl?.includes('soundcloud.com') ||
        track.audioUrl?.includes('sndcdn.com')
      );
      const stateKey = `${track.t}:::${track.a}:::${isPlaying}:::${finalDuration ? Math.floor(finalDuration) : 0}:::${isSoundCloud}:::${effectiveJamCode || ''}`;
      const now = Date.now();

      // Deduplicate identical updates within 3 seconds unless position changed significantly (>3s)
      if (
        lastDiscordPresenceState &&
        lastDiscordPresenceState.key === stateKey &&
        now - lastDiscordPresenceState.time < 3000
      ) {
        return;
      }
      lastDiscordPresenceState = { key: stateKey, time: now };

      try {
        const { invoke } = await import('@tauri-apps/api/core');
        let sanitizedAlbum = track.album?.trim() || null;
        if (
          sanitizedAlbum &&
          (sanitizedAlbum.startsWith('#') ||
            /^(sadda|soundcloud|youtube|trending)/i.test(sanitizedAlbum))
        ) {
          sanitizedAlbum = null;
        }

        await invoke('update_discord_presence', {
          title: track.t,
          artist: track.a,
          album: sanitizedAlbum,
          coverUrl: track.coverUrl || null,
          durationSec: finalDuration ? Math.floor(finalDuration) : null,
          positionSec: finalPosition,
          isPlaying,
          isSoundcloud: isSoundCloud,
          jamCode: effectiveJamCode || null,
        });
      } catch {
        // Silently ignore Discord IPC communication errors
      }
    }
  }

export async function onDeepLink(callback: (url: string) => void): Promise<() => void> {
    if (isTauriEnvironment()) {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen<string>('deep-link', (event) => {
          if (event.payload) {
            callback(event.payload);
          }
        });
        return unlisten;
      } catch {
        return () => {};
      }
    }
    return () => {};
  }

export async function clearDiscordPresence(): Promise<void> {
    if (isTauriEnvironment()) {
      if (lastDiscordPresenceState?.key === '__CLEARED__') {
        return;
      }
      lastDiscordPresenceState = { key: '__CLEARED__', time: Date.now() };

      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('clear_discord_presence');
      } catch {
        // Silently ignore Discord IPC communication errors
      }
    }
  }

export async function downloadAlbum(
    album: AlbumPageData,
    targetDir?: string
  ): Promise<string[]> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string[]>('download_album', {
          album,
          targetDir: targetDir || null,
        });
      } catch (err) {
        log.warn('Tauri download_album error:', err);
        throw err;
      }
    }
    return [];
  }

export async function onDownloadProgress(callback: (payload: { progress?: number }) => void): Promise<() => void> {
    if (isTauriEnvironment()) {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        return await listen<{ progress?: number }>('download_progress', (event) => callback(event.payload));
      } catch (err) {
        log.warn('Failed to listen to download_progress:', err);
      }
    }
    return () => { };
  }
