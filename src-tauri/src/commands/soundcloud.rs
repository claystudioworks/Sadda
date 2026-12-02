//! SoundCloud commands (search, streams, user pages, PKCE sign-in).
//!
//! Moved out of lib.rs; `resolve_soundcloud_stream` has since gained a
//! time budget (see `SOUNDCLOUD_RESOLVE_BUDGET`).

use crate::*;

/// Longest the SoundCloud tier may take. soundcloud-rs sends its API calls
/// through a reqwest client with no timeout, so a SoundCloud API that never
/// answers used to hold the tier until the player's 30s deadline and the
/// engine tier (which finds most `sc_` tracks through yt-dlp in ~6s) never
/// ran. Past this budget the tier fails and the next tier gets the time.
const SOUNDCLOUD_RESOLVE_BUDGET: std::time::Duration = std::time::Duration::from_secs(10);

/// Run `fut`, or fail with `AppError::Timeout` once `budget` has passed.
pub(crate) async fn within_budget<T>(
    budget: std::time::Duration,
    what: &str,
    fut: impl std::future::Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    match tokio::time::timeout(budget, fut).await {
        Ok(result) => result,
        Err(_) => Err(AppError::Timeout(format!(
            "{what} gave no answer within {}s",
            budget.as_secs_f32()
        ))),
    }
}

#[tauri::command]
pub async fn resolve_soundcloud_stream(
    title: String,
    artist: String,
    track_id: Option<String>,
) -> Result<Option<String>, AppError> {
    let started = std::time::Instant::now();
    let result = within_budget(
        SOUNDCLOUD_RESOLVE_BUDGET,
        "SoundCloud",
        resolve_soundcloud_stream_inner(&title, &artist, track_id.as_deref()),
    )
    .await;
    if let Err(e) = &result {
        warn!(
            "[resolve_soundcloud_stream] '{}' by '{}' (track_id: {:?}) failed after {}ms: {}",
            title,
            artist,
            track_id,
            started.elapsed().as_millis(),
            e
        );
    }
    result
}

async fn resolve_soundcloud_stream_inner(
    title: &str,
    artist: &str,
    track_id: Option<&str>,
) -> Result<Option<String>, AppError> {
    debug!(
        "[resolve_soundcloud_stream] '{}' by '{}' (track_id: {:?})",
        title, artist, track_id
    );

    // If the user picked a specific SoundCloud track (sc_<id>), resolve that
    // EXACT track — no fuzzy search that could substitute a different song.
    if let Some(tid) = track_id {
        if tid.starts_with("sc_") {
            if let Some(url) =
                SoundCloudService::resolve_track_stream_verified(tid, title, artist).await
            {
                info!(
                    "[resolve_soundcloud_stream] '{}' by '{}' resolved (exact track {}) -> {}",
                    title, artist, tid, url
                );
                return Ok(Some(url));
            }
        }
    }

    // Fallback: verified search (never plays an unverified match).
    let resolved = SoundCloudService::resolve_audio_stream(title, artist).await;
    match &resolved {
        Some(url) => info!(
            "[resolve_soundcloud_stream] '{}' by '{}' resolved -> {}",
            title, artist, url
        ),
        None => warn!(
            "[resolve_soundcloud_stream] '{}' by '{}' returned None",
            title, artist
        ),
    }
    Ok(resolved)
}

#[tauri::command]
pub async fn search_soundcloud_tracks(query: String) -> Result<Vec<Track>, AppError> {
    debug!("[search_soundcloud_tracks] query='{}'", query);
    let result = SoundCloudService::search_tracks(&query).await;
    match &result {
        Ok(tracks) => info!(
            "[search_soundcloud_tracks] '{}' -> {} tracks",
            query,
            tracks.len()
        ),
        Err(e) => warn!("[search_soundcloud_tracks] '{}' failed: {}", query, e),
    }
    result.app_err()
}

#[tauri::command]
pub async fn search_soundcloud_playlists(query: String) -> Result<serde_json::Value, AppError> {
    SoundCloudService::search_playlists(&query).await.app_err()
}

#[tauri::command]
pub async fn search_soundcloud_users(query: String) -> Result<serde_json::Value, AppError> {
    SoundCloudService::search_users(&query).await.app_err()
}

#[tauri::command]
pub async fn get_soundcloud_stream_url(identifier: String) -> Result<String, AppError> {
    SoundCloudService::get_stream_url(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_track_details(
    identifier: String,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::get_track_details(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_playlist(identifier: String) -> Result<serde_json::Value, AppError> {
    SoundCloudService::get_playlist(&identifier).await.app_err()
}

#[tauri::command]
pub async fn get_soundcloud_user_tracks(identifier: String) -> Result<Vec<Track>, AppError> {
    SoundCloudService::get_user_tracks(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn download_soundcloud_track(
    identifier: String,
    destination: Option<String>,
    filename: Option<String>,
) -> Result<String, AppError> {
    SoundCloudService::download_track(&identifier, destination, filename)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_track_comments(
    identifier: String,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::get_track_comments(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_related_tracks(identifier: String) -> Result<Vec<Track>, AppError> {
    SoundCloudService::get_related_tracks(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_user_profile(
    identifier: String,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::get_user_profile(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_user_likes(identifier: String) -> Result<Vec<Track>, AppError> {
    SoundCloudService::get_user_likes(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn get_soundcloud_full_user_page(
    identifier: String,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::get_full_user_page(&identifier)
        .await
        .app_err()
}

#[tauri::command]
pub async fn search_soundcloud_tracks_filtered(
    query: String,
    genre: Option<String>,
) -> Result<Vec<Track>, AppError> {
    SoundCloudService::search_tracks_filtered(query, genre)
        .await
        .app_err()
}

#[tauri::command]
pub async fn fetch_my_soundcloud_library(
    oauth_token: String,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::fetch_my_soundcloud_library(&oauth_token)
        .await
        .app_err()
}

#[tauri::command]
pub async fn start_soundcloud_pkce_auth(
    app: tauri::AppHandle,
) -> Result<serde_json::Value, AppError> {
    SoundCloudService::start_pkce_auth_flow(&app)
        .await
        .app_err()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn a_hung_call_fails_with_timeout_once_the_budget_passes() {
        let started = std::time::Instant::now();
        let result: Result<Option<String>, AppError> = within_budget(
            Duration::from_millis(50),
            "SoundCloud",
            std::future::pending(),
        )
        .await;
        assert!(
            matches!(result, Err(AppError::Timeout(_))),
            "got {result:?}"
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn an_answer_inside_the_budget_passes_through() {
        let result = within_budget(Duration::from_secs(5), "SoundCloud", async {
            Ok::<_, AppError>(Some("https://example.invalid/a.mp3".to_string()))
        })
        .await;
        assert_eq!(
            result.unwrap().as_deref(),
            Some("https://example.invalid/a.mp3")
        );
    }
}
