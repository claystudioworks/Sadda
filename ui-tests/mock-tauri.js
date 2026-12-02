/**
 * Deterministic Tauri IPC stub for UI screenshots + accessibility scans.
 *
 * Injected as a Playwright init script before any app code runs, so
 * `isTauriEnvironment()` is true and every `invoke()` resolves with canned
 * data instead of reaching a Rust backend that isn't running.
 *
 * Nothing here is product code: it only shapes the fixtures used by
 * ui-tests/capture.spec.ts.
 */
(() => {
  const TRACK = (i, extra = {}) => ({
    id: `mock-${i}`,
    t: ['Midnight Drive', 'Paper Cut', 'Blue Static', 'Golden Hour', 'Slow Burn'][i % 5] + (i > 4 ? ` ${i}` : ''),
    a: ['Adele', 'Bonobo', 'The xx', 'Rosalía', 'Khruangbin'][i % 5],
    album: ['25', 'Migration', 'Coexist', 'El Mal Querer', 'Mordechai'][i % 5],
    d: '3:4' + (i % 10),
    score: 1 - (i % 10) * 0.05,
    duration_ms: 184000 + i * 1000,
    dateAdded: new Date(Date.now() - i * 86_400_000).toISOString(),
    ...extra,
  });

  const songs = Array.from({ length: 60 }, (_, i) => TRACK(i));

  const shelves = {
    home: {
      sections: [
        { title: 'Made for You', items: songs.slice(0, 8).map((t, i) => ({ type: 'album', id: `al-${i}`, title: `Mix ${i + 1}`, subtitle: 'Sadda', image: null })) },
        { title: 'Recently Played', items: songs.slice(8, 16).map((t, i) => ({ type: 'track', id: t.id, title: t.t, subtitle: t.a, image: null })) },
      ],
    },
  };

  const handlers = {
    // One configured local folder so the library/songs views render rows.
    get_app_setting: (args) => (args?.key === 'local_music_folders' ? '["C:/Music"]' : null),
    get_app_settings: (args) => {
      const keys = (args && args.keys) || [];
      const out = {};
      for (const k of keys) out[k] = k === 'local_music_folders' ? '["C:/Music"]' : null;
      return out;
    },
    save_app_setting: () => true,
    delete_app_setting: () => true,
    app_kv_get: () => null,
    app_kv_set: () => true,
    app_kv_delete: () => true,
    image_cache_size: () => [0, 0],
    clear_image_cache: () => [0, 0],
    get_startup_audio_files: () => [],
    scan_local_music_folder: () => songs.slice(0, 40),
    resolve_track_metadata: (args) => TRACK(0, { t: String(args?.rawTitle ?? 'File'), a: String(args?.rawUploader ?? 'Local') }),
    get_shelf_snapshot: () => null,
    get_shelf_cache: () => null,
    set_shelf_cache: () => true,
    save_shelf_snapshot: () => true,
    invalidate_shelf_cache: () => true,
    get_jump_back_in: () => [],
    get_favourite_artists_recs: () => [],
    get_recents_recs: () => [],
    log_play_event: () => true,
    compute_signal_weight: () => 1,
    prefetch_audio_stream: () => true,
    resolve_audio_stream: () => null,
    resolve_stream_url: () => null,
    resolve_soundcloud_stream: () => null,
    resolve_preview_url: () => null,
    resolve_spotify_web_track: () => null,
    resolve_tracks_identities: () => [],
    fetch_lyrics: () => null,
    spotify_sonora_lyrics: () => null,
    fetch_deezer_api: () => null,
    subsonic_test: () => false,
    subsonic_artists: () => [],
    subsonic_artist_albums: () => [],
    scrobble_track: () => true,
    open_external_url: () => true,
    lastfm_sign: () => 'mock-signature',
    // plugin:event|listen / unlisten / emit — the event API treats these as void
    'plugin:event|listen': () => 0,
    'plugin:event|unlisten': () => true,
    'plugin:event|emit': () => true,
    'plugin:event|emit_to': () => true,
    'plugin:window|is_maximized': () => false,
    'plugin:window|theme': () => 'light',
    'plugin:os|locale': () => 'en-US',
    'plugin:os|platform': () => 'windows',
    'plugin:opener|open_url': () => true,
    'plugin:app|version': () => '1.1.0',
    'plugin:log|log': () => true,
    __ui_audit_shelves__: () => shelves,
  };

  // Search: return a small mixed set so SearchView renders populated states.
  const searchPayload = {
    tracks: songs.slice(0, 12),
    artists: [
      { id: 'ar-1', name: 'Adele', image: null, followers: 1000, score: 0.9 },
      { id: 'ar-2', name: 'Bonobo', image: null, followers: 900, score: 0.8 },
    ],
    albums: songs.slice(0, 6).map((t, i) => ({ id: `alb-${i}`, name: t.album, artist: t.a, cover_url: null, release_year: '2020', score: 1 - i * 0.01 })),
    playlists: [{ id: 'pl-1', title: 'Audit Playlist', trackCount: 3, image: null }],
    topResult: { type: 'track', item: songs[0] },
  };
  handlers.search_tracks = () => searchPayload.tracks;
  handlers.search_unified = () => searchPayload;
  handlers.search_ytmusic_web = () => searchPayload;
  handlers.rank_and_section_search_results = () => searchPayload;
  handlers.fuzzy_correct_query = () => null;
  handlers.search_spotify = () => searchPayload;

  let callbackId = 1;
  const internals = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    transformCallback(cb) {
      const id = callbackId++;
      window[`_${id}`] = cb;
      return id;
    },
    convertFileSrc(p) {
      return p;
    },
    async invoke(cmd, args) {
      const handler = handlers[cmd];
      if (handler) return handler(args);
      // Unknown commands resolve to null: components guard for that.
      return null;
    },
  };

  window.__TAURI_INTERNALS__ = internals;
  window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: 'windows', version: '10.0' };
  window.__TAURI_METADATA__ = internals.metadata;

  // Guest shell, no first-boot intro, light theme by default.
  try {
    localStorage.setItem('sadda_boot_intro_seen', 'true');
    localStorage.setItem('sadda_guest', 'true');
    if (!localStorage.getItem('sadda_theme')) localStorage.setItem('sadda_theme', 'light');
  } catch {
    /* storage unavailable — the app falls back to its own defaults */
  }
})();
