/** Shelves, scrobble, recommendations & app settings — split out of utils/tauriBackend.ts. */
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

export async function saveShelfSnapshot(provider: string, kind: string, part: string, payload: unknown): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('save_shelf_snapshot', { provider, kind, part, payload });
      } catch (err) {
        log.warn('Tauri save_shelf_snapshot error:', err);
      }
    }
  }

export async function getShelfSnapshot<T>(provider: string, kind: string, part: string): Promise<T | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<T | null>('get_shelf_snapshot', { provider, kind, part });
      } catch (err) {
        log.warn('Tauri get_shelf_snapshot error:', err);
        return null;
      }
    }
    return null;
  }

export async function scrobbleTrack(
    track: Track,
    apiKey: string,
    apiSecret: string,
    sessionKey: string
  ): Promise<boolean> {
    const timestamp = Math.floor(Date.now() / 1000);
    if (isTauriEnvironment()) {
      log.debug('scrobbleTrack: Tauri path', { title: track.t, artist: track.a });
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<boolean>('scrobble_track', {
          title: track.t,
          artist: track.a,
          timestamp,
          apiKey,
          apiSecret,
          sessionKey,
        });
      } catch (err) {
        log.warn('Tauri scrobble_track failed:', err);
      }
    }
    log.debug('scrobbleTrack: web fallback (unsupported)');
    return false;
  }

export async function saveAppSetting(key: string, val: string): Promise<void> {
    try {
      localStorage.setItem(`sadda_setting_${key}`, val);
    } catch {
      // Ignore localStorage quota exceeded
    }
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('save_app_setting', { key, val });
      } catch (err) {
        log.warn('Tauri save_app_setting error:', err);
      }
    }
  }

export async function deleteAppSetting(key: string): Promise<void> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('delete_app_setting', { key });
      } catch (err) {
        log.warn('Tauri delete_app_setting error:', err);
      }
    }
    try {
      localStorage.removeItem(`sadda_setting_${key}`);
    } catch {
      // Ignore
    }
  }

export async function getAppSetting(key: string): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const val = await invoke<string | null>('get_app_setting', { key });
        if (val !== null && val !== undefined) return val;
      } catch (err) {
        log.warn('Tauri get_app_setting error:', err);
      }
    }
    try {
      return localStorage.getItem(`sadda_setting_${key}`);
    } catch {
      return null;
    }
  }

export async function getAppSettings(keys: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      // One IPC round-trip for N keys (perf F4) — per-key semantics match getAppSetting.
      const vals = await invoke<Record<string, string | null>>('get_app_settings', { keys });
      if (vals && typeof vals === 'object') return vals;
    } catch (err) {
      log.warn('Tauri get_app_settings error:', err);
    }
  }
  try {
    for (const k of keys) out[k] = localStorage.getItem(`sadda_setting_${k}`);
  } catch {
    // Ignore localStorage failure — callers treat null as unset.
  }
  return out;
}

export interface ImageCacheSize {
  bytes: number;
  files: number;
}

/** Perf F1: disk image-cache size for the Settings display (Tauri only). */
export async function getImageCacheSize(): Promise<ImageCacheSize> {
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const [bytes, files] = await invoke<[number, number]>('image_cache_size', {});
      return { bytes: Number(bytes) || 0, files: Number(files) || 0 };
    } catch (err) {
      log.warn('Tauri image_cache_size error:', err);
    }
  }
  return { bytes: 0, files: 0 };
}

/**
 * Perf F12 account-scoped KV for heavy JSON (playlists). New table;
 * existing tables untouched. Outside Tauri these resolve to null/noop
 * (localStorage remains the store on web).
 */
export async function kvGet(userId: string, key: string): Promise<string | null> {
  if (!userId || !isTauriEnvironment()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    // Tauri v2 command args are camelCase on the wire (Rust snake_case).
    // Single-word args are unaffected, which is why only these calls failed.
    const val = await invoke<string | null>('app_kv_get', { userId, key });
    return val ?? null;
  } catch (err) {
    log.warn('Tauri app_kv_get error:', err);
    return null;
  }
}

export async function kvSet(userId: string, key: string, value: string): Promise<boolean> {
  if (!userId || !isTauriEnvironment()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('app_kv_set', { userId, key, value });
    return true;
  } catch (err) {
    log.warn('Tauri app_kv_set error:', err);
    return false;
  }
}

export async function kvDelete(userId: string, key: string): Promise<void> {
  if (!userId || !isTauriEnvironment()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('app_kv_delete', { userId, key });
  } catch (err) {
    log.warn('Tauri app_kv_delete error:', err);
  }
}

/** Perf F1: clear the disk + hot image cache. Returns the freed size. */
export async function clearImageCache(): Promise<ImageCacheSize | null> {
  if (!isTauriEnvironment()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const [bytes, files] = await invoke<[number, number]>('clear_image_cache', {});
    return { bytes: Number(bytes) || 0, files: Number(files) || 0 };
  } catch (err) {
    log.warn('Tauri clear_image_cache error:', err);
    return null;
  }
}

export async function logPlayEvent(event: {
    id: string; user_id: string; track_id: string; track_title: string; artist_name: string;
    album_id?: string | null; source: string; started_at: string; ms_played: number; track_duration_ms: number;
    completion_pct?: number; skipped: boolean; liked: boolean; context_type?: string | null; context_id?: string | null;
    device?: string | null; shuffle: boolean; repeat_mode?: string | null;
  }): Promise<void> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('log_play_event', { event }); } catch (e) { log.warn('log_play_event failed', e); }
    }
  }

export async function getJumpBackIn(userId = 'local_user', days = 30, limit = 12): Promise<Array<{ context_id: string; context_type: string; last_played: string; engaged_plays: number; score: number }>> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); return await invoke('get_jump_back_in', { user_id: userId, days, limit }); } catch {}
    }
    return [];
  }

export async function getFavouriteArtistsRecs(userId = 'local_user', days = 90, limit = 20): Promise<Array<{ artist_id: string; artist_name: string; score: number; play_count: number; last_played: string }>> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); return await invoke('get_favourite_artists_recs', { user_id: userId, days, limit }); } catch {}
    }
    return [];
  }

export async function getRecentsRecs(userId = 'local_user', limit = 20): Promise<any[]> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); return await invoke('get_recents_recs', { user_id: userId, limit }); } catch {}
    }
    return [];
  }

export async function getShelfCache(userId: string, shelfType: string): Promise<any | null> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); return await invoke('get_shelf_cache', { user_id: userId, shelf_type: shelfType }); } catch {}
    }
    return null;
  }

export async function setShelfCache(userId: string, shelfType: string, payload: unknown, ttlHours = 6): Promise<void> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('set_shelf_cache', { user_id: userId, shelf_type: shelfType, payload, ttl_hours: ttlHours }); } catch {}
    }
  }

export async function invalidateShelfCache(userId: string, shelfType?: string): Promise<void> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('invalidate_shelf_cache', { user_id: userId, shelf_type: shelfType || null }); } catch {}
    }
  }

export async function computeSignalWeight(msPlayed: number, durationMs: number, skipped: boolean, liked: boolean, addedToPlaylist: boolean, followed: boolean, repeatCount: number): Promise<number> {
    if (isTauriEnvironment()) {
      try { const { invoke } = await import('@tauri-apps/api/core'); return await invoke<number>('compute_signal_weight', { ms_played: msPlayed, duration_ms: durationMs, skipped, liked, added_to_playlist: addedToPlaylist, followed, repeat_count: repeatCount }); } catch {}
    }
    // JS fallback
    const pct = durationMs > 0 ? msPlayed / durationMs : 0;
    let w = skipped ? -1 : pct > 0.9 ? 1 : pct > 0.5 ? 0.6 : 0.2;
    if (liked) w += 2; if (addedToPlaylist) w += 1.5; if (followed) w += 1; if (repeatCount) w += Math.min(repeatCount*0.5, 2);
    return w;
  }
