import type { Playlist } from '../types';
// Canonical key registry — storageKeys.ts is the single source of truth.
// This module keeps backwards-compatible aliases; do not add new literals.
import { StorageKeys } from '../storage/storageKeys';

export const LEGACY_PLAYLISTS_KEY = StorageKeys.PLAYLISTS;
export const LEGACY_ARTWORK_CACHE_KEY = StorageKeys.PLAYLIST_ARTWORK_CACHE;
/** Canonical profile key (migrated from the `Sadda_…` outlier — see migrateLegacyKeys). */
export const USER_PROFILE_KEY = StorageKeys.USER_PROFILE;

// ── Per-account storage ───────────────────────────────────────────────────
// The app is fully local, so every user's music data must be isolated by
// their local user id: `users/{userId}/playlists`, `users/{userId}/history`,
// `users/{userId}/queue`, `users/{userId}/likedSongs`. Concretely each base
// key below is namespaced as `<base>_<userId>`. The bare base key is only
// ever a legacy migration source and must never be read for a signed-in user.
export const LIKED_TRACKS_BASE_KEY = 'sadda_liked_tracks';
/** Pinned playlist ids (Sonora sidebar-pins parity, playlists slice).
    Stored per local user; pinned entries sort first in the sidebar. */
export const PINNED_PLAYLISTS_BASE_KEY = 'sadda_pinned_playlists';

export function getPinnedPlaylistIds(userId: string | null | undefined): string[] {
  try {
    const raw = localStorage.getItem(getUserScopedKey(PINNED_PLAYLISTS_BASE_KEY, userId));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function togglePinnedPlaylist(userId: string | null | undefined, playlistId: string): string[] {
  const ids = getPinnedPlaylistIds(userId);
  const next = ids.includes(playlistId) ? ids.filter((id) => id !== playlistId) : [...ids, playlistId];
  try {
    localStorage.setItem(getUserScopedKey(PINNED_PLAYLISTS_BASE_KEY, userId), JSON.stringify(next));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('sadda-pins-changed'));
  } catch {}
  return next;
}

export function sortPinnedFirst<T extends { id: string }>(list: T[], pinned: string[]): T[] {
  if (pinned.length === 0) return list;
  const rank = new Map(pinned.map((id, i) => [id, i]));
  return [...list].sort((a, b) => (rank.has(a.id) ? rank.get(a.id)! - 100000 : 0) - (rank.has(b.id) ? rank.get(b.id)! - 100000 : 0));
}
export const RECENTLY_PLAYED_BASE_KEY = 'sadda_recently_played';
export const PLAYER_STATE_BASE_KEY = 'sadda_last_player_state';
export const PLAY_EVENTS_BASE_KEY = 'sadda_play_events_v1';

/** Plain (non-namespaced) keys that hold account-scoped credentials or caches. */
export const ACCOUNT_SCOPED_PLAIN_KEYS = [
  // Third-party credentials — previously survived sign-out and were inherited
  // by the next account on a shared machine.
  // Canonical keys first; legacy outliers second so sign-out also scrubs
  // pre-migration copies.
  StorageKeys.SPOTIFY_OAUTH_TOKEN,
  StorageKeys.SPOTIFY_REFRESH_TOKEN,
  StorageKeys.SPOTIFY_CLIENT_ID,
  StorageKeys.SPOTIFY_TOKEN_EXPIRES_AT,
  StorageKeys.SPOTIFY_USER_PROFILE,
  StorageKeys.SOUNDCLOUD_OAUTH_TOKEN,
  StorageKeys.SOUNDCLOUD_USER_INPUT,
  StorageKeys.SOUNDCLOUD_USER_PROFILE,
  StorageKeys.CATALOG_AUTH_TOKEN,
  // Account-linked caches. `sadda_published_playlists_v1` maps local playlist
  // ids to remote uuid rows; keeping it after sign-out made the next account
  // overwrite the previous owner's published playlist.
  StorageKeys.PUBLISHED_PLAYLISTS,
  StorageKeys.DOWNLOADED_TRACKS,
  StorageKeys.SEARCH_HISTORY,
  USER_PROFILE_KEY,
  // Legacy outliers (pre-storageKeys.ts) — cleared but never written.
  'sadda_setting_spotify_oauth_token',
  'sadda_setting_spotify_refresh_token',
  'sadda_setting_spotify_client_id',
  'sadda_setting_spotify_token_expires_at',
  'sadda_setting_spotify_user_profile',
  'sadda_setting_soundcloud_oauth_token',
  'sadda_setting_soundcloud_user_input',
  'sadda_setting_soundcloud_user_profile',
  'catalog_auth_token',
  'catalog_backend_url',
  'Sadda_user_profile_v1',
] as const;

/** Remove every non-namespaced account-scoped key. Safe to call repeatedly. */
export function clearAccountScopedPlainKeys(): void {
  try {
    for (const key of ACCOUNT_SCOPED_PLAIN_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors (private mode / quota)
  }
}

/** Generic `<base>_<userId>` namespacing. Falls back to the bare base key only when logged out. */
export function getUserScopedKey(baseKey: string, userId: string | null | undefined): string {
  if (userId && String(userId).trim() !== '' && String(userId).trim() !== 'user_default') {
    return `${baseKey}_${String(userId).trim()}`;
  }
  return baseKey;
}

/** Storage key scoped to a single local user account. */
export function getPlaylistsStorageKey(userId: string | null | undefined): string {
  return getUserScopedKey(LEGACY_PLAYLISTS_KEY, userId);
}

/** Artwork cache key scoped to a single local user account. */
export function getPlaylistArtworkCacheKey(userId: string | null | undefined): string {
  return getUserScopedKey(LEGACY_ARTWORK_CACHE_KEY, userId);
}

/** Liked-songs key scoped to a single local user account. */
export function getLikedTracksStorageKey(userId: string | null | undefined): string {
  return getUserScopedKey(LIKED_TRACKS_BASE_KEY, userId);
}

/** Play-history (recently played) key scoped to a single local user account. */
export function getRecentlyPlayedStorageKey(userId: string | null | undefined): string {
  return getUserScopedKey(RECENTLY_PLAYED_BASE_KEY, userId);
}

/** Queue / player-state key scoped to a single local user account. */
export function getPlayerStateStorageKey(userId: string | null | undefined): string {
  return getUserScopedKey(PLAYER_STATE_BASE_KEY, userId);
}

/** Play-events (history) key scoped to a single local user account. */
export function getPlayEventsStorageKey(userId: string | null | undefined): string {
  return getUserScopedKey(PLAY_EVENTS_BASE_KEY, userId);
}

/** Filter out legacy seed/demo entries and malformed rows. */
export function sanitizePlaylists(input: unknown): Playlist[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  return (input as Playlist[]).filter(
    (p) =>
      p &&
      typeof p === 'object' &&
      (p as Playlist).id &&
      (p as Playlist).id !== '1' &&
      (p as Playlist).id !== '2' &&
      (p as Playlist).title !== 'Top Hits 2026' &&
      (p as Playlist).title !== 'Late Night Chill' &&
      // Same id twice (double imports / races) broke React keys list-wide.
      // Keep the first occurrence deterministically.
      !seen.has((p as Playlist).id) &&
      (seen.add((p as Playlist).id), true)
  );
}

/** Best-effort synchronous read of the stored user id (for boot before context hydrates). */
export function getStoredAuthUserId(): string | null {
  try {
    const raw = localStorage.getItem(USER_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.isAuthenticated &&
      typeof parsed.id === 'string' &&
      parsed.id.trim() !== '' &&
      parsed.id.trim() !== 'user_default'
    ) {
      return parsed.id.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Trailing-edge debounced writer (perf F12): coalesces rapid mutations
 * (drag-reorder, bulk adds) into one write per quiet window, plus an
 * explicit flush for hide/unmount so nothing is lost. Returns
 * `{ schedule, flush, cancel }`. Timer-free when delayMs <= 0 (sync write,
 * used by tests).
 */
export function createDebouncedWriter<T>(
  write: (value: T) => void,
  delayMs = 800
): { schedule: (value: T) => void; flush: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T | null = null;
  let hasPending = false;
  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return {
    schedule(value: T) {
      pending = value;
      hasPending = true;
      if (delayMs <= 0) {
        hasPending = false;
        write(pending as T);
        return;
      }
      clear();
      timer = setTimeout(() => {
        timer = null;
        hasPending = false;
        write(pending as T);
      }, delayMs);
    },
    flush() {
      if (!hasPending) return;
      hasPending = false;
      clear();
      write(pending as T);
    },
    cancel() {
      hasPending = false;
      clear();
    },
  };
}
