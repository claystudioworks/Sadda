/**
 * Offline-safe scrobble queue — Sadda's take on Spotify's `PendingEvents`
 * service (spotify.pending_events.esperanto.proto.PendingEvents): an earned
 * play that could not be delivered is persisted and retried later instead of
 * being dropped on the floor.
 *
 * - Persisted in localStorage, capped at MAX_ENTRIES (oldest dropped first).
 * - Entries older than MAX_AGE_SEC are pruned: Last.fm (and the GNU FM /
 *   Libre.fm API) reject timestamps older than 14 days.
 * - Exponential backoff per entry; after a transient failure the rest of that
 *   service's entries wait for the next round so an offline service is not
 *   hammered.
 * - Senders classify each attempt: `ok` (remove), `retry` (back off), or
 *   `drop` (permanent rejection: remove, never retried).
 */
import { createLogger } from '../utils/logger';

const log = createLogger('PendingScrobbles');

export type ScrobbleServiceId = 'lastfm' | 'librefm' | 'listenbrainz' | 'maloja';
export type SendOutcome = 'ok' | 'retry' | 'drop';

export interface PendingTrackInfo {
  title: string;
  artist: string;
  album?: string | null;
  durationMs: number;
}

export interface PendingScrobble {
  id: string;
  service: ScrobbleServiceId;
  track: PendingTrackInfo;
  /** Play start, unix seconds (the scrobble timestamp). */
  timestamp: number;
  attempts: number;
  /** Epoch ms before which this entry is not retried. */
  nextAttemptAt: number;
}

export const PENDING_SCROBBLES_KEY = 'sadda_pending_scrobbles_v1';
export const MAX_ENTRIES = 500;
export const MAX_AGE_SEC = 14 * 24 * 60 * 60;
export const MAX_ATTEMPTS = 20;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

/** Delay before the next try after `attempts` failures (30 s doubling, max 1 h). */
export function backoffMs(attempts: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1));
}

function load(): PendingScrobble[] {
  try {
    const raw = localStorage.getItem(PENDING_SCROBBLES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PendingScrobble[]) : [];
  } catch {
    return [];
  }
}

function save(entries: PendingScrobble[]): void {
  try {
    if (entries.length === 0) localStorage.removeItem(PENDING_SCROBBLES_KEY);
    else localStorage.setItem(PENDING_SCROBBLES_KEY, JSON.stringify(entries));
  } catch (err) {
    log.warn('Could not persist pending scrobbles', err);
  }
  listeners.forEach((l) => l());
}

const listeners = new Set<() => void>();

export function getPendingScrobbles(): PendingScrobble[] {
  return load();
}

export function pendingScrobbleCount(): number {
  return load().length;
}

function isExpired(entry: PendingScrobble, nowMs: number): boolean {
  return nowMs / 1000 - entry.timestamp > MAX_AGE_SEC;
}

/** Store a scrobble that failed transiently. Duplicates are ignored. */
export function enqueuePendingScrobble(
  service: ScrobbleServiceId,
  track: PendingTrackInfo,
  timestamp: number,
  nowMs: number = Date.now(),
): void {
  const entries = load();
  const ts = Math.floor(timestamp);
  const dup = entries.some(
    (e) => e.service === service && e.timestamp === ts && e.track.title === track.title && e.track.artist === track.artist,
  );
  if (dup) return;
  entries.push({
    id: `${service}:${ts}:${Math.random().toString(36).slice(2, 8)}`,
    service,
    track: { title: track.title, artist: track.artist, album: track.album ?? null, durationMs: track.durationMs },
    timestamp: ts,
    attempts: 1,
    nextAttemptAt: nowMs + backoffMs(1),
  });
  // Oldest first; drop the oldest when over the cap.
  entries.sort((a, b) => a.timestamp - b.timestamp);
  while (entries.length > MAX_ENTRIES) entries.shift();
  save(entries);
  log.info('Queued scrobble for retry', { service, title: track.title, queued: entries.length });
}

export type PendingSender = (entry: PendingScrobble) => Promise<SendOutcome>;

export interface FlushResult {
  sent: number;
  dropped: number;
  remaining: number;
}

let flushing = false;

/**
 * Try every due entry once. Safe to call often (re-entrant calls are no-ops).
 * `force` ignores backoff (used when the network comes back).
 */
export async function flushPendingScrobbles(
  send: PendingSender,
  opts: { nowMs?: number; force?: boolean } = {},
): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, dropped: 0, remaining: 0 };
  if (flushing) {
    result.remaining = pendingScrobbleCount();
    return result;
  }
  flushing = true;
  try {
    const nowMs = opts.nowMs ?? Date.now();
    const initial = load();
    const keep: PendingScrobble[] = [];
    const resolved = new Set<string>();
    const blockedServices = new Set<ScrobbleServiceId>();

    for (const entry of initial) {
      if (isExpired(entry, nowMs) || entry.attempts >= MAX_ATTEMPTS) {
        result.dropped += 1;
        resolved.add(entry.id);
        continue;
      }
      const due = opts.force || entry.nextAttemptAt <= nowMs;
      if (!due || blockedServices.has(entry.service)) {
        keep.push(entry);
        continue;
      }
      let outcome: SendOutcome;
      try {
        outcome = await send(entry);
      } catch (err) {
        log.debug('Pending scrobble sender threw; will retry', err);
        outcome = 'retry';
      }
      if (outcome === 'ok') {
        result.sent += 1;
        resolved.add(entry.id);
      } else if (outcome === 'drop') {
        result.dropped += 1;
        resolved.add(entry.id);
      } else {
        const attempts = entry.attempts + 1;
        keep.push({ ...entry, attempts, nextAttemptAt: nowMs + backoffMs(attempts) });
        blockedServices.add(entry.service);
      }
    }

    // Merge with anything enqueued while we were sending.
    const keptIds = new Set(keep.map((e) => e.id));
    const initialIds = new Set(initial.map((e) => e.id));
    const added = load().filter((e) => !initialIds.has(e.id) && !keptIds.has(e.id) && !resolved.has(e.id));
    const next = [...keep, ...added].sort((a, b) => a.timestamp - b.timestamp);
    save(next);
    result.remaining = next.length;
    if (result.sent || result.dropped) {
      log.info('Flushed pending scrobbles', { ...result });
    }
    return result;
  } finally {
    flushing = false;
  }
}

/** Test-only: clear state between tests. */
export function resetPendingScrobblesForTests(): void {
  flushing = false;
  listeners.clear();
  try {
    localStorage.removeItem(PENDING_SCROBBLES_KEY);
  } catch {
    /* noop */
  }
}
