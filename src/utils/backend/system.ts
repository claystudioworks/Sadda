/** System, updates, HiFi & audio engine — split out of utils/tauriBackend.ts. */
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
import type { UpdateInfo } from '../tauriBackend';

const log = createLogger('TauriBackend');

export async function getLogDir(): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('get_log_dir');
      } catch { return null; }
    }
    return null;
  }

export async function getEqPresets(): Promise<Array<{ name: string; gains_db: number[] }> | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Array<{ name: string; gains_db: number[] }>>('get_eq_presets');
      } catch { return null; }
    }
    return null;
  }

export async function getLoudnessGain(lufs?: number | null, peak?: number | null): Promise<number | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<number>('get_loudness_gain', { lufs: lufs ?? null, peak: peak ?? null });
      } catch { return null; }
    }
    return null;
  }

export async function getSpectrumConfig(): Promise<{ config: { bands: number; f_min_hz: number; f_max_hz: number; fft_size: number }; edges: number[]; eqFreqs: number[]; eqQ: number } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<{ config: { bands: number; f_min_hz: number; f_max_hz: number; fft_size: number }; edges: number[]; eqFreqs: number[]; eqQ: number }>('get_spectrum_config');
      } catch { return null; }
    }
    return null;
  }

export async function checkAppUpdate(): Promise<UpdateInfo> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<UpdateInfo>('check_app_update');
      } catch (err) {
        log.warn('Failed to invoke check_app_update', err);
      }
    }
    return {
      current_version: '1.0.1',
      latest_version: '1.0.1',
      has_update: false,
      release_notes: 'You are running the latest version of Sadda Desktop.',
      pub_date: 'Current',
      download_url: '',
    };
  }

export async function downloadAndApplyUpdate(): Promise<string> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('download_and_apply_update');
      } catch (err) {
        log.warn('Failed to invoke download_and_apply_update', err);
        throw err;
      }
    }
    return 'Update verified and downloaded.';
  }

export async function setLaunchOnLogin(mode: 'off' | 'minimized' | 'normal'): Promise<boolean> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<boolean>('set_launch_on_login', { mode });
      } catch (err) {
        log.warn('Tauri set_launch_on_login error:', err);
      }
    }
    return true;
  }

export async function getLaunchOnLogin(): Promise<'off' | 'minimized' | 'normal'> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const mode = await invoke<string>('get_launch_on_login');
        if (mode === 'minimized' || mode === 'normal' || mode === 'off') {
          return mode;
        }
      } catch (err) {
        log.warn('Tauri get_launch_on_login error:', err);
      }
    }
    return 'off';
  }

export async function testHifiEndpoint(rawUrl: string): Promise<{ ok: boolean; status?: number; message?: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('test_hifi_endpoint', { rawUrl });
      } catch (err) {
        log.warn('Tauri test_hifi_endpoint error:', err);
        throw err;
      }
    }
    return null;
  }

export async function getHifiStatus(): Promise<{ running: boolean; base_url?: string } | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<any>('get_hifi_status');
      } catch (err) {
        log.warn('Tauri get_hifi_status error:', err);
        return null;
      }
    }
    return null;
  }

export async function ensureHifiRunning(): Promise<string | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const url = await invoke<string>('ensure_hifi_running');
        log.info('Hifi embedded ensured at', url);
        return url;
      } catch (err) {
        log.warn('Tauri ensure_hifi_running error:', err);
        return null;
      }
    }
    return null;
  }
