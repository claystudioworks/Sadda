//! YouTube Music browse commands (home, artist/album pages, charts, podcasts, region).
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

#[tauri::command]
pub async fn fetch_ytmusic_artist_page(artist: String) -> Result<ArtistPageData, AppError> {
    debug!("[fetch_ytmusic_artist_page] artist='{}'", artist);
    YtMusicEngine::fetch_artist_page_data(&HTTP_CLIENT, &artist)
        .await
        .ok_or_else(|| format!("Failed to fetch artist page for '{}'", artist))
        .app_err()
}

#[tauri::command]
pub async fn fetch_ytmusic_album_page(
    state: tauri::State<'_, AppState>,
    browse_id: String,
    artist: Option<String>,
    album: Option<String>,
) -> Result<AlbumPageData, AppError> {
    debug!(
        "[fetch_ytmusic_album_page] browse_id='{}', artist={:?}, album={:?}",
        browse_id, artist, album
    );

    if browse_id.starts_with("tidal_") {
        let mut hifi_url = state.db.get_setting("hifi_url").unwrap_or_default();
        if is_loopback_url(&hifi_url) {
            hifi_url.clear();
        }
        if hifi_url.trim().is_empty() {
            hifi_url = hifi_embedded::base_url()
                .map(|s| s.to_string())
                .unwrap_or_default();
        }
        if !hifi_url.trim().is_empty() {
            if let Some(alb_data) =
                hifi_engine::HifiEngine::fetch_tidal_album(&HTTP_CLIENT, &hifi_url, &browse_id)
                    .await
            {
                return Ok(alb_data);
            }
        }
    }

    YtMusicEngine::fetch_album_page_data(
        &HTTP_CLIENT,
        &browse_id,
        artist.as_deref(),
        album.as_deref(),
    )
    .await
    .ok_or_else(|| format!("Failed to fetch album page for '{}'", browse_id))
    .app_err()
}

#[tauri::command]
pub async fn fetch_ytmusic_explore_charts(
    country: Option<String>,
) -> Result<ExploreChartsData, AppError> {
    debug!("[fetch_ytmusic_explore_charts] country={:?}", country);
    YtMusicEngine::fetch_explore_charts(&HTTP_CLIENT, country.as_deref())
        .await
        .ok_or_else(|| "Failed to fetch explore charts".to_string())
        .app_err()
}

/// Quick artist profile resolution for the UserContext follow enrichment.
#[tauri::command]
pub async fn resolve_ytmusic_artist_quick(
    name: String,
) -> Result<Option<serde_json::Value>, AppError> {
    debug!("[resolve_ytmusic_artist_quick] name='{}'", name);
    Ok(YtMusicEngine::resolve_artist_quick(&HTTP_CLIENT, &name).await)
}

/// Home / New Releases sections from the `ytmusic-rs` crate (used by the
/// frontend New Releases page instead of the npm `ytmusic-api` package).
#[tauri::command]
pub async fn fetch_ytmusic_home() -> Result<Vec<serde_json::Value>, AppError> {
    debug!("[fetch_ytmusic_home]");
    YtMusicEngine::fetch_home_data(&HTTP_CLIENT)
        .await
        .ok_or_else(|| "Failed to fetch YT Music home sections".to_string())
        .app_err()
}

/// Sonora-port P5: paginated country-aware home (`FEmusic_home` + 8
/// continuations, mixes included server-driven). Cached 30 min per `gl`.
/// Prefer this over `fetch_ytmusic_home` for the dynamic mixes rail.
#[tauri::command]
pub async fn fetch_ytmusic_home_paged() -> Result<Vec<serde_json::Value>, AppError> {
    debug!("[fetch_ytmusic_home_paged] gl={}", crate::region::gl());
    YtMusicEngine::fetch_home_paged(&HTTP_CLIENT)
        .await
        .ok_or_else(|| "Failed to fetch YT Music home (paged)".to_string())
        .app_err()
}

/// Sonora-port P5: `FEmusic_moods_and_genres` list (id + name).
#[tauri::command]
pub async fn fetch_ytmusic_genres() -> Result<Vec<serde_json::Value>, AppError> {
    debug!("[fetch_ytmusic_genres] gl={}", crate::region::gl());
    YtMusicEngine::fetch_genres(&HTTP_CLIENT)
        .await
        .ok_or_else(|| "Failed to fetch YT Music genres".to_string())
        .app_err()
}

/// Sonora-port P5: one genre page (`FEmusic_moods_and_genres_category`).
#[tauri::command]
pub async fn fetch_ytmusic_genre_page(params: String) -> Result<Vec<serde_json::Value>, AppError> {
    debug!("[fetch_ytmusic_genre_page] params_len={}", params.len());
    YtMusicEngine::fetch_genre_page(&HTTP_CLIENT, &params)
        .await
        .ok_or_else(|| "Failed to fetch YT Music genre page".to_string())
        .app_err()
}

/// Sonora-port P5: current InnerTube region (`hl`, `gl`).
#[tauri::command]
pub async fn get_ytmusic_region() -> Result<serde_json::Value, AppError> {
    let (hl, gl) = crate::region::current();
    Ok(serde_json::json!({ "hl": hl, "gl": gl }))
}

/// Sonora-port P5: override InnerTube region, e.g. ("ar", "LB").
/// Empty strings are ignored. Takes effect immediately (caches are keyed per `gl`).
#[tauri::command]
pub async fn set_ytmusic_region(hl: String, gl: String) -> Result<serde_json::Value, AppError> {
    crate::region::set_region(hl, gl);
    let (hl, gl) = crate::region::current();
    Ok(serde_json::json!({ "hl": hl, "gl": gl }))
}

/// Clear the InnerTube region override (back to automatic detection).
#[tauri::command]
pub async fn clear_ytmusic_region() -> Result<serde_json::Value, AppError> {
    crate::region::clear_override();
    let (hl, gl) = crate::region::current();
    Ok(serde_json::json!({ "hl": hl, "gl": gl }))
}

#[tauri::command]
pub async fn fetch_ytmusic_radio(video_id: String) -> Result<Vec<Track>, AppError> {
    debug!("[fetch_ytmusic_radio] video_id='{}'", video_id);
    YtMusicEngine::fetch_track_radio(&HTTP_CLIENT, &video_id)
        .await
        .ok_or_else(|| format!("Failed to generate radio for '{}'", video_id))
        .app_err()
}

#[tauri::command]
pub async fn fetch_ytmusic_podcasts_home() -> Result<PodcastsHomeData, AppError> {
    debug!("[fetch_ytmusic_podcasts_home]");
    YtMusicEngine::fetch_podcasts_home(&HTTP_CLIENT)
        .await
        .ok_or_else(|| "Failed to fetch YouTube Music podcasts home".to_string())
        .app_err()
}

#[tauri::command]
pub async fn fetch_ytmusic_podcast_show(browse_id: String) -> Result<PodcastShow, AppError> {
    debug!("[fetch_ytmusic_podcast_show] browse_id='{}'", browse_id);
    YtMusicEngine::fetch_podcast_show_details(&HTTP_CLIENT, &browse_id)
        .await
        .ok_or_else(|| format!("Failed to fetch podcast show for '{}'", browse_id))
        .app_err()
}
