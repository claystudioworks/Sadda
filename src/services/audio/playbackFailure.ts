/**
 * Play-time failure taxonomy and recovery plan.
 *
 * The resolver (`resolveAudioStreamOutcome`) covers failures *before* a URL
 * exists. This module covers failures *after* one resolved: the audio
 * element rejected it, could not decode it, or stalled on it. See
 * docs/PLAYBACK_FAILURES.md for the full table (detection signal,
 * user-visible behaviour, recovery) of every class.
 *
 * Pure functions only, so each class has a unit test.
 */
import type { ResolvedStream, StreamTier } from '../../utils/backend/audio';
export const MEDIA_ERR_NETWORK = 2;
export const MEDIA_ERR_DECODE = 3;
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/**
 * Why a resolved stream failed in the audio element.
 * - `url-rejected`: the server refused the URL (expired signature, stale PO
 *   token, rotated SoundCloud client id, 403/404). Chromium reports an HTTP
 *   error on open as `MEDIA_ERR_SRC_NOT_SUPPORTED` ("Format error").
 * - `network`: the connection failed (`MEDIA_ERR_NETWORK`, or no MediaError).
 * - `codec`: the data arrived but could not be decoded or demuxed.
 * - `cache`: the failing source was a cached URL or file: stale or corrupt.
 * - `stall`: no `playing` within the buffering watchdog (data stopped).
 */
export type PlayFailureClass = 'url-rejected' | 'network' | 'codec' | 'cache' | 'stall';

/** The stream that was playing when the failure happened. */
export type ActiveStream = Pick<ResolvedStream, 'source' | 'tier'>;

export interface MediaFailureInput {
  /** `MediaError.code`, or null for a synthetic error / no MediaError. */
  code: number | null;
  /** `MediaError.message` (Chromium puts the pipeline status here). */
  message?: string | null;
  /** The stream that failed, when known. */
  stream?: ActiveStream | null;
  /** True when the buffering watchdog raised the failure. */
  stalled?: boolean;
}

const DECODER_MESSAGE = /decode|no_supported_streams|demuxer_error_detected|codec|pipeline_error_read|chunk_demuxer/i;

function isCachedStream(stream: ActiveStream | null | undefined): boolean {
  if (!stream) return false;
  return stream.tier === 'cache' || stream.source === 'cache' || stream.source === 'progressive';
}

export function classifyMediaFailure(input: MediaFailureInput): PlayFailureClass {
  if (input.stalled) return 'stall';
  // A cached URL or file is suspect first, whatever the symptom: evicting
  // it and resolving fresh fixes stale URLs and corrupt files alike.
  if (isCachedStream(input.stream)) return 'cache';
  const message = input.message ?? '';
  if (input.code === MEDIA_ERR_DECODE || DECODER_MESSAGE.test(message)) return 'codec';
  if (input.code === MEDIA_ERR_SRC_NOT_SUPPORTED) return 'url-rejected';
  return 'network';
}

/**
 * Tiers that serve the same upstream. `direct` (exact YouTube video) and
 * `engine` (YouTube Music match, yt-dlp, Hi-Fi) mostly hand back the same
 * googlevideo stream, so a failure of one excludes both.
 */
export function tierFamily(tier: ResolvedStream['tier'] | null | undefined): StreamTier[] {
  switch (tier) {
    case 'direct':
    case 'engine':
      return ['direct', 'engine'];
    case 'soundcloud':
      return ['soundcloud'];
    case 'preview':
      return ['preview'];
    case 'web':
      return ['web'];
    default:
      // local / cache / unknown: nothing to exclude, refresh instead.
      return [];
  }
}

const ALL_TIERS: readonly StreamTier[] = ['direct', 'soundcloud', 'engine', 'preview', 'web'];

/** Recovery attempts per track before the player gives up on it. */
export const MAX_RECOVERY_ATTEMPTS = 3;

export type RecoveryStep =
  /** Evict caches and resolve the same chain again (fresh URL / token). */
  | { action: 'refresh'; excludeTiers: StreamTier[] }
  /** Evict caches and resolve without the tier(s) that failed. */
  | { action: 'fallback'; excludeTiers: StreamTier[] }
  /** Nothing left to try: show the error / skip. */
  | { action: 'give-up'; excludeTiers: StreamTier[] };

export interface RecoveryInput {
  failure: PlayFailureClass;
  /** Recovery attempts already made for this track (0 on first failure). */
  attempt: number;
  /** The stream that failed. */
  stream?: ActiveStream | null;
  /** Tiers already excluded for this track. */
  excluded?: readonly StreamTier[];
}

/**
 * Decide the next recovery step.
 *
 * First failure: refresh (evict + re-resolve), because most failures after
 * a resolve are an expired URL, a stale token or a stale cache entry, and
 * the same source works again with a fresh URL. A codec failure skips the
 * refresh: the same source would hand back the same encoding.
 *
 * Later failures: fall back, excluding the failing tier's family, so the
 * chain moves on (YouTube, then SoundCloud, then the 30s preview, then web).
 * Give up after `MAX_RECOVERY_ATTEMPTS` or when every tier is excluded.
 */
export function planRecovery(input: RecoveryInput): RecoveryStep {
  const excluded = new Set<StreamTier>(input.excluded ?? []);
  if (input.attempt >= MAX_RECOVERY_ATTEMPTS) {
    return { action: 'give-up', excludeTiers: [...excluded] };
  }
  const family = tierFamily(input.stream?.tier);
  const refreshFirst = input.attempt === 0 && input.failure !== 'codec';
  if (refreshFirst || family.length === 0) {
    return { action: 'refresh', excludeTiers: [...excluded] };
  }
  family.forEach((t) => excluded.add(t));
  if (ALL_TIERS.every((t) => excluded.has(t))) {
    return { action: 'give-up', excludeTiers: [...excluded] };
  }
  return { action: 'fallback', excludeTiers: [...excluded] };
}
