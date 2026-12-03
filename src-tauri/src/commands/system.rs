//! System commands: logs, asset scope, caches, yt-dlp / Hi-Fi status, Discord presence, URL opening, audio DSP config.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn choose_ytdlp_location(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, AppError> {
    let mut picker = app.dialog().file().set_title("Choose yt-dlp location");
    if cfg!(windows) {
        picker = picker.add_filter("Windows executables", &["exe"]);
    }
    let Some(selection) = picker.blocking_pick_file() else {
        return Ok(None);
    };
    let path = selection.into_path().map_err(|_| AppError::Unsupported("Choose a local executable.".into()))?;
    YtDlpStreamExtractor::configure_binary(&state.app_dir, &path).await
        .map(Some).map_err(AppError::Unsupported)
}

/// Audio extensions handled when the OS opens files with Sadda (double-click
/// / Open With) — mirrors the local-scanner formats. Sonora equivalent:
/// native `file://` opening + desktop entry (`remote` native file opening).
pub(crate) const AUDIO_FILE_EXTS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "oga", "opus", "wma", "aiff", "aif", "alac", "mp4",
    "webm",
];

pub(crate) fn is_audio_file_arg(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    let path = lower.split('?').next().unwrap_or(&lower);
    AUDIO_FILE_EXTS
        .iter()
        .any(|ext| path.ends_with(&format!(".{ext}")))
}

/// Settings key holding folders the user added to the library; they are
/// re-allowed in the asset-protocol scope at every start.
pub(crate) const ASSET_SCOPE_DIRS_KEY: &str = "asset_scope_dirs";

/// Let the webview load files under `dir` via the asset protocol. The static
/// scope in tauri.conf.json only covers the Music, Downloads and app-data
/// folders; library folders elsewhere are added here and remembered.
pub(crate) fn allow_asset_dir(app: &tauri::AppHandle, db: &DatabaseManager, dir: &std::path::Path) {
    if let Err(e) = app.asset_protocol_scope().allow_directory(dir, true) {
        warn!("[asset-scope] cannot allow '{}': {}", dir.display(), e);
        return;
    }
    let mut dirs: Vec<String> = db
        .get_setting(ASSET_SCOPE_DIRS_KEY)
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let entry = dir.to_string_lossy().to_string();
    if !dirs.contains(&entry) {
        dirs.push(entry);
        if let Ok(raw) = serde_json::to_string(&dirs) {
            db.save_setting(ASSET_SCOPE_DIRS_KEY, &raw);
        }
    }
}

/// Re-apply the remembered library folders (called once at startup).
pub(crate) fn restore_asset_dirs(app: &tauri::AppHandle, db: &DatabaseManager) {
    let dirs: Vec<String> = db
        .get_setting(ASSET_SCOPE_DIRS_KEY)
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    for dir in dirs {
        if let Err(e) = app.asset_protocol_scope().allow_directory(&dir, true) {
            warn!("[asset-scope] cannot restore '{}': {}", dir, e);
        }
    }
}

/// Let the webview load one file the OS asked us to open.
pub(crate) fn allow_asset_file(app: &tauri::AppHandle, path: &str) {
    let path = path.strip_prefix("file://").unwrap_or(path);
    if let Err(e) = app.asset_protocol_scope().allow_file(path) {
        warn!("[asset-scope] cannot allow file '{}': {}", path, e);
    }
}

/// Forward OS-opened audio files to the frontend (`open-audio-file` event).
/// Called from single-instance argv (Windows/Linux second launch) and
/// `RunEvent::Opened` (macOS + first launch everywhere).
pub(crate) fn emit_audio_files(app: &tauri::AppHandle, args: &[String]) {
    use tauri::Emitter;
    let files: Vec<String> = args
        .iter()
        .filter(|a| is_audio_file_arg(a))
        .cloned()
        .collect();
    if files.is_empty() {
        return;
    }
    for f in &files {
        allow_asset_file(app, f);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = app.emit("open-audio-file", files);
}

/// Audio files passed on first-launch argv (double-click / Open With when
/// the app wasn't running). Tauri v2 delivers these as plain process args,
/// so the frontend calls this once at boot. Later opens arrive via
/// single-instance → `open-audio-file` event.
#[tauri::command]
pub fn get_startup_audio_files(app: tauri::AppHandle) -> Vec<String> {
    let files: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--") && is_audio_file_arg(a))
        .collect();
    for f in &files {
        allow_asset_file(&app, f);
    }
    files
}

/// Absolute path of the rotating app log (`sadda.log`). The login screen's
/// “Open log folder” button passes this to the opener plugin.
#[tauri::command]
pub async fn get_log_dir(app: tauri::AppHandle) -> Result<String, AppError> {
    use tauri::Manager;
    app.path()
        .app_log_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| AppError::Io(e.to_string()))
}

/// Image disk-cache size (perf F1: shown in Settings next to Clear cache).
#[tauri::command]
pub fn image_cache_size(state: tauri::State<'_, AppState>) -> Result<(u64, u64), AppError> {
    let dir = state.app_dir.join("image_cache");
    Ok(dir_size(&dir))
}

pub(crate) fn dir_size(dir: &std::path::Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    files += 1;
                    bytes += meta.len();
                }
            }
        }
    }
    (bytes, files)
}

/// Image disk-cache clear (perf F1: Settings button). Wipes the dir and the
/// hot moka layer so the next paint re-fetches exactly once (deduped).
#[tauri::command]
pub async fn clear_image_cache(state: tauri::State<'_, AppState>) -> Result<(u64, u64), AppError> {
    let dir = state.app_dir.join("image_cache");
    let before = dir_size(&dir);
    if dir.exists() {
        // Remove contents, keep the dir (fetch path recreates as needed).
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    crate::cache_hot::image_invalidate_all().await;
    Ok(before)
}

/// Network reachability probe (Sonora `state/network.rs` parity, minimal):
/// TCP-connect to Spotify apResolve with a short timeout. Used by the UI to
/// distinguish offline-vs-error and to trigger session re-restore on reconnect.
#[tauri::command]
pub async fn network_status() -> Result<serde_json::Value, AppError> {
    let online = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        tokio::net::TcpStream::connect("apresolve.spotify.com:443"),
    )
    .await
    .map(|r| r.is_ok())
    .unwrap_or(false);
    Ok(serde_json::json!({ "online": online }))
}

/// yt-dlp status for Settings → Sources: whether it is available and which
/// version (the main YouTube playback dependency).
#[tauri::command]
pub async fn ytdlp_status(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, AppError> {
    let bin = YtDlpStreamExtractor::ensure_ytdlp_binary(&state.app_dir).await;
    let version = match &bin {
        Some(b) => YtDlpStreamExtractor::version(b).await,
        None => None,
    };
    // When the download failed, say why: "region_blocked" (GitHub answered
    // 403/451 — Syria, Iran, Cuba…), "unreachable" (timed out / no route) or
    // "failed". The UI turns this into a sentence instead of spinning.
    let failure = if bin.is_none() {
        YtDlpStreamExtractor::last_provision_failure()
    } else {
        None
    };
    Ok(serde_json::json!({
        "available": bin.is_some(),
        "version": version,
        "error": failure.map(|f| f.code()),
        "httpStatus": failure.and_then(|f| f.http_status()),
    }))
}

/// Update yt-dlp now (YouTube playback breaks when YouTube changes and yt-dlp
/// is outdated). Returns the version after the update.
#[tauri::command]
pub async fn ytdlp_update(state: tauri::State<'_, AppState>) -> Result<Option<String>, AppError> {
    let Some(bin) = YtDlpStreamExtractor::ensure_ytdlp_binary(&state.app_dir).await else {
        return Err(
            match YtDlpStreamExtractor::last_provision_failure() {
                Some(crate::ytdlp_stream::ProvisionFailure::RegionBlocked(status)) => {
                    AppError::Unsupported(format!(
                        "GitHub refused the yt-dlp download from this region (HTTP {status})"
                    ))
                }
                Some(crate::ytdlp_stream::ProvisionFailure::Unreachable) => {
                    AppError::Network("GitHub could not be reached to download yt-dlp".into())
                }
                _ => AppError::Unavailable("yt-dlp is not available".into()),
            },
        );
    };
    if !YtDlpStreamExtractor::self_update(&bin).await {
        return Err(AppError::Network(
            "yt-dlp could not update itself. Check your connection and try again.".into(),
        ));
    }
    let _ = std::fs::write(state.app_dir.join("yt-dlp.last-update"), b"");
    Ok(YtDlpStreamExtractor::version(&bin).await)
}

#[tauri::command]
pub async fn test_hifi_endpoint(raw_url: String) -> Result<serde_json::Value, AppError> {
    hifi_engine::HifiEngine::test_endpoint(&HTTP_CLIENT, &raw_url)
        .await
        .app_err()
}

#[tauri::command]
pub fn get_hifi_status() -> Result<serde_json::Value, AppError> {
    let base = crate::hifi_embedded::base_url().map(|s| s.to_string());
    let running = base.is_some();
    Ok(serde_json::json!({
        "running": running,
        "base_url": base,
    }))
}

#[tauri::command]
pub async fn ensure_hifi_running(state: tauri::State<'_, AppState>) -> Result<String, AppError> {
    // If already running, return existing URL instantly
    if let Some(url) = crate::hifi_embedded::base_url() {
        return Ok(url.to_string());
    }
    let dir = state.app_dir.clone();
    let db = state.db.clone();
    // Startup can take up to 10 s; never on the UI thread.
    run_blocking(move || {
        let country = {
            let c = db.get_setting("hifi_country").unwrap_or_default();
            if c.trim().is_empty() {
                "US".to_string()
            } else {
                c
            }
        };
        crate::hifi_embedded::apply_app_credentials(&db);
        let legacy = crate::hifi_embedded::resolve_legacy_token_path(&dir);
        crate::hifi_embedded::ensure_running(dir, country, legacy)
    })
    .await?
    .app_err()
}

#[tauri::command]
pub async fn resolve_hifi_track(
    raw_url: String,
    quality: String,
    title: String,
    artist: String,
    album: Option<String>,
) -> Result<Option<ResolvedTrack>, AppError> {
    Ok(hifi_engine::HifiEngine::resolve_hifi_stream(
        &HTTP_CLIENT,
        &raw_url,
        &quality,
        &title,
        &artist,
        album.as_deref(),
    )
    .await)
}

pub(crate) async fn prune_image_cache(dir: &std::path::Path) {
    // Keep cache strictly bounded (perf F1: approved 300 MB budget).
    const MAX_CACHE_BYTES: u64 = 300 * 1024 * 1024;
    const MAX_CACHE_FILES: usize = 10000;
    prune_dir(dir, MAX_CACHE_BYTES, MAX_CACHE_FILES);
}

pub(crate) fn prune_dir(dir: &std::path::Path, max_bytes: u64, max_files: usize) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut files: Vec<(std::path::PathBuf, std::time::SystemTime, u64)> = Vec::new();
        let mut total_size: u64 = 0;

        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    let size = meta.len();
                    total_size += size;
                    files.push((entry.path(), modified, size));
                }
            }
        }

        if total_size > max_bytes || files.len() > max_files {
            files.sort_by_key(|f| f.1); // Sort oldest modified first
            let to_remove = (files.len() / 4).max(1); // Evict oldest 25%
            for (path, _, _) in files.into_iter().take(to_remove) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

#[cfg(test)]
mod image_cache_tests {
    use super::*;

    fn temp_img_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("sadda_img_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn dir_size_counts_bytes_and_files() {
        let dir = temp_img_dir("size");
        std::fs::write(dir.join("a.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(dir.join("b.bin"), vec![0u8; 50]).unwrap();
        assert_eq!(dir_size(&dir), (150, 2));
        assert_eq!(dir_size(&dir.join("missing")), (0, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_evicts_oldest_quarter_over_cap() {
        let dir = temp_img_dir("prune");
        for i in 0..4 {
            std::fs::write(dir.join(format!("f{i}.bin")), vec![0u8; 10]).unwrap();
        }
        // 4 files x 10 B = 40 B over a 30 B cap -> evict oldest 25% (1 file).
        prune_dir(&dir, 30, 10000);
        let (bytes, files) = dir_size(&dir);
        assert_eq!(files, 3);
        assert!(bytes <= 30);
        // Under cap: nothing removed.
        prune_dir(&dir, 1024, 10000);
        assert_eq!(dir_size(&dir).1, 3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tauri::command]
pub async fn fetch_image_base64(
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<String, AppError> {
    let clean_url = url.trim();
    if clean_url.is_empty() {
        return Err(AppError::InvalidInput("Empty URL".into()));
    }
    // Never let the webview use this to probe the local network, except the
    // user's own Subsonic server (cover art often lives on the LAN).
    let host = http_url_host(clean_url)?;
    if is_private_host(&host) {
        let subsonic_host = state
            .db
            .get_setting("subsonic_server")
            .and_then(|s| http_url_host(s.trim()).ok());
        if subsonic_host.as_deref() != Some(host.as_str()) {
            return Err(AppError::InvalidInput(
                "refused local/private image url".into(),
            ));
        }
    }

    // 0. Hot moka cache (Sonora-port P6): sub-ms, no disk/IPC re-encode path change.
    // Stored as `content-type\nbytes` (same shape as the disk file).
    if let Some(payload) = crate::cache_hot::image_get(clean_url).await {
        if let Some(pos) = payload.iter().position(|&b| b == b'\n') {
            if let Ok(content_type) = std::str::from_utf8(&payload[..pos]) {
                let image_bytes = &payload[pos + 1..];
                if !image_bytes.is_empty() {
                    use base64::Engine;
                    let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
                    return Ok(format!("data:{};base64,{}", content_type, b64));
                }
            }
        }
    }

    // 1. Check persistent disk image cache
    let cache_dir = state.app_dir.join("image_cache");
    use md5::{Digest, Md5};
    let mut hasher = Md5::new();
    hasher.update(clean_url.as_bytes());
    let url_hash = hex::encode(hasher.finalize());
    let cache_file = cache_dir.join(format!("{}.bin", url_hash));

    if cache_file.exists() {
        if let Ok(file_bytes) = std::fs::read(&cache_file) {
            if let Some(pos) = file_bytes.iter().position(|&b| b == b'\n') {
                if let Ok(content_type) = std::str::from_utf8(&file_bytes[..pos]) {
                    let image_bytes = &file_bytes[pos + 1..];
                    if !image_bytes.is_empty() {
                        // Promote disk hit to hot cache for next time.
                        crate::cache_hot::image_insert(clean_url.to_string(), file_bytes.clone())
                            .await;
                        use base64::Engine;
                        let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
                        return Ok(format!("data:{};base64,{}", content_type, b64));
                    }
                }
            }
        }
    }

    // 2. Fetch from remote once
    debug!("[fetch_image_base64] Fetching remote image: {}", clean_url);
    let res = match HTTP_CLIENT
        .get(clean_url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .header(
            "Accept",
            "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        )
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return Err(AppError::from_http_status(r.status().as_u16(), "image fetch failed")),
        Err(e) => return Err(e.into()),
    };

    let content_type = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    let bytes = res.bytes().await?;

    // 3. Persist raw bytes to disk cache + hot moka (Sonora-port P6)
    std::fs::create_dir_all(&cache_dir).ok();
    let mut payload = content_type.as_bytes().to_vec();
    payload.push(b'\n');
    payload.extend_from_slice(&bytes);
    let _ = std::fs::write(&cache_file, &payload);
    crate::cache_hot::image_insert(clean_url.to_string(), payload).await;

    // 4. Background lightweight prune check
    let prune_dir = cache_dir.clone();
    tauri::async_runtime::spawn(async move {
        prune_image_cache(&prune_dir).await;
    });

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", content_type, b64))
}

#[tauri::command]
pub async fn update_discord_presence(
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    duration_sec: Option<u64>,
    position_sec: Option<u64>,
    is_playing: Option<bool>,
    is_soundcloud: Option<bool>,
    jam_code: Option<String>,
) -> Result<(), AppError> {
    DiscordService::update_presence(
        &title,
        &artist,
        album.as_deref(),
        cover_url.as_deref(),
        duration_sec,
        position_sec,
        is_playing.unwrap_or(true),
        is_soundcloud,
        jam_code.as_deref(),
    )
    .app_err()
}

#[tauri::command]
pub async fn clear_discord_presence() -> Result<(), AppError> {
    DiscordService::clear_presence().app_err()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), AppError> {
    // Defense in depth: the frontend gates this too, but the command is
    // reachable by name — never open non-http(s) or local/private targets.
    let url = url.trim();
    if is_private_host(&http_url_host(url)?) {
        return Err(AppError::InvalidInput("refused local/private url".into()));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| AppError::Unavailable(e.to_string()))
}

/// Lower-cased host of an http(s) URL (no port, brackets or userinfo).
/// Errors for any other scheme. Manual parse: no URL crate for one check.
pub(crate) fn http_url_host(url: &str) -> Result<String, String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .ok_or_else(|| "refused non-http(s) url".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = if let Some(v6) = host_port.strip_prefix('[') {
        v6.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    Ok(host.to_lowercase())
}

/// Loopback, private (RFC 1918), link-local / cloud-metadata, or empty host.
pub(crate) fn is_private_host(host: &str) -> bool {
    host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.starts_with("127.")
        || host == "::1"
        || host == "0.0.0.0"
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
        // IPv6 link-local / unique-local literals only (not domains like "fdroid.org").
        || (host.contains(':') && (host.starts_with("fe80:") || host.starts_with("fc") || host.starts_with("fd")))
        || is_private_172_16_31(host)
}

#[cfg(test)]
mod url_guard_tests {
    use super::{http_url_host, is_private_host};

    #[test]
    fn extracts_hosts() {
        assert_eq!(
            http_url_host("https://User@Example.com:8443/a?b").unwrap(),
            "example.com"
        );
        assert_eq!(http_url_host("http://[::1]:80/x").unwrap(), "::1");
        assert!(http_url_host("file:///etc/passwd").is_err());
    }

    #[test]
    fn classifies_private_hosts() {
        for h in [
            "localhost",
            "127.0.0.1",
            "10.1.2.3",
            "192.168.0.5",
            "172.20.0.1",
            "169.254.169.254",
            "::1",
            "fd00::1",
        ] {
            assert!(is_private_host(h), "{h} should be private");
        }
        for h in [
            "example.com",
            "fdroid.org",
            "fcbarcelona.com",
            "172.32.0.1",
            "8.8.8.8",
        ] {
            assert!(!is_private_host(h), "{h} should be public");
        }
    }
}

/// 172.16.0.0/12 range check without a URL crate.
pub(crate) fn is_private_172_16_31(host: &str) -> bool {
    let mut parts = host.split('.');
    if parts.next() != Some("172") {
        return false;
    }
    match parts.next().and_then(|second| second.parse::<u8>().ok()) {
        Some(second) => (16..=31).contains(&second),
        None => false,
    }
}

/// Sonora-port P8: 10-band EQ presets (31.25 Hz–16 kHz, ±12 dB).
#[tauri::command]
pub async fn get_eq_presets() -> Result<Vec<crate::audio_fx::EqPreset>, AppError> {
    Ok(crate::audio_fx::eq_presets())
}

/// Sonora-port P8: per-track loudness gain (`REFERENCE_LUFS=-14`, capped).
/// Frontend applies via WebAudio GainNode (no in-process decode needed).
#[tauri::command]
pub async fn get_loudness_gain(lufs: Option<f32>, peak: Option<f32>) -> Result<f32, AppError> {
    Ok(crate::audio_fx::loudness_gain(lufs, peak))
}

/// Sonora-port P8: spectrum config + log band edges (32 bars 100 Hz–6 kHz).
#[tauri::command]
pub async fn get_spectrum_config() -> Result<serde_json::Value, AppError> {
    Ok(serde_json::json!({
        "config": crate::audio_fx::spectrum_config(),
        "edges": crate::audio_fx::spectrum_edges(),
        "eqFreqs": crate::audio_fx::EQ_FREQS,
        "eqQ": crate::audio_fx::EQ_Q,
    }))
}
