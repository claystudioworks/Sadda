/**
 * Play Events — spec §2
 * Granular event logging: the most important table in the whole app.
 * Dual-write strategy:
 *  1. Tauri SQLite (offline-first, local_user) via Rust commands
 *  2. Supabase `play_events` (cross-device sync when authenticated)
 *  3. localStorage `sadda_play_events_v1` kept as fallback / migration source
 */

import { Track } from '../../types';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { createLogger } from '../../utils/logger';
import { supabase } from '../supabaseClient';
import { getSessionUser } from '../saddaCloud';
import { extractRealArtistAndTitle, looksLikePlatformId } from '../../utils/artistFilter';
import { signalWeight } from './signalWeight';

const log = createLogger('PlayEvents');

export interface PlayEventInput {
  userId?: string; // defaults to local_user in SQLite; auth uid in Supabase
  track: Track;
  source?: string; // youtube|spotify|soundcloud|bandcamp|local
  msPlayed: number;
  trackDurationMs: number;
  contextType?: string; // playlist|album|artist|radio|search|queue
  contextId?: string;
  device?: string;
  shuffle?: boolean;
  repeatMode?: string;
  liked?: boolean;
  addedToPlaylist?: boolean;
  followed?: boolean;
}

export interface StoredPlayEvent {
  id: string;
  user_id: string;
  track_id: string;
  track_title: string;
  artist_name: string;
  album_id?: string;
  source: string;
  started_at: string;
  ms_played: number;
  track_duration_ms: number;
  completion_pct: number;
  skipped: boolean;
  liked: boolean;
  context_type?: string;
  context_id?: string;
  device?: string;
  shuffle: boolean;
  repeat_mode?: string;
}

import { getPlayEventsStorageKey, getStoredAuthUserId } from '../../utils/playlistStorage';
import { accountQueryKey, queryClient } from '../queryClient';
import { queryOptions } from '@tanstack/react-query';

const LEGACY_KEY = 'sadda_play_events_v1';

/** Account id used for local history: the signed-in user, else the shared logged-out bucket. */
function resolveLocalUserId(explicit?: string): string {
  const id = (explicit ?? getStoredAuthUserId() ?? '').toString().trim();
  return id !== '' ? id : 'local_user';
}

/** localStorage key for this account's granular play-event log. */
function resolveLegacyKey(explicitUserId?: string): string {
  return getPlayEventsStorageKey(resolveLocalUserId(explicitUserId));
}

/** One-time move of the global log into the owner's scoped store. */
function migrateLegacyLogOnce(scopedKey: string): void {
  try {
    if (scopedKey === LEGACY_KEY) return;
    if (localStorage.getItem(scopedKey) !== null) return;
    const legacyRaw = localStorage.getItem(LEGACY_KEY);
    if (!legacyRaw) return;
    localStorage.setItem(scopedKey, legacyRaw);
  } catch { /* best-effort */ }
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch { /* best-effort */ }
}

function genId(): string {
  try { return crypto.randomUUID(); } catch { return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`; }
}

function toStored(input: PlayEventInput, startedAt: Date): StoredPlayEvent {
  const { artist, title } = extractRealArtistAndTitle(input.track.a, input.track.t);
  const pct = input.trackDurationMs > 0 ? input.msPlayed / input.trackDurationMs : 0;
  const skipped = input.msPlayed < 30_000 && pct < 0.5;
  return {
    id: genId(),
    user_id: resolveLocalUserId(input.userId),
    track_id: input.track.id || `${artist}:::${title}`.toLowerCase(),
    track_title: title,
    artist_name: artist,
    album_id: input.track.album,
    source: input.source || input.track.sourcePlatform || 'unknown',
    started_at: startedAt.toISOString(),
    ms_played: Math.max(0, Math.floor(input.msPlayed)),
    track_duration_ms: Math.max(0, Math.floor(input.trackDurationMs)),
    completion_pct: Math.min(1, Math.max(0, pct)),
    skipped,
    liked: !!input.liked,
    context_type: input.contextType,
    context_id: input.contextId,
    device: input.device,
    shuffle: !!input.shuffle,
    repeat_mode: input.repeatMode,
  };
}

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

function toRow(evt: StoredPlayEvent, userId: string) {
  // Map to Rust PlayEventRow / Supabase play_events row.
  return {
    id: evt.id,
    user_id: userId,
    track_id: evt.track_id,
    track_title: evt.track_title,
    artist_name: evt.artist_name,
    album_id: evt.album_id || null,
    source: evt.source,
    started_at: evt.started_at,
    ms_played: evt.ms_played,
    track_duration_ms: evt.track_duration_ms,
    completion_pct: evt.completion_pct,
    skipped: evt.skipped,
    liked: evt.liked,
    context_type: evt.context_type || null,
    context_id: evt.context_id || null,
    device: evt.device || null,
    shuffle: evt.shuffle,
    repeat_mode: evt.repeat_mode || null,
  };
}

// Perf F7: one invoke + one SQLite transaction for the whole batch
// (was one `log_play_event` invoke per event).
async function writeSQLiteBatch(events: StoredPlayEvent[]): Promise<void> {
  if (!isTauriEnvironment() || events.length === 0) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('log_play_events', {
      events: events.map((evt) => toRow(evt, evt.user_id)),
    });
  } catch (e) { log.debug('SQLite log_play_events failed', e); }
}

// Perf F7: one cached session + ONE multi-row insert for the whole batch
// (was one getUser + one single-row insert per event).
async function writeSupabaseBatch(events: StoredPlayEvent[]): Promise<void> {
  if (!supabase || events.length === 0) return;
  try {
    const user = await getSessionUser();
    if (!user) return;
    const rows = events.map((evt) => toRow(evt, user.id));
    const { error } = await supabase.from('play_events').insert(rows);
    if (error) log.debug('Supabase play_events batch insert failed', error);
  } catch (e) { log.debug('Supabase batch write failed', e); }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// Buffered/debounced persistence: track changes every ≤30s while playing,
// so writing localStorage + SQLite + Supabase per event (3 stores × N writes)
// burned CPU/IO on every transition. Events are appended to a buffer and
// flushed once per 5s (or immediately when the buffer reaches 10, or on
// page-hide/beforeunload so nothing is lost on quit).
const PENDING_EVENTS: StoredPlayEvent[] = [];
const FLUSH_INTERVAL_MS = 5_000;
const FLUSH_BATCH_MAX = 10;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

function writeLegacyBatch(events: StoredPlayEvent[]): void {
  if (events.length === 0) return;
  try {
    const scopedKey = getPlayEventsStorageKey(events[0].user_id);
    migrateLegacyLogOnce(scopedKey);
    const raw = localStorage.getItem(scopedKey);
    const arr: StoredPlayEvent[] = raw ? JSON.parse(raw) : [];
    localStorage.setItem(scopedKey, JSON.stringify([...events, ...arr].slice(0, 500)));
  } catch (e) { log.debug('legacy batch write failed', e); }
}

async function flushPendingEvents(): Promise<void> {
  if (flushing) return;
  if (PENDING_EVENTS.length === 0) return;
  flushing = true;
  const batch = PENDING_EVENTS.splice(0, PENDING_EVENTS.length);
  try {
    writeLegacyBatch(batch);
    await Promise.allSettled([
      writeSQLiteBatch(batch),
      writeSupabaseBatch(batch),
    ]);
    for (const id of new Set(batch.map(event => event.user_id))) {
      void queryClient.invalidateQueries({ queryKey: accountQueryKey(id, 'play-events') });
    }
  } finally {
    flushing = false;
    if (PENDING_EVENTS.length > 0) {
      // More events queued while flushing — schedule the next flush.
      if (flushTimer === null) {
        flushTimer = setTimeout(() => { flushTimer = null; void flushPendingEvents(); }, FLUSH_INTERVAL_MS);
      }
    }
  }
}

function enqueueFlush(): void {
  if (flushTimer === null && !flushing) {
    flushTimer = setTimeout(() => { flushTimer = null; void flushPendingEvents(); }, FLUSH_INTERVAL_MS);
  }
  if (PENDING_EVENTS.length >= FLUSH_BATCH_MAX) void flushPendingEvents();
}

// Best-effort flush on quit/hide so the debounce never loses a play.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const flushNow = () => { void flushPendingEvents(); };
  window.addEventListener('beforeunload', flushNow);
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNow();
  });
}

/**
 * Log a play event to all stores. Call this whenever a track qualifies as
 * listened (≥30s or 50% completion, or on explicit like/skip). The event is
 * returned immediately; stores are written by the debounced 5s buffer.
 */
export async function logPlayEvent(input: PlayEventInput): Promise<StoredPlayEvent> {
  const evt = toStored(input, new Date());
  // Skip logging play events for unresolved dummy tracks
  if (looksLikePlatformId(evt.track_title) && (!evt.artist_name || evt.artist_name === 'Unknown' || looksLikePlatformId(evt.artist_name))) {
    return evt;
  }
  // Compute weight for log visibility
  const w = signalWeight({
    msPlayed: evt.ms_played,
    durationMs: evt.track_duration_ms,
    skipped: evt.skipped,
    liked: evt.liked,
  });
  log.info(`[play_event] "${evt.track_title}" by "${evt.artist_name}" ${evt.ms_played}ms/${evt.track_duration_ms}ms pct=${evt.completion_pct.toFixed(2)} skipped=${evt.skipped} weight=${w.toFixed(2)}`);
  PENDING_EVENTS.push(evt);
  enqueueFlush();
  return evt;
}

/**
 * Retrieve recent play events (newest first). Tries SQLite first, then Supabase, then localStorage.
 */
export function playEventsQuery(account: string | null, days: number, limit: number) {
  const scopedUserId = resolveLocalUserId(account ?? '');
  return queryOptions({
    queryKey: accountQueryKey(scopedUserId, 'play-events', days, limit),
    queryFn: ({ signal }) => loadPlayEvents(scopedUserId, days, limit, signal),
    staleTime: 0,
    gcTime: 60_000,
  });
}

export function getPlayEvents(days = 90, limit = 200): Promise<StoredPlayEvent[]> {
  return queryClient.fetchQuery(playEventsQuery(resolveLocalUserId(), days, limit));
}

async function loadPlayEvents(scopedUserId: string, days: number, limit: number, signal: AbortSignal): Promise<StoredPlayEvent[]> {
  // 1) SQLite (filtered by the current account)
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const rows = await invoke<StoredPlayEvent[]>('get_play_events', { user_id: scopedUserId, days, limit });
      if (rows && rows.length > 0) return rows;
    } catch {}
  }
  // 2) Supabase (authenticated)
  if (supabase) {
    try {
      // Perf F7: cached session + explicit columns (was getUser + select('*')).
      const user = await getSessionUser();
      if (user?.id === scopedUserId) {
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        const { data, error } = await supabase
          .from('play_events')
          .select('id, user_id, track_id, track_title, artist_name, album_id, source, started_at, ms_played, track_duration_ms, completion_pct, skipped, liked, context_type, context_id, device, shuffle, repeat_mode')
          .eq('user_id', user.id)
          .gte('started_at', cutoff)
          .order('started_at', { ascending: false })
          .limit(limit).abortSignal(signal);
        if (!error && data && data.length > 0) return data as StoredPlayEvent[];
      }
    } catch {}
  }
  // 3) localStorage fallback (current account only)
  signal.throwIfAborted();
  try {
    const scopedKey = resolveLegacyKey(scopedUserId);
    migrateLegacyLogOnce(scopedKey);
    const raw = localStorage.getItem(scopedKey);
    if (!raw) return [];
    const arr = JSON.parse(raw) as StoredPlayEvent[];
    const cutoff = Date.now() - days * 86_400_000;
    return arr.filter(e => new Date(e.started_at).getTime() >= cutoff).slice(0, limit);
  } catch { return []; }
}
