/**
 * Centralized storage keys — single source of truth for every
 * localStorage / Tauri-store / Supabase preference key.
 *
 * Rules:
 * - All keys live here. No ad-hoc string literals in components/services.
 * - Every key is namespaced `sadda_…`. Legacy outliers are listed in
 *   LEGACY_KEY_ALIASES with a one-time migration path — do not add new ones.
 * - Per-account data must use `scoped(base, userId)` (`<base>_<userId>`);
 *   the bare base key is only a legacy migration source.
 * - `migrateLegacyKeys()` additionally sweeps every `sadda_setting_*` double
 *   prefix (`sadda_setting_sadda_…` → `sadda_…`) so the old "key was already
 *   namespaced, then saveAppSetting prefixed it again" bug can never strand
 *   settings in a key the app stopped reading.
 */

// ── Canonical keys ──────────────────────────────────────────────────────────
export const StorageKeys = {
  // Player / shell
  MUSIC_SETUP: 'sadda_music_setup',
  GETTING_STARTED_DISMISSED: 'sadda_getting_started_dismissed',
  THEME: 'sadda_theme',
  LANGUAGE: 'sadda_language',
  UI_ZOOM: 'sadda_ui_zoom',
  FONT_SCALE: 'sadda_font_scale',
  SIDEBAR_COLLAPSED: 'sadda_sidebar_collapsed',
  WINDOW_GEOM: 'sadda_win_geom',
  WINDOW_CONTROLS_STYLE: 'sadda_window_controls_style',
  CLOSE_TO_MINIMIZE: 'sadda_close_to_minimize',
  LAUNCH_ON_LOGIN: 'sadda_launch_on_login',
  FULLSCREEN_PANEL: 'sadda_fullscreen_panel',
  FULLSCREEN_AUTOHIDE: 'sadda_fullscreen_autohide',
  FULLSCREEN_LYRICS_SCALE: 'sadda_fullscreen_lyrics_scale',
  FULLSCREEN_LYRICS_LAYOUT: 'sadda_fullscreen_lyrics_layout',

  // Playback / audio
  AUDIO_DSP: 'sadda_audio_dsp',
  CROSSFADE_SECS: 'sadda_crossfade_secs',
  NORMALIZATION_LEVEL: 'sadda_normalization_level',
  SHUFFLE_STYLE: 'sadda_shuffle_style',
  ROMANIZE_LYRICS: 'sadda_romanize_lyrics',
  KARAOKE_LYRICS: 'sadda_karaoke_lyrics',
  LYRICS_BLUR: 'sadda_lyrics_blur',
  LYRICS_SCALE: 'sadda_lyrics_scale',
  HIDE_EXPLICIT: 'sadda_hide_explicit',
  STAY_AWAKE: 'sadda_stay_awake',
  VISUALIZER_STYLE: 'sadda_visualizer_style',
  VISUALIZER_ABSOLUTE: 'sadda_visualizer_absolute',
  REDUCE_MOTION: 'sadda_reduce_motion',
  REDUCE_TRANSPARENCY: 'sadda_reduce_transparency',
  AMBIENT: 'sadda_ambient',
  AMBIENT_MOTION: 'sadda_ambient_motion',

  // Library (per-account bases — use scoped())
  PLAYLISTS: 'sadda_user_playlists',
  PLAYLIST_ARTWORK_CACHE: 'sadda_playlist_artwork_cache',
  LIKED_TRACKS: 'sadda_liked_tracks',
  PINNED_PLAYLISTS: 'sadda_pinned_playlists',
  RECENTLY_PLAYED: 'sadda_recently_played',
  PLAYER_STATE: 'sadda_last_player_state',
  PLAY_EVENTS: 'sadda_play_events_v1',
  SEARCH_HISTORY: 'sadda_search_history',
  DOWNLOADED_TRACKS: 'sadda_downloaded_tracks',
  LIBRARY_COLLAPSED: 'sadda_library_collapsed',
  LIBRARY_VISIBLE_PAGES: 'sadda_library_visible_pages',
  PLAYLISTS_COLLAPSED: 'sadda_playlists_collapsed',
  COLLAPSED_FOLDERS: 'sadda_collapsed_folders',
  COLLAPSED_SECTIONS: 'sadda_collapsed_sections',
  NAV_STATE: 'sadda_nav_state',

  // Account (canonical — outlier renamed, see LEGACY_KEY_ALIASES)
  USER_PROFILE: 'sadda_user_profile_v1',
  GUEST: 'sadda_guest',

  // Credentials / integrations (single home; no `sadda_setting_*` double prefix)
  SPOTIFY_OAUTH_TOKEN: 'sadda_spotify_oauth_token',
  SPOTIFY_REFRESH_TOKEN: 'sadda_spotify_refresh_token',
  SPOTIFY_CLIENT_ID: 'sadda_spotify_client_id',
  SPOTIFY_TOKEN_EXPIRES_AT: 'sadda_spotify_token_expires_at',
  SPOTIFY_USER_PROFILE: 'sadda_spotify_user_profile',
  SOUNDCLOUD_OAUTH_TOKEN: 'sadda_soundcloud_oauth_token',
  SOUNDCLOUD_USER_INPUT: 'sadda_soundcloud_user_input',
  SOUNDCLOUD_USER_PROFILE: 'sadda_soundcloud_user_profile',
  CATALOG_BACKEND_URL: 'sadda_catalog_backend_url',
  CATALOG_AUTH_TOKEN: 'sadda_catalog_auth_token',
  PUBLISHED_PLAYLISTS: 'sadda_published_playlists_v1',

  // Scrobbling
  SCROBBLE_SETTINGS: 'sadda_scrobble_settings',
  SCROBBLE_LIBREFM: 'sadda_scrobble_librefm',
  SCROBBLE_LISTENBRAINZ: 'sadda_scrobble_lb',
  SCROBBLE_MALOJA: 'sadda_scrobble_maloja',

  // Social / presence
  DISCORD_RPC_ENABLED: 'sadda_discord_rpc_enabled',
  DISCORD_SHOW_PAUSED: 'sadda_discord_show_paused',

  // Cache prefix (dataCache owns `sadda_cache_v1_*`; kept here for visibility)
  CACHE_PREFIX: 'sadda_cache_v1_',
} as const;

export type StorageKey = (typeof StorageKeys)[keyof typeof StorageKeys];

/** Legacy outliers → canonical key. Migrated once via migrateLegacyKeys(). */
const LEGACY_KEY_ALIASES: Record<string, StorageKey> = {
  Sadda_user_profile_v1: StorageKeys.USER_PROFILE,
  catalog_backend_url: StorageKeys.CATALOG_BACKEND_URL,
  catalog_auth_token: StorageKeys.CATALOG_AUTH_TOKEN,
  sadda_setting_spotify_oauth_token: StorageKeys.SPOTIFY_OAUTH_TOKEN,
  sadda_setting_spotify_refresh_token: StorageKeys.SPOTIFY_REFRESH_TOKEN,
  sadda_setting_spotify_client_id: StorageKeys.SPOTIFY_CLIENT_ID,
  sadda_setting_spotify_token_expires_at: StorageKeys.SPOTIFY_TOKEN_EXPIRES_AT,
  sadda_setting_spotify_user_profile: StorageKeys.SPOTIFY_USER_PROFILE,
  sadda_setting_soundcloud_oauth_token: StorageKeys.SOUNDCLOUD_OAUTH_TOKEN,
  sadda_setting_soundcloud_user_input: StorageKeys.SOUNDCLOUD_USER_INPUT,
  sadda_setting_soundcloud_user_profile: StorageKeys.SOUNDCLOUD_USER_PROFILE,
};

/**
 * Settings written through `TauriBackendService.saveAppSetting(key, …)` are
 * stored under `sadda_setting_<key>`. When the caller passed an already
 * namespaced key (`sadda_…`), the result was the double-prefixed
 * `sadda_setting_sadda_…` — never read again. Every key in LEGACY_KEY_ALIASES
 * covers the known instances; this sweep catches any straggler generically.
 */
const DOUBLE_PREFIXED = 'sadda_setting_sadda_';

function sweepDoublePrefixedKeys(): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DOUBLE_PREFIXED)) {
        const canonical = key.slice('sadda_setting_'.length); // sadda_…
        // Canonical wins if present; otherwise move the value.
        if (localStorage.getItem(canonical) === null) {
          const raw = localStorage.getItem(key);
          if (raw !== null) localStorage.setItem(canonical, raw);
        }
        stale.push(key);
      }
    }
    stale.forEach((k) => {
      try { localStorage.removeItem(k); } catch { /* noop */ }
    });
  } catch {
    /* best-effort: private mode / quota */
  }
}

/** One-time move of legacy outlier keys to their canonical names. Idempotent. */
export function migrateLegacyKeys(): void {
  try {
    for (const [legacy, canonical] of Object.entries(LEGACY_KEY_ALIASES)) {
      if (localStorage.getItem(canonical) !== null) {
        // Canonical already wins — drop the stale outlier copy.
        if (legacy !== canonical) localStorage.removeItem(legacy);
        continue;
      }
      const raw = localStorage.getItem(legacy);
      if (raw !== null) {
        localStorage.setItem(canonical, raw);
        localStorage.removeItem(legacy);
      }
    }
  } catch {
    /* best-effort: private mode / quota */
  }
  sweepDoublePrefixedKeys();
}

/** `<base>_<userId>` namespacing; bare base key only when logged out. */
export function scoped(baseKey: string, userId: string | null | undefined): string {
  const id = (userId ?? '').toString().trim();
  if (id !== '' && id !== 'user_default') return `${baseKey}_${id}`;
  return baseKey;
}
