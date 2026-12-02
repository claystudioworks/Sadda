/**
 * Remote per-source kill switches — a small take on the remote-config flags
 * Spotify's client reads at startup (`sp://abba/v1/flags`, ~240 `enable*`
 * flags). Sadda already has an all-or-nothing kill switch in
 * `app_config.is_killswitch_active`; this adds `app_config.disabled_sources`
 * so one broken stream source (say YouTube changes its API) can be switched
 * off for every install without a release, while the rest keep working.
 *
 * - Values are stream tiers (see utils/backend/audio.ts `StreamTier`).
 * - The last known value is cached, so a flag still applies offline.
 * - Any failure (offline, older database without the column) keeps the last
 *   known value; it never disables anything by itself.
 */
import { createLogger } from '../utils/logger';
import { isCloudConfigured, supabase } from './supabaseClient';

const log = createLogger('RemoteFlags');

export const REMOTE_FLAGS_CACHE_KEY = 'sadda_remote_flags_v1';
export const REMOTE_SOURCE_IDS = ['direct', 'soundcloud', 'engine', 'preview', 'web'] as const;
export type RemoteSourceId = (typeof REMOTE_SOURCE_IDS)[number];
const REFRESH_MS = 30 * 60 * 1000;

let disabled = new Set<RemoteSourceId>(readCache());
let timer: ReturnType<typeof setInterval> | null = null;

/** Keep only known source ids (case-insensitive); anything else is ignored. */
export function parseDisabledSources(raw: unknown): RemoteSourceId[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set<string>(REMOTE_SOURCE_IDS);
  const out = new Set<RemoteSourceId>();
  for (const v of raw) {
    const id = String(v ?? '').trim().toLowerCase();
    if (known.has(id)) out.add(id as RemoteSourceId);
  }
  return [...out];
}

function readCache(): RemoteSourceId[] {
  try {
    const raw = localStorage.getItem(REMOTE_FLAGS_CACHE_KEY);
    return raw ? parseDisabledSources(JSON.parse(raw)?.disabledSources) : [];
  } catch {
    return [];
  }
}

function writeCache(list: RemoteSourceId[]): void {
  try {
    localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ disabledSources: list, fetchedAt: Date.now() }));
  } catch {
    /* storage unavailable */
  }
}

/** True when the server has switched this stream source off. */
export function isStreamSourceDisabled(source: string): boolean {
  return disabled.has(source as RemoteSourceId);
}

export function getDisabledSources(): RemoteSourceId[] {
  return [...disabled];
}

/** Apply a server value (exported for tests and for refresh). */
export function applyDisabledSources(raw: unknown): RemoteSourceId[] {
  const next = parseDisabledSources(raw);
  const changed = next.length !== disabled.size || next.some((s) => !disabled.has(s));
  disabled = new Set(next);
  writeCache(next);
  if (changed) log.info('Remote source flags updated', { disabledSources: next });
  return next;
}

/** Fetch the latest flags; keeps the last known value on any failure. */
export async function refreshRemoteFlags(): Promise<void> {
  if (!isCloudConfigured()) return;
  try {
    const { data, error } = await supabase
      .from('app_config')
      .select('disabled_sources')
      .eq('id', 'global')
      .maybeSingle();
    if (error) {
      log.debug('Remote flags unavailable; keeping last known', error);
      return;
    }
    applyDisabledSources((data as { disabled_sources?: unknown } | null)?.disabled_sources ?? []);
  } catch (err) {
    log.debug('Remote flags fetch failed; keeping last known', err);
  }
}

/** Fetch now and every 30 minutes. Safe to call more than once. */
export function startRemoteFlagSync(): void {
  if (timer) return;
  void refreshRemoteFlags();
  timer = setInterval(() => void refreshRemoteFlags(), REFRESH_MS);
}

/** Test-only reset. */
export function resetRemoteFlagsForTests(): void {
  disabled = new Set();
  if (timer) clearInterval(timer);
  timer = null;
}
