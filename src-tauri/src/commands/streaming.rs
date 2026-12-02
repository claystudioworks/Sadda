//! Stream resolution commands: pick, probe, prefetch and cache the playable URL for a track.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

/// True when `url` is empty or points at this machine (loopback), i.e. it can
/// only refer to the legacy external Python sidecar or another local process.
/// Such overrides are ignored in favour of the in-process embedded Hi-Fi
/// server; only remote URLs are treated as intentional custom endpoints.
/// Handles scheme-less inputs like "127.0.0.1:8787" by trying with a dummy scheme (V6).
pub(crate) fn is_loopback_url(url: &str) -> bool {
    let u = url.trim();
    if u.is_empty() {
        return false;
    }
    for candidate in [u, &format!("http://{}", u)] {
        let host = candidate
            .split("://")
            .last()
            .unwrap_or(candidate)
            .split('/')
            .next()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("")
            .split('@')
            .next_back()
            .unwrap_or("")
            .to_ascii_lowercase();
        if host == "localhost"
            || host == "127.0.0.1"
            || host == "[::1]"
            || host == "::1"
            || host == "0.0.0.0"
        {
            return true;
        }
    }
    false
}

/// One stream-cache key for every caller (defined next to the engine).
pub(crate) use crate::sourced_track::make_inflight_key;

/// Wait for a primary in-flight resolve to populate the SQLite cache instead
/// of launching a duplicate resolve (thundering-herd guard).
/// Polls the cache (with probe) while `track_key` remains in `IN_FLIGHT`.
/// Returns `Some((url, headers_json))` when a playable cached entry appears.
pub(crate) async fn wait_for_primary_cache(
    db: &DatabaseManager,
    track_key: &str,
    title: &str,
    max_wait: std::time::Duration,
) -> Option<(String, String)> {
    let start = std::time::Instant::now();
    loop {
        if let Some((cached_url, headers_json)) = db.get_cached_stream(track_key, title) {
            let headers: std::collections::HashMap<String, String> =
                serde_json::from_str(&headers_json).unwrap_or_default();
            // Perf F3: unexpired expire= skips the probe (flagged, default OFF).
            if db.stream_cache_trusted(&cached_url)
                || crate::sourced_track::probe_stream_url(&cached_url, &headers).await
            {
                return Some((cached_url, headers_json));
            }
            warn!(
                "[inflight-dedup] cached stream for '{}' is dead — evicting",
                track_key
            );
            db.evict_stream_match(track_key);
        }
        // Primary finished (success or failure) and no playable cache appeared.
        let still_inflight = IN_FLIGHT.lock().await.contains_key(track_key);
        if !still_inflight {
            // One final re-check raced with the primary's cache write.
            if let Some((cached_url, headers_json)) = db.get_cached_stream(track_key, title) {
                let headers: std::collections::HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                if db.stream_cache_trusted(&cached_url)
                    || crate::sourced_track::probe_stream_url(&cached_url, &headers).await
                {
                    return Some((cached_url, headers_json));
                }
                db.evict_stream_match(track_key);
            }
            return None;
        }
        if start.elapsed() >= max_wait {
            return None;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

/// Detailed stream resolution result for the frontend quality badge.
#[derive(serde::Serialize)]
pub struct StreamResolution {
    pub url: String,
    pub source: String,
    pub quality: String,
    /// Per-track loudness for the WebAudio normalization GainNode.
    #[serde(default)]
    pub loudness_db: Option<f32>,
}

pub(crate) fn source_meta(rt: &models::ResolvedTrack) -> (String, String) {
    let s = rt.source_type.unwrap_or_default();
    (
        s.key().to_string(),
        if s.key() == "cache" {
            String::new()
        } else {
            s.quality_label().to_string()
        },
    )
}

#[tauri::command]
pub async fn resolve_audio_stream_detailed(
    state: tauri::State<'_, AppState>,
    title: String,
    artist: String,
    album: Option<String>,
    duration_sec: Option<u32>,
    track_id: Option<String>,
) -> Result<Option<StreamResolution>, AppError> {
    // Music-video ids play the album audio instead (before the cache key).
    let track_id = crate::sourced_track::song_track_id(
        &HTTP_CLIENT,
        &title,
        &artist,
        album.as_deref(),
        duration_sec,
        track_id,
    )
    .await;
    let track_key = make_inflight_key(&title, &artist, track_id.as_deref());

    // Dedup: a duplicate caller waits for the primary resolve to populate
    // the cache and returns it — it never launches a second resolve.
    {
        let mut inflight = IN_FLIGHT.lock().await;
        if inflight.contains_key(&track_key) {
            drop(inflight);
            // Fast path: playable cache already exists.
            if let Some((cached_url, headers_json, cached_source)) =
                state.db.get_cached_stream_with_source(&track_key, &title)
            {
                let headers: std::collections::HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                // Perf F3: unexpired expire= skips the probe (flagged, default OFF).
                if state.db.stream_cache_trusted(&cached_url)
                    || crate::sourced_track::probe_stream_url(&cached_url, &headers).await
                {
                    let proxied = StreamProxy::get_proxied_url_with_headers(
                        state.proxy_port,
                        &cached_url,
                        &headers,
                    );
                    let quality = models::StreamSource::from_key(&cached_source)
                        .quality_label()
                        .to_string();
                    return Ok(Some(StreamResolution {
                        url: proxied,
                        source: cached_source,
                        quality,
                        loudness_db: None,
                    }));
                }
                warn!(
                    "[resolve_audio_stream_detailed] cached stream for '{}' is dead — evicting",
                    track_key
                );
                state.db.evict_stream_match(&track_key);
            }
            // Wait for the primary (up to 15s) instead of duplicate-resolving.
            if let Some((cached_url, headers_json)) = wait_for_primary_cache(
                &state.db,
                &track_key,
                &title,
                std::time::Duration::from_secs(15),
            )
            .await
            {
                let headers: std::collections::HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                let cached_source = state
                    .db
                    .get_cached_stream_with_source(&track_key, &title)
                    .map(|(_, _, s)| s)
                    .unwrap_or_default();
                let proxied = StreamProxy::get_proxied_url_with_headers(
                    state.proxy_port,
                    &cached_url,
                    &headers,
                );
                let quality = models::StreamSource::from_key(&cached_source)
                    .quality_label()
                    .to_string();
                return Ok(Some(StreamResolution {
                    url: proxied,
                    source: cached_source,
                    quality,
                    loudness_db: None,
                }));
            }
            debug!("[resolve_audio_stream_detailed] duplicate waited for primary '{}' — no cache, returning None", track_key);
            return Ok(None);
        } else {
            inflight.insert(track_key.clone(), ());
        }
    }

    let resolved = SourcedTrackEngine::resolve_audio_stream(
        &HTTP_CLIENT,
        Some(&state.db),
        &state.app_dir,
        &title,
        &artist,
        album.as_deref(),
        duration_sec,
        track_id.as_deref(),
    )
    .await;

    IN_FLIGHT.lock().await.remove(&track_key);

    match resolved {
        Some(rt) => {
            info!(
                "[resolve_audio_stream_detailed] '{}' by '{}' resolved via {:?}",
                title, artist, rt.source_type
            );
            let (source, mut quality) = source_meta(&rt);
            let url = if rt.stream_url.starts_with("http://")
                || rt.stream_url.starts_with("https://")
            {
                StreamProxy::get_proxied_url_with_headers(
                    state.proxy_port,
                    &rt.stream_url,
                    &rt.headers,
                )
            } else if rt.stream_url.contains("stream_cache") && rt.stream_url.ends_with(".m4a") {
                // P4b progressive file → Range-served proxy URL.
                StreamProxy::get_proxied_local_url(state.proxy_port, &rt.stream_url)
            } else {
                rt.stream_url.clone()
            };
            if !url.starts_with("http") {
                quality = "Local File".to_string();
            }
            Ok(Some(StreamResolution {
                url,
                source,
                quality,
                loudness_db: rt.loudness_db,
            }))
        }
        None => Ok(None),
    }
}

/// 30-second preview fallback (iTunes Search + Deezer, both keyless public
/// APIs). Used when full-track resolution fails everywhere: a preview beats
/// a skip. URLs are proxied so WebAudio CORS always passes. Title must match
/// (normalized contains); duration within 25s when known.
#[tauri::command]
pub async fn resolve_preview_url(
    state: tauri::State<'_, AppState>,
    title: String,
    artist: String,
    duration_sec: Option<u32>,
) -> Result<Option<String>, AppError> {
    if let Some(url) =
        preview_lookup::preview_url(&HTTP_CLIENT, &title, &artist, duration_sec).await
    {
        Ok(Some(StreamProxy::get_proxied_url(state.proxy_port, &url)))
    } else {
        Ok(None)
    }
}

/// Forget every cached resolution of a track the player failed to play
/// (docs/PLAYBACK_FAILURES.md, "cache corruption or staleness"): the hot
/// cache (served with no probe for 6h), the SQLite row and the progressive
/// file. Without this, the player's re-resolve got the same dead URL back
/// and recovery could never reach another source.
#[tauri::command]
pub async fn evict_stream_cache(
    state: tauri::State<'_, AppState>,
    title: String,
    artist: String,
    track_id: Option<String>,
) -> Result<(), AppError> {
    // Same id playback resolved (album audio of a music video; memoized).
    let track_id =
        crate::sourced_track::song_track_id(&HTTP_CLIENT, &title, &artist, None, None, track_id)
            .await;
    let track_key = make_inflight_key(&title, &artist, track_id.as_deref());
    state.db.evict_stream_match(&track_key);
    crate::cache_hot::stream_invalidate(&track_key).await;
    sourced_track::forget_verified_streams();
    if let Some(vid) = sourced_track::vid_from_track_id(track_id.as_deref()) {
        progressive::evict(&state.app_dir, &vid).await;
    }
    info!(
        "[evict_stream_cache] dropped cached stream for '{}'",
        track_key
    );
    Ok(())
}

#[tauri::command]
pub async fn resolve_audio_stream(
    state: tauri::State<'_, AppState>,
    title: String,
    artist: String,
    album: Option<String>,
    duration_sec: Option<u32>,
    track_id: Option<String>,
) -> Result<Option<String>, AppError> {
    debug!(
        "[resolve_audio_stream] '{}' by '{}' (album: {:?}, dur: {:?}, id: {:?})",
        title, artist, album, duration_sec, track_id
    );

    // Music-video ids play the album audio instead (before the cache key).
    let track_id = crate::sourced_track::song_track_id(
        &HTTP_CLIENT,
        &title,
        &artist,
        album.as_deref(),
        duration_sec,
        track_id,
    )
    .await;
    // Dedup: duplicates wait for the primary resolve instead of launching a
    // second engine resolve (prevents N concurrent yt-dlp subprocesses).
    let track_key = make_inflight_key(&title, &artist, track_id.as_deref());
    {
        let mut inflight = IN_FLIGHT.lock().await;
        if inflight.contains_key(&track_key) {
            debug!(
                "[resolve_audio_stream] duplicate waiting for primary '{}'",
                track_key
            );
            drop(inflight);
            if let Some((cached_url, headers_json)) = state.db.get_cached_stream(&track_key, &title)
            {
                let headers: std::collections::HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                // Perf F3: unexpired expire= skips the probe (flagged, default OFF).
                if state.db.stream_cache_trusted(&cached_url)
                    || crate::sourced_track::probe_stream_url(&cached_url, &headers).await
                {
                    return Ok(Some(StreamProxy::get_proxied_url_with_headers(
                        state.proxy_port,
                        &cached_url,
                        &headers,
                    )));
                }
                warn!(
                    "[resolve_audio_stream] cached stream for '{}' is dead — evicting",
                    track_key
                );
                state.db.evict_stream_match(&track_key);
            }
            // Wait for the primary (up to 15s); never duplicate-resolve.
            if let Some((cached_url, headers_json)) = wait_for_primary_cache(
                &state.db,
                &track_key,
                &title,
                std::time::Duration::from_secs(15),
            )
            .await
            {
                let headers: std::collections::HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                return Ok(Some(StreamProxy::get_proxied_url_with_headers(
                    state.proxy_port,
                    &cached_url,
                    &headers,
                )));
            }
            debug!("[resolve_audio_stream] duplicate waited for primary '{}' — no cache, returning None", track_key);
            return Ok(None);
        } else {
            inflight.insert(track_key.clone(), ());
        }
    }

    let resolved = SourcedTrackEngine::resolve_audio_stream(
        &HTTP_CLIENT,
        Some(&state.db),
        &state.app_dir,
        &title,
        &artist,
        album.as_deref(),
        duration_sec,
        track_id.as_deref(),
    )
    .await;

    // Remove in-flight marker
    IN_FLIGHT.lock().await.remove(&track_key);

    match &resolved {
        Some(rt) => info!(
            "[resolve_audio_stream] '{}' by '{}' resolved -> {}",
            title, artist, rt.stream_url
        ),
        None => warn!(
            "[resolve_audio_stream] '{}' by '{}' returned None",
            title, artist
        ),
    }

    if let Some(rt) = resolved {
        if rt.stream_url.starts_with("http://") || rt.stream_url.starts_with("https://") {
            Ok(Some(StreamProxy::get_proxied_url_with_headers(
                state.proxy_port,
                &rt.stream_url,
                &rt.headers,
            )))
        } else if rt.stream_url.contains("stream_cache") && rt.stream_url.ends_with(".m4a") {
            Ok(Some(StreamProxy::get_proxied_local_url(
                state.proxy_port,
                &rt.stream_url,
            )))
        } else {
            Ok(Some(rt.stream_url))
        }
    } else {
        Ok(None)
    }
}

/// Whether warming the YouTube engine cache helps this track.
///
/// SoundCloud tracks (`sc_…`) play through `resolve_soundcloud_stream`; the
/// engine only runs for them if SoundCloud fails. Prefetching them through
/// the engine meant a YouTube Music search plus a ~6 s yt-dlp search per
/// queued SoundCloud track, in the background while another track started:
/// 188 such prefetches in three days of the app log, 135 failed and 151 of
/// their yt-dlp results rejected as another song.
pub(crate) fn prefetch_uses_engine(track_id: Option<&str>) -> bool {
    !track_id.is_some_and(|id| id.trim_start().starts_with("sc_"))
}

#[cfg(test)]
mod prefetch_routing_tests {
    use super::prefetch_uses_engine;

    #[test]
    fn soundcloud_tracks_are_not_prefetched_through_the_youtube_engine() {
        assert!(!prefetch_uses_engine(Some("sc_403912362")));
        assert!(!prefetch_uses_engine(Some("  sc_403912362")));
        assert!(prefetch_uses_engine(Some("yt_MWHpoJT3qK4")));
        assert!(prefetch_uses_engine(Some("sp_3lgjjibjvbpoeuycyqujby")));
        assert!(prefetch_uses_engine(None), "name-only tracks resolve through the engine");
    }
}

/// Fire-and-forget prefetch: resolves a track's stream URL in the background
/// and stores the result in the SQLite cache so the next `resolve_audio_stream`
/// call returns instantly. Returns immediately (always succeeds).
#[tauri::command]
pub async fn prefetch_audio_stream(
    state: tauri::State<'_, AppState>,
    title: String,
    artist: String,
    track_id: Option<String>,
    album: Option<String>,
    duration_sec: Option<u32>,
) -> Result<(), AppError> {
    debug!(
        "[prefetch_audio_stream] '{}' by '{}' (id: {:?})",
        title, artist, track_id
    );
    if !prefetch_uses_engine(track_id.as_deref()) {
        debug!("[prefetch_audio_stream] SoundCloud track: plays via SoundCloud, nothing to warm");
        return Ok(());
    }
    // Warm the id playback will ask for: the album audio of a music video.
    let track_id = crate::sourced_track::song_track_id(
        &HTTP_CLIENT,
        &title,
        &artist,
        album.as_deref(),
        duration_sec,
        track_id,
    )
    .await;
    let track_key = make_inflight_key(&title, &artist, track_id.as_deref());

    // Skip if already cached or already in-flight
    if state.db.get_cached_stream(&track_key, &title).is_some() {
        debug!("[prefetch_audio_stream] already cached, skipping");
        return Ok(());
    }
    {
        let inflight = IN_FLIGHT.lock().await;
        if inflight.contains_key(&track_key) {
            debug!("[prefetch_audio_stream] resolve already in-flight, skipping duplicate");
            return Ok(());
        }
    }

    // Clone everything needed for the background task
    let db = Arc::clone(&state.db);
    let app_dir = state.app_dir.clone();
    let title2 = title.clone();
    let artist2 = artist.clone();
    let album2 = album.clone();
    let track_id2 = track_id.clone();

    tauri::async_runtime::spawn(async move {
        // Register in-flight
        IN_FLIGHT.lock().await.insert(track_key.clone(), ());

        // If we have a YouTube track ID, skip the YTM search and go straight
        // to the player API — even faster.
        let resolved = if let Some(ref tid) = track_id2 {
            if tid.starts_with("yt_") {
                // Video ids can contain `_`: never split the track id on it.
                let vid = crate::sourced_track::video_id_from_yt_track_id(tid)
                    .unwrap_or_else(|| tid.trim_start_matches("yt_"));
                SourcedTrackEngine::resolve_by_video_id(
                    Some(&db),
                    &app_dir,
                    vid,
                    &title2,
                    &artist2,
                    track_id2.as_deref(),
                )
                .await
            } else {
                SourcedTrackEngine::resolve_audio_stream(
                    &HTTP_CLIENT,
                    Some(&db),
                    &app_dir,
                    &title2,
                    &artist2,
                    album2.as_deref(),
                    duration_sec,
                    track_id2.as_deref(),
                )
                .await
            }
        } else {
            SourcedTrackEngine::resolve_audio_stream(
                &HTTP_CLIENT,
                Some(&db),
                &app_dir,
                &title2,
                &artist2,
                album2.as_deref(),
                duration_sec,
                None,
            )
            .await
        };

        IN_FLIGHT.lock().await.remove(&track_key);

        match resolved {
            Some(_) => info!(
                "[prefetch_audio_stream] warm-up complete for '{}'",
                track_key
            ),
            None => warn!("[prefetch_audio_stream] warm-up failed for '{}'", track_key),
        }
    });

    Ok(())
}

/// Unified resolver for YouTube, YouTube Music, and Bandcamp. Returns the
/// normalized track (title/artist/thumbnail/duration), the direct media URL,
/// and the yt-dlp-provided HTTP headers so the player can stream googlevideo
/// URLs without being throttled/blocked.
#[tauri::command]
pub async fn resolve_stream_url(
    state: tauri::State<'_, AppState>,
    video_url: String,
    verify: Option<bool>,
    title: Option<String>,
    artist: Option<String>,
    duration_sec: Option<u32>,
    cookies_from_browser: Option<String>,
) -> Result<ResolvedTrack, AppError> {
    debug!(
        "[resolve_stream_url] url='{}' verify={:?}",
        video_url, verify
    );
    // Playback of a library track sends the song: a music-video URL plays
    // that song's album audio instead (link import sends none, unchanged).
    let mut video_url = video_url;
    if let (Some(t), Some(a)) = (title.as_deref(), artist.as_deref()) {
        if let Some(vid) = crate::sourced_track::video_id_from_watch_url(&video_url) {
            if let Some(c) =
                crate::sourced_track::song_counterpart(&HTTP_CLIENT, vid, t, a, None, duration_sec)
                    .await
            {
                video_url = format!("https://www.youtube.com/watch?v={}", c.video_id);
            }
        }
    }
    let browser = cookies_from_browser.as_deref().map(str::trim).filter(|s| matches!(*s, "chrome" | "chromium" | "edge" | "firefox" | "brave" | "opera" | "vivaldi" | "safari"));
    if cookies_from_browser.is_some() && browser.is_none() {
        return Err(AppError::InvalidInput("unsupported browser cookie source".into()));
    }
    let mut rt = YtDlpStreamExtractor::resolve_stream_url(&state.app_dir, &video_url, browser).await?; // StreamError -> AppError keeps typed failures
                                                                                              // Playback callers ask for a verified URL. yt-dlp can exit successfully
                                                                                              // with a googlevideo URL that answers 403 (PO token minted for another
                                                                                              // session/client): handing that to the player only produced a
                                                                                              // "Format error", a refresh that re-ran the same yt-dlp path (same 403),
                                                                                              // and a skip, while the engine tier (which probes) could play the same
                                                                                              // video. Probe here like the engine does; on rejection fail fast so the
                                                                                              // chain moves on. `probe_stream_url` also drops a suspect PO token.
                                                                                              // Metadata-only callers (link import) leave `verify` unset.
    if verify.unwrap_or(false)
        && (rt.stream_url.starts_with("http://") || rt.stream_url.starts_with("https://"))
        && !crate::sourced_track::probe_stream_url(&rt.stream_url, &rt.headers).await
    {
        warn!(
            "[resolve_stream_url] '{}' resolved but the stream URL failed the probe — refusing it so the next tier can try",
            video_url
        );
        return Err(AppError::StreamExpired(format!(
            "stream URL for {video_url} was rejected by the host"
        )));
    }
    if rt.stream_url.starts_with("http://") || rt.stream_url.starts_with("https://") {
        rt.stream_url = StreamProxy::get_proxied_url_with_headers(
            state.proxy_port,
            &rt.stream_url,
            &rt.headers,
        );
    }
    info!(
        "[resolve_stream_url] '{}' -> source={} title='{}' by '{}'",
        video_url, rt.source, rt.title, rt.artist
    );
    Ok(rt)
}
