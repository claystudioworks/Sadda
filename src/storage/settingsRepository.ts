/**
 * settingsRepository.ts — the single repository for app settings, layered
 * over the two stores the app can persist to:
 *
 *   1. localStorage          — synchronous fast path (mirror)
 *   2. Tauri store (SQLite)  — durable source of truth on desktop
 *
 * Old call sites used `TauriBackendService.saveAppSetting(key, val)` which
 * wrote `sadda_setting_<key>` in localStorage and the RAW key in SQLite — two
 * different namespaces for one setting. This repository normalizes that:
 * canonical keys (see storageKeys.ts) are used in BOTH stores, and
 * `migrate()` cleans the historical `sadda_setting_*` entries once.
 *
 * Migration story (run once at boot from main.tsx):
 *   - `sadda_setting_<canonical>` localStorage rows → written under the
 *     canonical key, then the prefixed row is removed (SQLite rows are
 *     already stored under the raw key, so they are the preferred source).
 *   - Legacy outliers (`Sadda_user_profile_v1`, `catalog_backend_url`,
 *     `catalog_auth_token`) → canonical names via storageKeys.migrateLegacyKeys.
 */

import { migrateLegacyKeys, StorageKeys, StorageKey, scoped } from './storageKeys';
import { createLogger } from '../utils/logger';

const log = createLogger('SettingsRepo');

// ── Tauri store access (lazy imports keep web bundle lean) ────────────────
async function tauriGet(key: string): Promise<string | null> {
  try {
    const { isTauriEnvironment, TauriBackendService } = await import('../utils/tauriBackend');
    if (!isTauriEnvironment()) return null;
    return await TauriBackendService.getAppSetting(key);
  } catch {
    return null;
  }
}

async function tauriSet(key: string, value: string): Promise<void> {
  try {
    const { isTauriEnvironment, TauriBackendService } = await import('../utils/tauriBackend');
    if (!isTauriEnvironment()) return;
    await TauriBackendService.saveAppSetting(key, value);
  } catch (err) {
    log.warn('Tauri settings write failed', err);
  }
}

async function tauriRemove(key: string): Promise<void> {
  try {
    const { isTauriEnvironment, TauriBackendService } = await import('../utils/tauriBackend');
    if (!isTauriEnvironment()) return;
    await TauriBackendService.deleteAppSetting(key);
  } catch (err) {
    log.warn('Tauri settings delete failed', err);
  }
}

// ── The repository ──────────────────────────────────────────────────────────
export interface SettingsRepository {
  /** Read: localStorage (fast) → Tauri store. */
  get(key: StorageKey | string, userId?: string | null): Promise<string | null>;
  /** Write-through: localStorage + Tauri store. */
  set(key: StorageKey | string, value: string, userId?: string | null): Promise<void>;
  /** Remove from every store. */
  remove(key: StorageKey | string, userId?: string | null): Promise<void>;
  /** User-scoped helper: `<base>_<userId>`. */
  scoped: typeof scoped;
  /** One-time migration: legacy outliers + `sadda_setting_*` double prefixes. */
  migrate(): void;
}

export const settingsRepository: SettingsRepository = {
  async get(key, userId) {
    const k = userId ? scoped(key, userId) : key;
    try {
      const ls = localStorage.getItem(k);
      if (ls !== null) return ls;
      // Legacy prefixed mirror, read once here (never written again).
      const legacyMirror = localStorage.getItem(`sadda_setting_${k}`);
      if (legacyMirror !== null) return legacyMirror;
    } catch { /* noop */ }

    // 2. Tauri store — the durable source of truth on desktop.
    const stored = await tauriGet(k);
    if (stored !== null && stored !== undefined) {
      // Refresh the fast localStorage mirror.
      try { localStorage.setItem(k, stored); } catch { /* quota */ }
      return stored;
    }

    return null;
  },

  async set(key, value, userId) {
    const k = userId ? scoped(key, userId) : key;
    try {
      localStorage.setItem(k, value);
      // Remove any stale double-prefixed mirror so reads are unambiguous.
      localStorage.removeItem(`sadda_setting_${k}`);
    } catch { /* quota — Tauri store still receives it */ }
    await tauriSet(k, value);
  },

  async remove(key, userId) {
    const k = userId ? scoped(key, userId) : key;
    try { localStorage.removeItem(k); } catch { /* noop */ }
    try { localStorage.removeItem(`sadda_setting_${k}`); } catch { /* noop */ }
    await tauriRemove(k);
  },

  scoped,

  migrate() {
    // 1. Known outliers + `sadda_setting_*` double prefixes (storageKeys).
    migrateLegacyKeys();
    // 2. The classic single-prefix mirror (`sadda_setting_<canonical>`) rows
    //    that are NOT a double prefix: fold them into the canonical key one
    //    final time (SQLite rows under the raw key remain the source of
    //    truth on desktop and get preferred by get()).
    try {
      const prefix = 'sadda_setting_sadda_';
      const plainPrefix = 'sadda_setting_';
      const stale: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(plainPrefix) || k.startsWith(prefix)) continue;
        const canonical = k.slice(plainPrefix.length); // e.g. `spotify_oauth_token`
        if (StorageKeys && canonical.startsWith('sadda_')) continue; // not ours (cache etc.)
        if (localStorage.getItem(canonical) !== null) {
          stale.push(k);
          continue;
        }
        const raw = localStorage.getItem(k);
        if (raw !== null) localStorage.setItem(canonical, raw);
        stale.push(k);
      }
      stale.forEach((k) => {
        try { localStorage.removeItem(k); } catch { /* noop */ }
      });
    } catch { /* best-effort */ }
    log.info('Settings repository migration complete');
  },
};

export { StorageKeys };
export type { StorageKey };