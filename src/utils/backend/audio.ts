/** Audio resolution, lyrics & artwork bytes — split out of utils/tauriBackend.ts. */
import {
  Track,
  ResolvedTrack,
  RawTrackInput,
  CanonicalTrackEntity,
} from '../../types';
import { LyricsResult } from '../../services/metadata/lyrics';
import { LyricsPlugin } from '../../services/metadata/lyrics';
import { AudioResolverService } from '../../services/audio/audioResolver';
import { traceEvent } from '../../services/audio/playbackTrace';
import { AudioCacheService } from '../../services/audioCache';
import { isAudioPreviewUrl } from '../trackSource';
import { localFileToPlayableUrl, looksLikeLocalFile } from '../localFile';
import { getStoredAuthUserId } from '../playlistStorage';
import { accountQueryKey, fetchTransientQuery, queryClient } from '../../services/queryClient';
import { createLogger, redactUrl } from '../logger';
import { TauriBackendService, isTauriEnvironment } from '../tauriBackend';
import { resolveStreamId } from '../streamKey';
import { youTubeVideoIdFromTrackId } from '../trackIds';
import { isStreamSourceDisabled } from '../../services/remoteFlags';
import { hasBackendCode } from './errors';
import { requestYoutubeBrowser } from '../../components/YoutubeBrowserPrompt';
import { saveAppSetting, getAppSetting } from './library';

const log = createLogger('TauriBackend');
class YoutubeBrowserPromptCancelled extends Error {}

export function isBandcampUrl(url: string): boolean {
    if (!url) return false;
    const trimmed = url.trim().toLowerCase();
    return trimmed.includes('bandcamp.com') && !trimmed.includes('127.0.0.1') && !trimmed.includes('localhost');
  }

/**
 * Resolve an exact source URL (YouTube / Bandcamp link) with yt-dlp.
 * `verify: true` (playback) makes Rust probe the stream first and refuse a
 * URL the host rejects, so the caller can fall through to the next tier
 * instead of handing the audio element a dead link.
 *
 * `song` (playback of a library track) lets Rust swap a YouTube music-video
 * id for the album-audio upload of the same song (sourced_track.rs
 * `song_counterpart`), the version Spotify-sourced tracks already play.
 */
export interface StreamSong {
  title?: string | null;
  artist?: string | null;
  durationSec?: number | null;
}

export async function resolveStreamUrl(
  url: string,
  opts: { verify?: boolean; song?: StreamSong; cookiesFromBrowser?: string } = {},
): Promise<ResolvedTrack | null> {
    if (!isTauriEnvironment()) return null;
    log.debug('resolveStreamUrl', url);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const resolved = await invoke<ResolvedTrack | null>('resolve_stream_url', {
        videoUrl: url,
        verify: opts.verify ?? false,
        title: opts.song?.title ?? null,
        artist: opts.song?.artist ?? null,
        durationSec: opts.song?.durationSec ?? null,
        cookiesFromBrowser: opts.cookiesFromBrowser ?? null,
      });
      if (resolved) {
        log.debug('resolveStreamUrl: resolved', { title: resolved.title, source: resolved.source, url: redactUrl(resolved.streamUrl) });
      }
      return resolved;
    } catch (err) {
      log.warn('resolveStreamUrl error:', err);
      if (hasBackendCode(err, 'youtube_bot_challenge')) throw err;
      return null;
    }
  }

/**
 * Stream-cache / backend id for a track: `sourceTrackId` wins over `id`.
 * `resolveStreamId(track)` alone read `track.trackId`, which `Track` does
 * not have, so a track whose only id was `id` (`sc_…`, `yt_…`) sent
 * `trackId: null` to Rust: the exact-SoundCloud and exact-video tiers were
 * skipped and the track fell to fuzzy search (failure class "no match").
 */
export function trackStreamId(track: Pick<Track, 'id' | 'sourceTrackId'>): string | null {
  return resolveStreamId({ sourceTrackId: track.sourceTrackId, trackId: track.id });
}

/** The song a track stands for, as the engine tier queries it. */
function streamSong(track: Track): StreamSong {
  return {
    title: track.originalTitle || track.t,
    artist: track.originalArtist || track.a,
    durationSec: track.durationSec ?? null,
  };
}

async function resolveYouTubeWithBrowserFallback(url: string, song: StreamSong): Promise<ResolvedTrack | null> {
  const savedBrowser = await getAppSetting('youtube_cookie_browser').catch(() => null);
  try {
    return await TauriBackendService.resolveStreamUrl(url, {
      verify: true,
      song,
      cookiesFromBrowser: savedBrowser || undefined,
    });
  } catch (error) {
    if (!hasBackendCode(error, 'youtube_bot_challenge')) throw error;
    const choice = await requestYoutubeBrowser();
    if (!choice) throw new YoutubeBrowserPromptCancelled();
    if (choice.remember) await saveAppSetting('youtube_cookie_browser', choice.browser);
    return TauriBackendService.resolveStreamUrl(url, {
      verify: true,
      song,
      cookiesFromBrowser: choice.browser,
    });
  }
}

function deriveSourceUrl(track: Track): string | null {
    // Legacy imports stored `yt_<vid>_<idx>_<ts>`; recover the real video id.
    const recovered = youTubeVideoIdFromTrackId(track.id);
    if (recovered) return `https://www.youtube.com/watch?v=${recovered}`;
    if (track.id && track.id.startsWith('yt_')) {
      const rawId = track.id.slice(3).trim();
      if (rawId && rawId.length >= 8) return `https://www.youtube.com/watch?v=${rawId}`;
    }
    const au = track.audioUrl;
    if (!au) return null;
    // Skip already-proxied / buffered URLs — those are playback artifacts, not sources.
    if (au.startsWith('blob:') || au.includes('127.0.0.1') || au.includes('localhost') || au.includes('/proxy')) return null;
    if (au.includes('youtube.com') || au.includes('youtu.be') || TauriBackendService.isBandcampUrl(au)) return au;
    return null;
  }

/** A playable stream picked by the resolver chain. */
export interface ResolvedStream {
  url: string;
  source: string;
  quality: string;
  loudness_db?: number | null;
  loudness_peak?: number | null;
  /**
   * Which tier of the chain produced this stream (`local` / `cache` for
   * the shortcuts before the chain). Lets play-time recovery exclude the
   * tier that failed and move on to the next source.
   */
  tier?: StreamTier | 'local' | 'cache';
}

/** One step of the fallback chain, in the order it runs. */
export type StreamTier = 'direct' | 'soundcloud' | 'engine' | 'preview' | 'web';

/** Options for `resolveAudioStreamOutcome`. */
export interface ResolveOptions {
  /** Skip the local-file / client-cache shortcuts. */
  forceBypassCache?: boolean;
  /**
   * Tiers not to try. Set by play-time recovery after a stream from that
   * tier failed in the audio element, so the chain falls through to the
   * next source (YouTube, then SoundCloud, preview and web).
   */
  excludeTiers?: readonly StreamTier[];
}

function normalizeResolveOptions(opts: boolean | ResolveOptions | undefined): Required<ResolveOptions> {
  if (typeof opts === 'boolean') return { forceBypassCache: opts, excludeTiers: [] };
  return { forceBypassCache: opts?.forceBypassCache ?? false, excludeTiers: opts?.excludeTiers ?? [] };
}

/** What one tier did when it did not produce a stream. */
export interface StreamAttempt {
  tier: StreamTier;
  /** `no-match`: the tier answered but found nothing. `error`: it threw. */
  result: 'no-match' | 'error';
  /** Short error text for the log (never shown to users). */
  detail?: string;
  /** How long the tier took before giving up, in ms. */
  ms?: number;
}

/**
 * Why no stream could be resolved:
 * - `timeout`: the 30s overall deadline fired first.
 * - `offline`: the browser reports no network connection.
 * - `error`: every tier that ran threw an error.
 * - `no-match`: the tiers ran but none found a playable source.
 */
export type StreamFailureReason = 'timeout' | 'offline' | 'error' | 'no-match';

export type StreamResolveOutcome =
  | { ok: true; stream: ResolvedStream; attempts: StreamAttempt[] }
  | { ok: false; reason: StreamFailureReason; attempts: StreamAttempt[]; elapsedMs: number };

function describeAttemptError(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  // Strip query strings: backend errors can quote signed stream URLs.
  const redacted = text.replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, '$1?…');
  return redacted.length > 200 ? `${redacted.slice(0, 200)}…` : redacted;
}

function classifyFailure(attempts: StreamAttempt[], timedOut: boolean): StreamFailureReason {
  if (timedOut) return 'timeout';
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  } catch { /* navigator unavailable: classify from the attempts */ }
  if (attempts.length > 0 && attempts.every((a) => a.result === 'error')) return 'error';
  return 'no-match';
}

/**
 * Resolve a playable stream and, when that fails, say why. Unlike
 * `resolveAudioStreamDetailed` (which collapses every failure to `null`),
 * the result lists the tiers that ran and how each one failed, so the
 * player can log a useful line and show the reason on the player bar.
 */
export async function resolveAudioStreamOutcome(
  track: Track,
  options: boolean | ResolveOptions = false
): Promise<StreamResolveOutcome> {
  const opts = normalizeResolveOptions(options);
  // Global 30s deadline: mirrors the Rust GLOBAL_RESOLVE_DEADLINE so the
  // worst-case chain (HiFi + fork + yt-dlp + retries) fails fast to
  // preview/skip instead of stalling playback for 2+ minutes.
  const OVERALL_TIMEOUT_MS = 30_000;
  const startedAt = Date.now();
  // Shared with the inner chain: on a timeout it still holds the tiers
  // that had already answered.
  const attempts: StreamAttempt[] = [];
  const inner = resolveAudioStreamDetailedInner(track, opts, attempts);
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, OVERALL_TIMEOUT_MS);
  });
  const raced = await Promise.race([inner, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (raced) return { ok: true, stream: raced, attempts: [...attempts] };

  // Log accuracy: null also means every tier failed fast — only claim
  // the deadline when the timer actually fired.
  if (timedOut) {
    log.warn('resolveAudioStreamDetailed: overall 30s deadline exceeded, failing fast', { title: track.t, artist: track.a });
  } else {
    log.debug('resolveAudioStreamDetailed: all tiers exhausted quickly', { title: track.t, artist: track.a });
  }
  return {
    ok: false,
    reason: classifyFailure(attempts, timedOut),
    attempts: [...attempts],
    elapsedMs: Date.now() - startedAt,
  };
}

export async function resolveAudioStreamDetailed(
    track: Track,
    options: boolean | ResolveOptions = false
  ): Promise<ResolvedStream | null> {
    const outcome = await resolveAudioStreamOutcome(track, options);
    return outcome.ok ? outcome.stream : null;
  }

/**
 * Full-length stream URL for saving a track to disk: the playback chain
 * (direct, SoundCloud, engine, web), so downloads get the same source as
 * playback (album audio, not a music video). Never the 30 s preview tier,
 * and never a cached `blob:` URL the Rust downloader cannot read.
 */
export async function resolveDownloadStream(track: Track): Promise<string | null> {
  const stream = await resolveAudioStreamDetailed(track, { forceBypassCache: true, excludeTiers: ['preview'] });
  if (!stream || isAudioPreviewUrl(stream.url)) return null;
  return stream.url;
}

async function resolveAudioStreamDetailedInner(
    track: Track,
    opts: Required<ResolveOptions>,
    attempts: StreamAttempt[]
  ): Promise<ResolvedStream | null> {
    const { forceBypassCache } = opts;
    // Remote kill switch (services/remoteFlags.ts): a tier switched off on
    // the server is skipped like a tier that already failed for this track.
    const allowed = (tier: StreamTier) => !opts.excludeTiers.includes(tier) && !isStreamSourceDisabled(tier);
    // Tiers run one after another, so the time since the previous attempt
    // is how long this tier took. Each attempt also lands in the playback
    // trace (services/audio/playbackTrace.ts) for the failure report.
    let lastAttemptAt = Date.now();
    const pushAttempt = (attempt: StreamAttempt) => {
      const now = Date.now();
      const withMs = { ...attempt, ms: now - lastAttemptAt };
      lastAttemptAt = now;
      attempts.push(withMs);
      traceEvent('resolve:attempt', `${attempt.tier} → ${attempt.result}`, { ...withMs }, track);
    };
    // Marks a tier as started, so a deadline report can name the tier that
    // never answered (pushAttempt only fires once a tier returns).
    const startTier = (tier: StreamTier) => {
      traceEvent('resolve:tier', `${tier} started`, { tier }, track);
    };
    const isPreview = !track.audioUrl || isAudioPreviewUrl(track.audioUrl);
    if (track.audioUrl && !forceBypassCache && !isPreview) {
      const directUrl = (await localFileToPlayableUrl(track.audioUrl)) || track.audioUrl;
      return { url: directUrl, source: 'local', quality: 'Local File', tier: 'local' };
    }

    // R2: client blob cache is safe (local object URL, never stale). Raw proxied googlevideo URLs are *not* — they must go through Rust probe+evict.
    // When running in Tauri, only return cached blob: URLs here; let proxied URLs fall through to the Rust pipeline.
    // Perf F2: same resolved id as the prefetch path.
    const streamId = trackStreamId(track) ?? undefined;
    if (!forceBypassCache) {
      const cachedUrl = AudioCacheService.getCachedUrl(track.t, track.a, streamId, track.coverUrl);
      if (cachedUrl) {
        if (cachedUrl.startsWith('blob:')) return { url: cachedUrl, source: 'cache', quality: '', tier: 'cache' };
        if (!isTauriEnvironment()) return { url: cachedUrl, source: 'cache', quality: '', tier: 'cache' };
        // In Tauri: proxied URL hit — fall through to Rust probe path instead of handing dead googlevideo to <audio>.
      }
    }

    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');

        // Direct-source tracks (yt_ ids, links) bypass the tiered engine.
        // resolveStreamUrl logs and swallows its own errors, so a miss here
        // is recorded as no-match; its warning is already in the log.
        const sourceUrl = allowed('direct') ? deriveSourceUrl(track) : null;
        if (sourceUrl) {
          startTier('direct');
          const resolved = await resolveYouTubeWithBrowserFallback(sourceUrl, streamSong(track));
          if (resolved?.streamUrl) {
            return { url: resolved.streamUrl, source: 'direct', quality: '', tier: 'direct' };
          }
          pushAttempt({ tier: 'direct', result: 'no-match' });
        }

        const isSoundCloudTrack = (track.sourceTrackId || track.id)?.startsWith('sc_');
        const queryTitle = track.originalTitle || track.t;
        const queryArtist = track.originalArtist || track.a;
        const queryAlbum = track.originalAlbum || track.album;
        const trackIdParam = streamId ?? null;

        if (isSoundCloudTrack && allowed('soundcloud')) {
          startTier('soundcloud');
          try {
            const scUrl = await invoke<string | null>('resolve_soundcloud_stream', {
              title: queryTitle,
              artist: queryArtist,
              trackId: trackIdParam,
            });
            if (scUrl) return { url: scUrl, source: 'soundcloud', quality: 'SC · Streaming', tier: 'soundcloud' };
            pushAttempt({ tier: 'soundcloud', result: 'no-match' });
          } catch (err) {
            pushAttempt({ tier: 'soundcloud', result: 'error', detail: describeAttemptError(err) });
          }
        }

        if (allowed('engine')) {
          startTier('engine');
          try {
            const detailed = await invoke<ResolvedStream | null>(
              'resolve_audio_stream_detailed',
              {
                title: queryTitle,
                artist: queryArtist,
                album: queryAlbum || null,
                durationSec: track.durationSec ?? null,
                trackId: trackIdParam,
              }
            );
            if (detailed?.url) return { ...detailed, tier: 'engine' };
            pushAttempt({ tier: 'engine', result: 'no-match' });
          } catch (err) {
            pushAttempt({ tier: 'engine', result: 'error', detail: describeAttemptError(err) });
          }
        }

        if (!isSoundCloudTrack && allowed('soundcloud')) {
          startTier('soundcloud');
          try {
            const scUrl = await invoke<string | null>('resolve_soundcloud_stream', {
              title: queryTitle,
              artist: queryArtist,
              trackId: trackIdParam,
            });
            if (scUrl) return { url: scUrl, source: 'soundcloud', quality: 'SC · Streaming', tier: 'soundcloud' };
            pushAttempt({ tier: 'soundcloud', result: 'no-match' });
          } catch (err) {
            pushAttempt({ tier: 'soundcloud', result: 'error', detail: describeAttemptError(err) });
          }
        }
      } catch (err) {
        log.warn('resolveAudioStreamDetailed: Tauri path failed', err);
      }
    }

    // Preview fallback (labeled): 30s iTunes/Deezer sample when nothing
    // full-length resolved. Proxied server-side for guaranteed CORS.
    if (allowed('preview')) {
      startTier('preview');
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const preview = await invoke<string | null>('resolve_preview_url', {
          title: track.t,
          artist: track.a,
          durationSec: track.durationSec ?? null,
        });
        if (preview) return { url: preview, source: 'preview', quality: 'Preview · 30s', tier: 'preview' };
        pushAttempt({ tier: 'preview', result: 'no-match' });
      } catch (err) {
        // Outside Tauri there is no backend to ask, so that is not a failure.
        if (isTauriEnvironment()) {
          pushAttempt({ tier: 'preview', result: 'error', detail: describeAttemptError(err) });
        }
      }
    }

    // Web fallback — tier unknown
    if (allowed('web')) {
      startTier('web');
      try {
        const webUrl = await AudioResolverService.resolveAudioUrl(track);
        if (webUrl) return { url: webUrl, source: 'other', quality: '', tier: 'web' };
        pushAttempt({ tier: 'web', result: 'no-match' });
      } catch (err) {
        pushAttempt({ tier: 'web', result: 'error', detail: describeAttemptError(err) });
      }
    }
    return null;
  }

/**
 * Drop every cached resolution of `track` on both sides after the audio
 * element failed to play it: the client URL/blob cache and, in Tauri, the
 * Rust hot cache, SQLite row and progressive file (`evict_stream_cache`).
 * Without the Rust half, a re-resolve got the same dead URL back from the
 * hot cache, which is served without a probe.
 */
export async function evictStreamCache(track: Track): Promise<void> {
    const streamId = trackStreamId(track) ?? undefined;
    try {
      AudioCacheService.evictDeadUrl(track.t, track.a, streamId, track.coverUrl);
    } catch (err) {
      log.debug('evictStreamCache: client cache eviction failed', err);
    }
    if (!isTauriEnvironment()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('evict_stream_cache', {
        title: track.originalTitle || track.t,
        artist: track.originalArtist || track.a,
        trackId: streamId ?? null,
      });
    } catch (err) {
      log.warn('evictStreamCache: backend eviction failed', err);
    }
  }

export function prefetchAudioStream(track: Track): void {
    if (!isTauriEnvironment()) return;
    // Skip if already cached client-side
    // Perf F2: prefetch warms the SAME key the resolver reads.
    const streamId = trackStreamId(track);
    if (AudioCacheService.getCachedUrl(track.t, track.a, streamId ?? undefined, track.coverUrl)) return;
    import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke('prefetch_audio_stream', {
        title: track.t,
        artist: track.a,
        trackId: streamId,
        album: track.album || null,
        durationSec: track.durationSec ?? null,
      }).catch(() => { /* fire-and-forget */ });
    });
  }

export function fetchLyrics(track: Track): Promise<LyricsResult> {
  const scope = accountQueryKey(getStoredAuthUserId() ?? 'local', 'lyrics', 'track');
  if (track.isUserEdited || [track.id, track.audioUrl].some(ref => ref && (/^(local_|file:|blob:|sub_)/.test(ref) || looksLikeLocalFile(ref)))) {
    return fetchTransientQuery(scope, () => loadLyrics(track));
  }
  return queryClient.fetchQuery({
    queryKey: [...scope, track.id, track.t, track.a, track.durationSec],
    queryFn: () => loadLyrics(track),
    staleTime: ({ state }) => state.data?.instrumental || state.data?.plainLyrics || state.data?.syncedLyrics?.length ? 5 * 60_000 : 0,
  });
}

async function loadLyrics(track: Track): Promise<LyricsResult> {
    if (isTauriEnvironment()) {
      log.debug('fetchLyrics: Tauri path', { title: track.t, artist: track.a });
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const videoId = track.id && track.id.startsWith('yt_') ? track.id.replace(/^yt_/, '') : undefined;
        const res = await invoke<LyricsResult>('fetch_lyrics', {
          title: track.t,
          artist: track.a,
          durationSec: track.durationSec,
          videoId: videoId,
        });
        // Sonora-parity: Spotify syllable lyrics win for Premium tracks when
        // the generic chain came back empty (spclient color-lyrics).
        const empty = !res.plainLyrics && !(res.syncedLyrics && res.syncedLyrics.length);
        if (empty && track.id?.startsWith('sp_')) {
          try {
            const sp = await invoke<LyricsResult | null>('spotify_sonora_lyrics', { trackId: track.id });
            if (sp && (sp.plainLyrics || (sp.syncedLyrics && sp.syncedLyrics.length))) return sp;
          } catch { /* fall through to web fallback */ }
        }
        return res;
      } catch (err) {
        log.warn('Tauri fetch_lyrics failed, falling back to Web API:', err);
      }
    }
    log.debug('fetchLyrics: web fallback', { title: track.t, artist: track.a });
    return await LyricsPlugin.fetchLyrics(track.t, track.a, track.durationSec);
  }

// Perf F1: single image pipeline — this module-level cache is retired in
// favour of imageService (canonical keys, shared in-flight, bounded LRU).
// Kept as a delegating export so existing callers don't change behavior.
export async function fetchImageBase64(url: string): Promise<string | null> {
  if (!url) return null;
  try {
    const { fetchImage } = await import('../../services/image/imageService');
    return await fetchImage(url);
  } catch (err) {
    log.warn('fetchImageBase64 error:', err);
    return null;
  }
}

export async function resolveSpotifyWebTrack(trackId: string): Promise<Track | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<Track | null>('resolve_spotify_web_track', { trackId });
      } catch (err) {
        log.warn('Tauri resolve_spotify_web_track error:', err);
      }
    }
    return null;
  }

export async function resolveTracksIdentities(tracks: RawTrackInput[]): Promise<CanonicalTrackEntity[]> {
    if (isTauriEnvironment() && tracks.length > 0) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<CanonicalTrackEntity[]>('resolve_tracks_identities', { tracks });
      } catch (err) {
        log.warn('Tauri resolve_tracks_identities error:', err);
      }
    }
    // Web fallback: construct standard format
    return tracks.map((tr) => ({
      id: tr.id,
      title: tr.title,
      artist: tr.artist,
      canonical_title: tr.title,
      canonical_artist: tr.artist,
      artist_confidence: 0.85,
      confidence: 'medium',
      artist_source: 'verified_platform',
      original_title: tr.title,
      original_artist: tr.artist,
      album: tr.album,
      cover_url: tr.cover_url,
      audio_url: tr.audio_url,
      duration_sec: tr.duration_sec,
      source_platform: tr.source_platform
    }));
  }

export async function resolveTrackMetadata(rawTitle: string, rawUploader: string): Promise<any | null> {
    if (isTauriEnvironment()) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke('resolve_track_metadata', { rawTitle, rawUploader });
      } catch (err) {
        log.warn('Tauri resolve_track_metadata error:', err);
      }
    }
    return null;
  }
