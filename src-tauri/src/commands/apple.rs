//! Apple Music catalogue commands and the read-only catalog bridge.

use crate::*;

/// Apple Music browse (P11 scaffold; preview-only playback — see
/// `apple_music.rs` module docs for the Widevine CDM TODO). Auth is the
/// web player's public bearer + optional `media-user-token`, mirroring
/// Sonora `crates/music/src/apple/{auth,client}.rs`.
pub(crate) async fn apple_client(
    state: &tauri::State<'_, AppState>,
) -> Option<apple_music::AppleClient> {
    let auth = apple_music::AppleAuth::from_db_or_scrape(&state.db, &HTTP_CLIENT).await?;
    let storefront = state.db.get_setting("apple_storefront");
    Some(apple_music::AppleClient::new(
        HTTP_CLIENT.clone(),
        auth,
        storefront,
    ))
}

#[tauri::command]
pub async fn apple_search(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<apple_music::AppleSearchResults, AppError> {
    let Some(client) = apple_client(&state).await else {
        return Ok(apple_music::AppleSearchResults::default());
    };
    let mut results = client.search(&query).await;
    // Preview fallback for any song hit without an official preview.
    for track in results.songs.iter_mut() {
        let (title, artist) = (track.t.clone(), track.a.clone());
        apple_music::ensure_preview(&HTTP_CLIENT, track, &title, &artist).await;
    }
    Ok(results)
}

#[tauri::command]
pub async fn apple_album(
    state: tauri::State<'_, AppState>,
    album_id: String,
) -> Result<Vec<Track>, AppError> {
    let Some(client) = apple_client(&state).await else {
        return Ok(Vec::new());
    };
    let mut tracks = client.album_tracks(&album_id).await;
    for track in tracks.iter_mut() {
        let (title, artist) = (track.t.clone(), track.a.clone());
        apple_music::ensure_preview(&HTTP_CLIENT, track, &title, &artist).await;
    }
    Ok(tracks)
}

#[tauri::command]
pub async fn apple_playlist(
    state: tauri::State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<Track>, AppError> {
    let Some(client) = apple_client(&state).await else {
        return Ok(Vec::new());
    };
    let mut tracks = client.playlist_tracks(&playlist_id).await;
    for track in tracks.iter_mut() {
        let (title, artist) = (track.t.clone(), track.a.clone());
        apple_music::ensure_preview(&HTTP_CLIENT, track, &title, &artist).await;
    }
    Ok(tracks)
}

#[tauri::command]
pub async fn apple_playback_status(
) -> Result<crate::spotify_playback::SpotifyPlaybackStatus, AppError> {
    Ok(apple_music::playback_status())
}

/// The complete read-only catalog surface shipped by sync-fm 0.0.6:
/// search/hints/suggestions, and resource get/relationship/view requests.
#[tauri::command]
pub async fn apple_catalog(
    state: tauri::State<'_, AppState>,
    resource: String,
    id: Option<String>,
    relationship: Option<String>,
    view: Option<String>,
    query: std::collections::BTreeMap<String, String>,
) -> Result<serde_json::Value, AppError> {
    let client = apple_client(&state).await.ok_or_else(|| {
        AppError::Unavailable(
            "Apple Music catalog is disabled or its token could not be read".into(),
        )
    })?;
    client
        .catalog_json(
            &resource,
            id.as_deref(),
            relationship.as_deref(),
            view.as_deref(),
            &query,
        )
        .await
}

#[tauri::command]
pub async fn apple_verify_token(state: tauri::State<'_, AppState>) -> Result<bool, AppError> {
    let client = apple_client(&state).await.ok_or_else(|| {
        AppError::Unavailable(
            "Apple Music catalog is disabled or its token could not be read".into(),
        )
    })?;
    client.verify_token().await
}
