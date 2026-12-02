import { Track } from '../../types';
import { createLogger, redactUrl } from '../../utils/logger';
import { isAudioPreviewUrl } from '../../utils/trackSource';
import { localFileToPlayableUrl } from '../../utils/localFile';
import { invoke } from '@tauri-apps/api/core';

const log = createLogger('AudioResolver');

export class AudioResolverService {
  /**
   * Resolves a direct audio stream URL for a given track using Tauri yt-dlp backend.
   */
  static async resolveAudioUrl(track: Track): Promise<string | null> {
    log.time('resolveAudioUrl');

    // 1. If track already has a real (non-preview) direct audio URL, use it.
    // Local files (file:// URIs / raw OS paths) go through the asset protocol
    // so playback works on Windows, macOS and Linux alike.
    if (track.audioUrl && !isAudioPreviewUrl(track.audioUrl)) {
      const directUrl = await localFileToPlayableUrl(track.audioUrl);
      log.debug('Using existing direct audio URL', redactUrl(directUrl));
      log.timeEnd('resolveAudioUrl');
      return directUrl;
    }

    // 2. If track has a direct YouTube video ID, resolve directly with resolve_stream_url
    if (track.id && track.id.startsWith('yt_')) {
      const rawId = track.id.slice(3).trim();
      if (rawId && rawId.length >= 8) {
        try {
          const resolved = await invoke<{ streamUrl: string } | null>('resolve_stream_url', {
            videoUrl: `https://www.youtube.com/watch?v=${rawId}`,
            verify: true,
          });
          if (resolved?.streamUrl) {
            log.info(`[Track Playback] Direct stream resolved for yt_${rawId}: "${track.t}"`);
            log.timeEnd('resolveAudioUrl');
            return resolved.streamUrl;
          }
        } catch (err) {
          log.warn('Direct stream resolution failed, falling back to search:', err);
        }
      }
    }

    try {
      const resolved = await invoke<string | null>('resolve_audio_stream', {
        title: track.t,
        artist: track.a,
        album: track.album || null,
        durationSec: track.durationSec ?? null,
        trackId: track.id ?? null,
      });
      if (resolved) {
        log.info(`[Track Playback] Resolved stream: "${track.t}" by "${track.a}" | Source Link: ${redactUrl(resolved)}`);
        log.timeEnd('resolveAudioUrl');
        return resolved;
      }
    } catch (err) {
      log.warn('Audio stream resolution error:', err);
    }

    // Last resort: 30s preview (iTunes/Deezer, proxied for CORS). A preview
    // beats a skip for unresolvable tracks (e.g. Spotify-only catalog).
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const preview = await invoke<string | null>('resolve_preview_url', {
        title: track.t,
        artist: track.a,
        durationSec: track.durationSec ?? null,
      });
      if (preview) {
        log.info(`[Track Playback] Preview fallback: "${track.t}" by "${track.a}"`);
        log.timeEnd('resolveAudioUrl');
        return preview;
      }
    } catch (err) {
      log.warn('Preview fallback error:', err);
    }

    log.timeEnd('resolveAudioUrl');
    return null;
  }
}
