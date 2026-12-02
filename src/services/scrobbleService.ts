/** Multi-service scrobbling fan-out (Sonora parity: Last.fm + Libre.fm +
 * ListenBrainz + Maloja simultaneously, per-service on/off).
 *
 * Last.fm keeps its existing dedicated flow (lastfmService). This module adds
 * the other three Sonora services, each reading its own localStorage-bound
 * credentials. All calls are fire-and-forget and isolated: one service being
 * down never costs the others their play (Sonora `Scrobbling` per-row `sent`
 * isolation, adapted to Sadda's frontend fan-out).
 */
import { createLogger } from '../utils/logger';
import { isTauriEnvironment, TauriBackendService } from '../utils/tauriBackend';
import {
  enqueuePendingScrobble,
  type PendingScrobble,
  type ScrobbleServiceId,
  type SendOutcome,
} from './pendingScrobbles';

const log = createLogger('ScrobbleService');

export interface ScrobbleTrackInfo {
  title: string;
  artist: string;
  album?: string | null;
  durationMs: number;
}

const LS = {
  librefm: 'sadda_scrobble_librefm',
  lb: 'sadda_scrobble_lb',
  maloja: 'sadda_scrobble_maloja',
} as const;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeJson(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* noop */
  }
}

export interface LibrefmAccount { username: string | null; enabled: boolean }
export interface LbAccount { server: string; token: string; username: string; enabled: boolean }
export interface MalojaAccount { server: string; key: string; enabled: boolean }

export const getLibrefmAccount = (): LibrefmAccount | null => readJson<LibrefmAccount>(LS.librefm);
export const getLbAccount = (): LbAccount | null => readJson<LbAccount>(LS.lb);
export const getMalojaAccount = (): MalojaAccount | null => readJson<MalojaAccount>(LS.maloja);

// ---------------------------------------------------------------------------
// Libre.fm secrets (apiKey / apiSecret / sessionKey) live in the OS keychain
// via the secure_store-backed app settings — never in localStorage. The
// localStorage JSON only carries non-secret metadata (username, enabled).
// ---------------------------------------------------------------------------
const LIBREFM_SECRET_KEYS = ['librefm_api_key', 'librefm_api_secret', 'librefm_session_key'] as const;

async function readSecureLibrefm(): Promise<{ apiKey: string; apiSecret: string; sessionKey: string }> {
  const [apiKey, apiSecret, sessionKey] = await Promise.all(
    LIBREFM_SECRET_KEYS.map((k) => TauriBackendService.getAppSetting(k))
  );
  return {
    apiKey: apiKey || '',
    apiSecret: apiSecret || '',
    sessionKey: sessionKey || '',
  };
}

/** Persist Libre.fm credentials in the secure store (keychain-first). */
export async function saveLibrefmCredentials(apiKey: string, apiSecret: string, sessionKey: string): Promise<void> {
  await Promise.all([
    TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[0], apiKey),
    TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[1], apiSecret),
    TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[2], sessionKey),
  ]);
}

/** Delete Libre.fm credentials from the secure store (sign-out). */
export async function clearLibrefmCredentials(): Promise<void> {
  await Promise.all(LIBREFM_SECRET_KEYS.map((k) => TauriBackendService.deleteAppSetting(k)));
}

/**
 * One-time migration for accounts saved before the secure-store move:
 * moves any apiKey/apiSecret/sessionKey still inside the localStorage JSON
 * into the keyring-backed settings and strips them from the JSON.
 */
export async function migrateLibrefmCredentials(): Promise<void> {
  try {
    const legacy = readJson<{
      apiKey?: string;
      apiSecret?: string;
      sessionKey?: string;
      username?: string | null;
      enabled?: boolean;
    }>(LS.librefm);
    if (!legacy) return;
    const hasSecrets = legacy.apiKey || legacy.apiSecret || legacy.sessionKey;
    if (!hasSecrets) return;

    const current = await readSecureLibrefm();
    // Only write keys that aren't already present in the secure store, so a
    // newer (rotated) secret can never be overwritten by a stale mirror.
    await Promise.all([
      !current.apiKey && legacy.apiKey
        ? TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[0], legacy.apiKey)
        : Promise.resolve(),
      !current.apiSecret && legacy.apiSecret
        ? TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[1], legacy.apiSecret)
        : Promise.resolve(),
      !current.sessionKey && legacy.sessionKey
        ? TauriBackendService.saveAppSetting(LIBREFM_SECRET_KEYS[2], legacy.sessionKey)
        : Promise.resolve(),
    ]);
    writeJson(LS.librefm, { username: legacy.username ?? null, enabled: Boolean(legacy.enabled) });
  } catch {
    /* noop — retried on the next scrobble */
  }
}

/** Resolve Libre.fm credentials from the secure store (migrating old saves). */
export async function getLibrefmCredentials(): Promise<{ apiKey: string; apiSecret: string; sessionKey: string }> {
  await migrateLibrefmCredentials().catch((err) => log.warn('Migrating Libre.fm credentials to the secure store failed', err));
  return readSecureLibrefm();
}

async function invokeCmd<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/**
 * Classify a failed backend scrobble command for the pending queue.
 * Network trouble, HTTP 429 and 5xx are worth retrying; an explicit refusal
 * (HTTP 4xx, a server-reported error) would fail the same way again.
 */
export function classifyScrobbleCommandError(err: unknown): SendOutcome {
  const msg = String((err as { message?: unknown } | null)?.message ?? err ?? '');
  const status = msg.match(/\((\d{3})\b[^)]*\)/);
  if (status) {
    const code = Number(status[1]);
    return code === 429 || code >= 500 ? 'retry' : 'drop';
  }
  if (/cannot reach|cannot read answer|timed? ?out|error sending request|connect|dns|network/i.test(msg)) return 'retry';
  if (/refused/i.test(msg)) return 'drop';
  return 'retry';
}

type ExtraService = Exclude<ScrobbleServiceId, 'lastfm'>;

/**
 * One scrobble to one extra service. Resolves to `null` when the service is
 * not linked or is switched off (nothing to send, nothing to queue).
 */
export async function sendExtraScrobble(
  service: ExtraService,
  track: ScrobbleTrackInfo,
  startTimestampSec: number,
): Promise<SendOutcome | null> {
  if (!isTauriEnvironment()) return null;
  const ts = Math.floor(startTimestampSec);
  const durSecs = Math.max(1, Math.round(track.durationMs / 1000));
  try {
    if (service === 'librefm') {
      // GNU FM single form; same earned rule as Last.fm upstream.
      const a = getLibrefmAccount();
      if (!a?.enabled) return null;
      const sec = await getLibrefmCredentials();
      if (!sec.sessionKey) return null;
      const ok = await invokeCmd<boolean>('scrobble_librefm_track', {
        title: track.title, artist: track.artist, album: track.album || null,
        timestamp: ts, apiKey: sec.apiKey, apiSecret: sec.apiSecret, sessionKey: sec.sessionKey,
      });
      // Non-2xx without detail: retry (bounded by the queue's age/attempt caps).
      return ok ? 'ok' : 'retry';
    }
    if (service === 'listenbrainz') {
      // `single` listen with start timestamp.
      const a = getLbAccount();
      if (!a?.enabled || !a.token) return null;
      await invokeCmd<boolean>('submit_listenbrainz', {
        server: a.server, token: a.token, artist: track.artist, title: track.title,
        album: track.album || null, durationMs: track.durationMs,
        listenedAt: ts, listenType: 'single',
      });
      return 'ok';
    }
    // Maloja: one finished listen per request; no now-playing concept.
    const a = getMalojaAccount();
    if (!a?.enabled || !a.server || !a.key) return null;
    await invokeCmd<boolean>('scrobble_maloja', {
      server: a.server, key: a.key, artist: track.artist, title: track.title,
      album: track.album || null, durationSecs: durSecs, timestamp: ts,
    });
    return 'ok';
  } catch (e) {
    const outcome = classifyScrobbleCommandError(e);
    log.warn(`${service} scrobble failed`, { outcome, error: e });
    return outcome;
  }
}

const EXTRA_SERVICES: readonly ExtraService[] = ['librefm', 'listenbrainz', 'maloja'];

/**
 * Earned-play submission to every linked + enabled extra service. Each
 * service is isolated; a transient failure is queued for retry
 * (pendingScrobbles.ts) instead of being lost.
 */
export async function fireExtraScrobbles(track: ScrobbleTrackInfo, startTimestampSec: number): Promise<void> {
  if (!isTauriEnvironment()) return;
  for (const service of EXTRA_SERVICES) {
    sendExtraScrobble(service, track, startTimestampSec)
      .then((outcome) => {
        if (outcome === 'ok') log.info(`Scrobbled to ${service}`, { title: track.title });
        else if (outcome === 'retry') enqueuePendingScrobble(service, track, startTimestampSec);
      })
      .catch((e) => log.warn(`${service} scrobble failed`, e));
  }
}

/**
 * Sender for queued scrobbles. Last.fm goes through its own client; a
 * service that was unlinked or switched off since queueing is dropped.
 */
export async function sendPendingScrobble(entry: PendingScrobble): Promise<SendOutcome> {
  const track: ScrobbleTrackInfo = { ...entry.track, durationMs: entry.track.durationMs };
  if (entry.service === 'lastfm') {
    const { getStoredLfmSession, scrobbleLastfmTrackOutcome } = await import('./lastfmService');
    const session = getStoredLfmSession();
    if (!session) return 'drop';
    return scrobbleLastfmTrackOutcome(session, track, entry.timestamp);
  }
  return (await sendExtraScrobble(entry.service, track, entry.timestamp)) ?? 'drop';
}

/** Now-playing reports (ListenBrainz `playing_now`, Libre.fm updateNowPlaying). */
export async function updateExtraNowPlaying(track: ScrobbleTrackInfo): Promise<void> {
  if (!isTauriEnvironment()) return;
  const durSecs = Math.max(1, Math.round(track.durationMs / 1000));
  try {
    const a = getLibrefmAccount();
    if (a?.enabled) {
      const sec = await getLibrefmCredentials();
      if (sec.sessionKey) {
        invokeCmd<boolean>('librefm_now_playing', {
          title: track.title, artist: track.artist, album: track.album || null,
          durationSecs: durSecs, apiKey: sec.apiKey, apiSecret: sec.apiSecret, sessionKey: sec.sessionKey,
        }).catch((err) => log.debug('Libre.fm now-playing failed', err));
      }
    }
  } catch { /* noop */ }
  try {
    const a = getLbAccount();
    if (a?.enabled && a.token) {
      invokeCmd<boolean>('submit_listenbrainz', {
        server: a.server, token: a.token, artist: track.artist, title: track.title,
        album: track.album || null, durationMs: track.durationMs,
        listenedAt: null, listenType: 'playing_now',
      }).catch((err) => log.debug('ListenBrainz now-playing failed', err));
    }
  } catch { /* noop */ }
}

// --- Libre.fm browser auth handshake (mirrors Last.fm UX) ---
export async function librefmGetToken(apiKey: string): Promise<string> {
  return invokeCmd<string>('librefm_get_token', { apiKey });
}
export async function librefmAuthUrl(apiKey: string, token: string): Promise<string> {
  return invokeCmd<string>('librefm_auth_url', { apiKey, token });
}
export async function librefmGetSession(apiKey: string, apiSecret: string, token: string): Promise<{ session_key: string; username: string }> {
  return invokeCmd<{ session_key: string; username: string }>('librefm_get_session', { apiKey, apiSecret, token });
}
export async function validateLb(server: string, token: string): Promise<{ valid: boolean; user?: string; error?: string }> {
  return invokeCmd('validate_listenbrainz', { server, token });
}
export async function testMaloja(server: string, key: string): Promise<boolean> {
  return invokeCmd<boolean>('test_maloja', { server, key });
}

/**
 * Sole entry point for Subsonic `played()` reporting. PlayerContext and all
 * other callers must use this — never `invoke('subsonic_scrobble')` directly.
 */
export function reportSubsonicScrobble(trackId: string): void {
  if (!isTauriEnvironment()) return;
  const sid = (trackId || '').trim();
  if (!sid.startsWith('sub_')) return;
  invokeCmd('subsonic_scrobble', { trackId: sid }).catch((e) =>
    log.warn('Subsonic scrobble failed', e)
  );
}
