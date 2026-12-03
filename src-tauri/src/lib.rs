mod apple_music;
mod artist_resolver;
mod audio_fx;
mod backoff;
mod cache_hot;
mod commands;
mod db;
mod deezer_crypto;
mod discord;
mod downloader;
mod error;
mod hifi_embedded;
mod hifi_engine;
mod local_scanner;
mod lyrics_extra;
mod metadata;
mod models;
mod mpris;
mod pot_sidecar;
mod potoken;
mod preview_lookup;
mod progressive;
mod recommendation;
mod region;
mod scrobble_services;
mod scrobbler;
mod search_engine;
mod secure_store;
mod security;
mod soundcloud;
mod sourced_track;
mod spotify;
mod spotify_playback;
mod spotify_native;
mod spotify_sonora;
mod spotify_web;
mod subsonic;
mod updater;
mod ytdlp_stream;
mod ytm_client;
mod ytm_fork;
mod ytmusic;
pub(crate) use commands::*;
pub(crate) use error::{AppError, IntoAppResult};

mod winproc;

mod stream_proxy;

use artist_resolver::RawTrackInput;
use db::DatabaseManager;
use discord::DiscordService;
use downloader::DownloaderEngine;
use local_scanner::LocalScanner;
use metadata::MetadataService;
use models::{
    AlbumPageData, ArtistPageData, ExploreChartsData, FuzzyCorrection, LyricLine, LyricsResult,
    PodcastShow, PodcastsHomeData, ResolvedTrack, SearchAlbum, SearchArtist, SpotifyPlaylistResult,
    Track, UnifiedSearchSectionedResponse,
};
use reqwest::Client;
use scrobbler::LastFmScrobbler;
use soundcloud::SoundCloudService;
use sourced_track::SourcedTrackEngine;
use spotify::SpotifyService;
use spotify_web::SpotifyWebService;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};
use stream_proxy::StreamProxy;
use tauri::Manager;
use ytdlp_stream::YtDlpStreamExtractor;
use ytmusic::YtMusicEngine;
use ytmusic::YtMusicSearchResult;

use log::{debug, info, warn};

static HTTP_CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        // No request may hang forever: a stalled YouTube/InnerTube call used
        // to block the Tauri command (and every playlist behind it) forever.
        .timeout(std::time::Duration::from_secs(20))
        .connect_timeout(std::time::Duration::from_secs(8))
        .build()
        .unwrap()
});

/// In-flight dedup guard: maps track_key → () while a resolve is running.
/// Prevents N concurrent yt-dlp subprocesses for the same track when the
/// frontend calls resolve + prefetch simultaneously.
static IN_FLIGHT: LazyLock<tokio::sync::Mutex<HashMap<String, ()>>> =
    LazyLock::new(|| tokio::sync::Mutex::new(HashMap::new()));

pub struct AppState {
    pub db: Arc<DatabaseManager>,
    pub proxy_port: u16,
    pub app_dir: std::path::PathBuf,
}

pub fn run() {
    // Panics only reach stderr, which desktop builds hide, so a command that
    // panicked looked like a hang. Put them in sadda.log too (release builds
    // abort right after the hook runs).
    let default_panic_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("[panic] {info}");
        default_panic_hook(info);
    }));

    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .format(|out, message, record| {
                    use colored::*;
                    let level = record.level();
                    let colored_level = match level {
                        log::Level::Error => level.to_string().red().bold(),
                        log::Level::Warn => level.to_string().yellow().bold(),
                        log::Level::Info => level.to_string().green().bold(),
                        log::Level::Debug => level.to_string().blue(),
                        log::Level::Trace => level.to_string().dimmed(),
                    };

                    // Shorten noisy targets like "sadda_lib::sourced_track" -> "sourced_track"
                    let target = record.target();
                    let short_target = target.rsplit("::").next().unwrap_or(target);

                    out.finish(format_args!(
                        "{} {} {:<5} {}",
                        chrono::Local::now().format("%H:%M:%S%.3f").to_string().dimmed(),
                        format!("[{}]", short_target).cyan(),
                        colored_level,
                        message
                    ))
                })
                // Write to a file in the app data dir so desktop production
                // builds (which hide the console) are still debuggable.
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: Some("sadda.log".into()) }),
                ])
                // The plugin default (40 KB, KeepOne) holds about a minute of
                // playback logging and deletes the rest, so the start of a
                // failure was often gone before anyone looked. Keep 5 MB per
                // file plus the three most recent rotated files.
                .max_file_size(5_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(url) = argv.iter().find(|arg| {
                arg.starts_with("sadda://")
            }) {
                use tauri::Emitter;
                let _ = app.emit("deep-link", url.clone());
            }
            // Native file opening: second launch with audio file args.
            emit_audio_files(app, &argv);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            // Honor "--minimized" (launch-on-login minimized): start hidden in
            // the tray instead of showing the main window.
            let start_minimized = std::env::args().any(|a| a == "--minimized");
            if start_minimized {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }

            let app_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir());
            let db_mgr = DatabaseManager::init(app_dir.clone()).map_err(|e| e.to_string())?;
            // Sonora `storage/cache.rs` forget semantics: prune expired rows
            // (>7d) instead of clearing the whole stream cache at every boot.
            db_mgr.prune_stream_cache();
            restore_asset_dirs(app.handle(), &db_mgr);
            // Wire the fork's disk caches (resolved.json / player.json) so
            // best_audio_fast builds a disk-backed client (deobf + resolve
            // persistence across restarts). Sonora youtube/mod.rs builder chain.
            ytm_fork::init_disk_caches(&app_dir);
            let proxy_port = tauri::async_runtime::block_on(StreamProxy::start_proxy_server());
            info!("[setup] app_data_dir={} proxy_port={}", app_dir.display(), proxy_port);

            // Embedded Hi-Fi (Tidal) API: ALWAYS running and listening.
            // Previously only started when hifi_enabled==true, which meant
            // enabling in Settings required an app restart. Now it starts
            // unconditionally so the endpoint is always available — playback
            // still respects the hifi_enabled flag, but the server is ready
            // instantly when the user toggles Save.
            {
                let mut hifi_url = db_mgr.get_setting("hifi_url").unwrap_or_default();
                if is_loopback_url(&hifi_url) {
                    info!("[setup] ignoring legacy loopback hifi_url '{}' — using embedded Hi-Fi server", hifi_url);
                    hifi_url.clear();
                    db_mgr.save_setting("hifi_url", "");
                }
                // Always start embedded server regardless of hifi_enabled,
                // so endpoint is ready. Playback still respects hifi_enabled flag.
                {
                    let dir = app_dir.clone();
                    let country = {
                        let c = db_mgr.get_setting("hifi_country").unwrap_or_default();
                        if c.trim().is_empty() { "US".to_string() } else { c }
                    };
                    apply_provider_credentials(&db_mgr);
                    let legacy_tokens = crate::hifi_embedded::resolve_legacy_token_path(&dir);
                    match crate::hifi_embedded::start_embedded_sync(dir, country, legacy_tokens) {
                        Ok(url) => info!("[setup] embedded Hi-Fi API ready at {} (always-on)", url),
                        Err(e) => warn!("[setup] embedded Hi-Fi API failed to start: {} — will retry on Settings save", e),
                    }
                }
            }

            app.manage(AppState {
                db: Arc::new(db_mgr),
                proxy_port,
                app_dir: app_dir.clone(),
            });

            // Warm up the YT Music client in the background (visitor-id fetch +
            // connection pool) so the first search doesn't pay the init cost.
            // Sonora-port: warms legacy + fork (typed search) + disk cache dirs
            // + progressive prune, so all fast paths are hot on first use.
            {
                let dir = app_dir.clone();
                tauri::async_runtime::spawn(async move {
                    crate::ytm_fork::init_disk_caches(&dir.join("youtube"));
                    crate::progressive::prune(&dir);
                });
            }
            tauri::async_runtime::spawn(async {
                let client = crate::ytm_client::client().await;
                let _ = client.get_home(1).await;
                drop(client);
                info!("[setup] YT Music client warm-up complete");
            });

            // Warm up the streaming engine (fork best_audio path) so the
            // first playback doesn't pay the cold-start cost.
            tauri::async_runtime::spawn(async {
                crate::sourced_track::SourcedTrackEngine::warmup().await;
            });

            // Perf F11: provision yt-dlp at startup, off the resolve path.
            // Background fire-and-forget — a slow download never blocks boot
            // or the first play; the resolve path uses the cached decision.
            {
                let dir = app_dir.clone();
                tauri::async_runtime::spawn(async move {
                    let _ =
                        crate::ytdlp_stream::YtDlpStreamExtractor::ensure_ytdlp_binary(&dir).await;
                });
            }

            // Configure System Tray. Every step is best-effort: on Linux
            // without a tray host / appindicator lib, tray creation fails —
            // and that must NEVER fail app startup (the `?` version did).
            let menu = (|| -> Result<tauri::menu::Menu<tauri::Wry>, tauri::Error> {
                let show_item = tauri::menu::MenuItem::with_id(app, "show", "Show Sadda", true, None::<&str>)?;
                let quit_item = tauri::menu::MenuItem::with_id(app, "quit", "Quit Sadda", true, None::<&str>)?;
                Ok(tauri::menu::Menu::with_items(app, &[&show_item, &quit_item])?)
            })();
            let menu = match menu {
                Ok(m) => m,
                Err(e) => {
                    warn!("[setup] tray menu unavailable, continuing without tray: {}", e);
                    return Ok(());
                }
            };

            if let Some(icon) = app.default_window_icon() {
                let _tray = tauri::tray::TrayIconBuilder::new()
                    .icon(icon.clone())
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| {
                        match event.id.as_ref() {
                            "show" => {
                                if let Some(window) = app.get_webview_window("main") {
                                    let _ = window.show();
                                    let _ = window.unminimize();
                                    let _ = window.set_focus();
                                }
                            }
                            "quit" => {
                                app.exit(0);
                            }
                            _ => {}
                        }
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } = event {
                            let app = tray.app_handle();
                            if let Some(window) = app.get_webview_window("main") {
                                if let Ok(visible) = window.is_visible() {
                                    if visible {
                                        let _ = window.hide();
                                    } else {
                                        let _ = window.show();
                                        let _ = window.unminimize();
                                        let _ = window.set_focus();
                                    }
                                }
                            }
                        }
                    })
                    .build(app);
                if let Err(e) = _tray {
                    // No tray host (common on GNOME/Wayland) or missing
                    // appindicator lib: log and run tray-less. The window,
                    // MPRIS widget, and media keys keep working.
                    warn!("[setup] tray unavailable, continuing without it: {}", e);
                }
            }

            // Background yt-dlp maintenance: YouTube changes its extraction
            // internals periodically; keep the pinned build fresh so YouTube /
            // YT Music / Bandcamp extraction doesn't silently rot.
            let bg_app_dir = app_dir.clone();
            tauri::async_runtime::spawn(async move {
                YtDlpStreamExtractor::background_self_update(&bg_app_dir).await;
            });

            // PO token sidecar: launches rustypipe-botguard in HTTP server mode
            // so yt-dlp always has a fresh, valid PO token available.
            // Gracefully no-ops if the binary isn't installed.
            let sidecar_app_dir = app_dir.clone();
            tauri::async_runtime::spawn(async move {
                crate::pot_sidecar::PotSidecar::start(&sidecar_app_dir).await;
            });

            // Deep Link / Scheme handler: check startup CLI args for sadda://.
            let args: Vec<String> = std::env::args().collect();
            if let Some(url) = args.iter().find(|arg| {
                arg.starts_with("sadda://")
            }) {
                let url_clone = url.clone();
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    use tauri::Emitter;
                    let _ = handle.emit("deep-link", url_clone);
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::search::search_tracks,
            commands::streaming::resolve_audio_stream_detailed,
            commands::search::search_unified,
            commands::search::fuzzy_correct_query,
            commands::search::rank_and_section_search_results,
            commands::search::search_youtube_music_web,
            commands::search::search_spotify_tracks,
            commands::search::resolve_track_metadata,
            commands::search::resolve_tracks_identities,
            commands::search::resolve_youtube_url,
            commands::streaming::resolve_audio_stream,
            commands::streaming::resolve_preview_url,
            commands::streaming::evict_stream_cache,
            commands::subsonic::subsonic_test,
            commands::subsonic::subsonic_search,
            commands::subsonic::subsonic_artists,
            commands::subsonic::subsonic_artist_albums,
            commands::subsonic::subsonic_album_tracks,
            commands::subsonic::subsonic_scrobble,
            commands::subsonic::subsonic_get_playlists,
            commands::subsonic::subsonic_get_playlist,
            commands::subsonic::subsonic_get_starred,
            commands::subsonic::subsonic_star,
            commands::subsonic::subsonic_similar_songs,
            commands::apple::apple_search,
            commands::apple::apple_album,
            commands::apple::apple_playlist,
            commands::apple::apple_playback_status,
            commands::apple::apple_catalog,
            commands::apple::apple_verify_token,
            mpris::mpris_update,
            mpris::mpris_position,
            mpris::mpris_shuffle,
            mpris::mpris_repeat,
            commands::streaming::prefetch_audio_stream,
            commands::soundcloud::resolve_soundcloud_stream,
            commands::soundcloud::search_soundcloud_tracks,
            commands::soundcloud::search_soundcloud_playlists,
            commands::soundcloud::search_soundcloud_users,
            commands::soundcloud::get_soundcloud_stream_url,
            commands::soundcloud::get_soundcloud_track_details,
            commands::soundcloud::get_soundcloud_playlist,
            commands::soundcloud::get_soundcloud_user_tracks,
            commands::soundcloud::download_soundcloud_track,
            commands::soundcloud::get_soundcloud_track_comments,
            commands::soundcloud::get_soundcloud_related_tracks,
            commands::soundcloud::get_soundcloud_user_profile,
            commands::soundcloud::get_soundcloud_user_likes,
            commands::soundcloud::get_soundcloud_full_user_page,
            commands::soundcloud::search_soundcloud_tracks_filtered,
            commands::soundcloud::fetch_my_soundcloud_library,
            commands::settings::save_app_setting,
            commands::scrobbling::lastfm_sign,
            commands::system::ytdlp_status,
            commands::system::choose_ytdlp_location,
            commands::system::ytdlp_update,
            commands::settings::get_app_setting,
            commands::settings::get_app_settings,
            commands::system::image_cache_size,
            commands::system::clear_image_cache,
            commands::settings::app_kv_get,
            commands::settings::app_kv_set,
            commands::settings::app_kv_delete,
            commands::settings::delete_app_setting,
            commands::system::network_status,
            commands::system::test_hifi_endpoint,
            commands::system::get_hifi_status,
            commands::system::ensure_hifi_running,
            commands::system::resolve_hifi_track,
            commands::library::fetch_lyrics,
            commands::library::download_track,
            commands::library::download_album,
            commands::search::search_spotify,
            commands::spotify::fetch_spotify_artist,
            commands::scrobbling::scrobble_track,
            commands::scrobbling::scrobble_librefm_track,
            commands::scrobbling::librefm_now_playing,
            commands::scrobbling::librefm_get_token,
            commands::scrobbling::librefm_auth_url,
            commands::scrobbling::librefm_get_session,
            commands::scrobbling::validate_listenbrainz,
            commands::scrobbling::submit_listenbrainz,
            commands::scrobbling::test_maloja,
            commands::scrobbling::scrobble_maloja,
            commands::spotify::fetch_spotify_playlist,
            commands::spotify::fetch_spotify_playlist_details,
            commands::spotify::fetch_spotify_user_library,
            commands::spotify::exchange_spotify_pkce_code,
            commands::spotify::refresh_spotify_token,
            commands::spotify::spotify_sonora_status,
            commands::spotify::spotify_sonora_restore,
            commands::spotify::spotify_sonora_login,
            commands::spotify::spotify_sonora_logout,
            commands::spotify::spotify_native_play,
            commands::spotify::spotify_native_control,
            commands::spotify::spotify_sonora_search,
            commands::spotify::search_connected_spotify_catalog,
            commands::spotify::search_connected_spotify_playlists,
            commands::spotify::spotify_sonora_home,
            commands::spotify::spotify_sonora_home_page,
            commands::spotify::spotify_sonora_playlist_tracks,
            commands::spotify::spotify_sonora_playlist_detail,
            commands::spotify::spotify_sonora_user_profile,
            commands::spotify::spotify_sonora_saved_tracks,
            commands::spotify::spotify_sonora_set_track_saved,
            commands::spotify::spotify_sonora_track_radio,
            commands::spotify::spotify_sonora_album_tracks,
            commands::spotify::spotify_sonora_lyrics,
            commands::spotify::start_spotify_pkce_auth,
            commands::soundcloud::start_soundcloud_pkce_auth,
            commands::system::open_external_url,
            commands::library::scan_local_music_folder,
            commands::system::update_discord_presence,
            commands::system::clear_discord_presence,
            discord::set_discord_prefs,
            commands::search::resolve_youtube_playlist,
            commands::streaming::resolve_stream_url,
            commands::spotify::resolve_spotify_web_track,
            commands::spotify::get_spotify_web_token,
            commands::spotify::get_spotify_access_token,
            commands::system::get_log_dir,
            commands::system::get_startup_audio_files,
            commands::ytm::fetch_ytmusic_artist_page,
            commands::ytm::fetch_ytmusic_album_page,
            commands::ytm::fetch_ytmusic_explore_charts,
            commands::ytm::fetch_ytmusic_home,
            commands::ytm::fetch_ytmusic_home_paged,
            commands::ytm::fetch_ytmusic_genres,
            commands::ytm::fetch_ytmusic_genre_page,
            commands::ytm::get_ytmusic_region,
            commands::ytm::set_ytmusic_region,
            commands::ytm::clear_ytmusic_region,
            commands::system::get_eq_presets,
            commands::system::get_loudness_gain,
            commands::system::get_spectrum_config,
            commands::spotify::get_spotify_playback_status,
            commands::ytm::fetch_ytmusic_radio,
            commands::ytm::fetch_ytmusic_podcasts_home,
            commands::ytm::fetch_ytmusic_podcast_show,
            commands::ytm::resolve_ytmusic_artist_quick,
            commands::system::fetch_image_base64,
            commands::search::fetch_deezer_api,
            updater::check_app_update,
            updater::download_and_apply_update,
            commands::settings::set_launch_on_login,
            commands::settings::get_launch_on_login,
            commands::library::log_play_event,
            commands::library::log_play_events,
            commands::library::get_play_events,
            commands::library::get_jump_back_in,
            commands::library::get_favourite_artists_recs,
            commands::library::get_recents_recs,
            commands::library::get_shelf_cache,
            commands::library::set_shelf_cache,
            commands::library::invalidate_shelf_cache,
            commands::library::save_shelf_snapshot,
            commands::library::get_shelf_snapshot,
            commands::library::forget_provider_snapshots,
            commands::library::compute_signal_weight,
            commands::library::build_top_mixes_cmd,
            commands::library::build_station_queue_cmd
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
