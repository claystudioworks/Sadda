/**
 * Generic per-account localStorage/SQLite hydration hook.
 *
 * Before this hook existed the same ~60-line hydration effect was copy-pasted
 * four times (playlists, liked tracks, recently played, queue): watch the
 * active local user id → load the scoped key from localStorage → optionally
 * read-through SQLite (`saveAppSetting`) → migrate the legacy global key once
 * and remove it → flip a `hydratedRef` → auto-persist on value change.
 *
 * This hook owns that lifecycle; concrete stores pass their scoped key,
 * parser/sanitizer and (optional) SQLite read-through.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getUserScopedKey } from '../utils/playlistStorage';
import { createLogger } from '../utils/logger';
import { TauriBackendService } from '../utils/tauriBackend';

const log = createLogger('AccountScopedStorage');

export interface AccountScopedStorageOptions<T> {
  /** Scoped base key, e.g. `sadda_recently_played` → `sadda_recently_played_<userId>`. */
  baseKey: string;
  /** Legacy global key to migrate from (written to scoped key, then removed). */
  legacyKey?: string;
  /** Default value — also what the store resets to on logout. */
  fallback: T;
  /** Parse + validate raw JSON. Return null to treat as missing. */
  parse: (raw: string) => T | null;
  /** Optional value filter applied after load (e.g. drop demo-artist tracks). */
  sanitize?: (value: T) => T;
  /**
   * Optional SQLite read-through (Tauri `saveAppSetting` store). When `load`
   * returns a non-null value it wins over localStorage and is written back.
   */
  remote?: {
    load: (scopedKey: string) => Promise<T | null>;
    save: (scopedKey: string, value: T) => void;
  };
  /** Serializer for writes; defaults to `JSON.stringify`. */
  serialize?: (value: T) => string;
  /** Extra effects to run once hydration completes (e.g. toast). */
  onHydrated?: (userId: string | null) => void;
}

export interface AccountScopedStorageResult<T> {
  /** Current value (hydrated from the active account, or fallback). */
  value: T;
  /** Setter — updates state and, once hydrated, persists to storage + SQLite. */
  setValue: (next: T | ((prev: T) => T)) => void;
  /** True once the store has finished hydrating for the active account. */
  hydrated: boolean;
  /** The user the current value belongs to (null = logged out). */
  ownerUserIdRef: React.MutableRefObject<string | null>;
  /** Scoped storage key for the active account. */
  storageKey: string;
}

export function useAccountScopedStorage<T>(
  activeUserId: string | null,
  opts: AccountScopedStorageOptions<T>
): AccountScopedStorageResult<T> {
  const { baseKey, legacyKey, fallback, parse, sanitize, remote, serialize, onHydrated } = opts;
  const serializeFn = serialize ?? ((v: T) => JSON.stringify(v));

  const ownerUserIdRef = useRef<string | null>(activeUserId);
  const hydratedRef = useRef<boolean>(false);
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [value, setValueState] = useState<T>(() => {
    // Synchronous boot read of the persisted scoped value (no flicker).
    try {
      const bootUserId = activeUserId;
      const key = getUserScopedKey(baseKey, bootUserId);
      const raw = localStorage.getItem(key) || (legacyKey ? localStorage.getItem(legacyKey) : null);
      if (raw) {
        const parsed = parse(raw);
        if (parsed !== null) return sanitize ? sanitize(parsed) : parsed;
      }
    } catch {}
    return fallback;
  });

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValueState((prev) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        if (!hydratedRef.current) return resolved;
        const userId = ownerUserIdRef.current;
        if (!userId) return resolved;
        try {
          const key = getUserScopedKey(baseKey, userId);
          localStorage.setItem(key, serializeFn(resolved));
          if (remote) remote.save(key, resolved);
        } catch {}
        return resolved;
      });
    },
    [baseKey, remote, serializeFn]
  );

  const userIdKey = activeUserId || 'boot';
  useEffect(() => {
    const userId = activeUserId;
    ownerUserIdRef.current = userId;
    hydratedRef.current = false;
    setHydrated(false);

    let cancelled = false;
    (async () => {
      if (!userId) {
        if (!cancelled) {
          hydratedRef.current = true;
          setHydrated(true);
          setValueState(fallback);
          try { onHydrated?.(null); } catch {}
        }
        return;
      }
      const key = getUserScopedKey(baseKey, userId);

      // 1) Fast localStorage read.
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(key);
        if (!raw && legacyKey) raw = localStorage.getItem(legacyKey);
      } catch {}
      let loaded: T | null = null;
      if (raw) {
        try {
          loaded = parse(raw);
        } catch {}
      }

      // 2) SQLite read-through (source of truth when present).
      if (loaded === null && remote?.load) {
        try {
          const remoteValue = await remote.load(key);
          if (remoteValue !== null) loaded = remoteValue;
        } catch {}
      }

      // 3) One-time legacy migration (copy + drop global key).
      if (raw && legacyKey) {
        try {
          localStorage.setItem(key, raw);
          localStorage.removeItem(legacyKey);
          localStorage.removeItem(`sadda_setting_${legacyKey}`);
        } catch {}
      }

      if (!cancelled) {
        const finalValue = loaded !== null ? (sanitize ? sanitize(loaded) : loaded) : fallback;
        setValueState(finalValue);
        // Write back what we loaded (backfills SQLite for pure-local stores).
        try {
          localStorage.setItem(key, serializeFn(finalValue));
          if (remote) remote.save(key, finalValue);
        } catch {}
        hydratedRef.current = true;
        setHydrated(true);
        try { onHydrated?.(userId); } catch {}
      }
    })();

    return () => {
      cancelled = true;
    };
    // Re-hydrate only when the account (or the key contract) changes.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [userIdKey, baseKey, legacyKey]);

  return {
    value,
    setValue,
    hydrated,
    ownerUserIdRef,
    storageKey: getUserScopedKey(baseKey, activeUserId),
  };
}