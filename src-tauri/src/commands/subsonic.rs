//! Subsonic / OpenSubsonic server commands.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

/// Subsonic / OpenSubsonic source (Navidrome, Gonic, Airsonic…).
/// Credentials live in app settings (`subsonic_server` / `subsonic_user` /
/// `subsonic_pass`, gated by `subsonic_enabled`). Track ids are `sub_<id>`.
#[tauri::command]
pub async fn subsonic_test(server: String, user: String, pass: String) -> Result<bool, AppError> {
    Ok(
        subsonic::SubsonicService::ping(&HTTP_CLIENT, server.trim_end_matches('/'), &user, &pass)
            .await,
    )
}

#[tauri::command]
pub async fn subsonic_search(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<Track>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    Ok(subsonic::SubsonicService::search(&HTTP_CLIENT, &server, &user, &pass, &query).await)
}

#[tauri::command]
pub async fn subsonic_artists(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<SearchArtist>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    Ok(subsonic::SubsonicService::artists(&HTTP_CLIENT, &server, &user, &pass).await)
}

#[tauri::command]
pub async fn subsonic_artist_albums(
    state: tauri::State<'_, AppState>,
    artist_id: String,
) -> Result<Vec<SearchAlbum>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    Ok(
        subsonic::SubsonicService::artist_albums(&HTTP_CLIENT, &server, &user, &pass, &artist_id)
            .await,
    )
}

#[tauri::command]
pub async fn subsonic_scrobble(
    state: tauri::State<'_, AppState>,
    track_id: String,
) -> Result<bool, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(false);
    };
    let sid = track_id.trim_start_matches("sub_");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(subsonic::SubsonicService::scrobble(&HTTP_CLIENT, &server, &user, &pass, sid, now).await)
}

#[tauri::command]
pub async fn subsonic_album_tracks(
    state: tauri::State<'_, AppState>,
    album_id: String,
) -> Result<Vec<Track>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    Ok(
        subsonic::SubsonicService::album_tracks(&HTTP_CLIENT, &server, &user, &pass, &album_id)
            .await,
    )
}

/// Browse surface parity with Sonora `music/src/subsonic/client.rs`
/// (`getPlaylists` / `getPlaylist` / `getStarred2` / `star` / `unstar` /
/// `getSimilarSongs2`). Playlist ids are returned raw; the `sub_` namespace
/// only applies to the tracks inside them.
#[tauri::command]
pub async fn subsonic_get_playlists(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<subsonic::SubsonicPlaylist>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    Ok(subsonic::SubsonicService::playlists(&HTTP_CLIENT, &server, &user, &pass).await)
}

#[tauri::command]
pub async fn subsonic_get_playlist(
    state: tauri::State<'_, AppState>,
    playlist_id: String,
) -> Result<Option<subsonic::SubsonicPlaylistDetail>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(None);
    };
    Ok(subsonic::SubsonicService::playlist_tracks(
        &HTTP_CLIENT,
        &server,
        &user,
        &pass,
        &playlist_id,
    )
    .await)
}

#[tauri::command]
pub async fn subsonic_get_starred(
    state: tauri::State<'_, AppState>,
) -> Result<subsonic::SubsonicStarred, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(subsonic::SubsonicStarred::default());
    };
    Ok(subsonic::SubsonicService::starred(&HTTP_CLIENT, &server, &user, &pass).await)
}

#[tauri::command]
pub async fn subsonic_star(
    state: tauri::State<'_, AppState>,
    track_id: String,
    starred: bool,
) -> Result<bool, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(false);
    };
    let sid = track_id.trim_start_matches("sub_");
    Ok(
        subsonic::SubsonicService::set_starred(&HTTP_CLIENT, &server, &user, &pass, sid, starred)
            .await,
    )
}

#[tauri::command]
pub async fn subsonic_similar_songs(
    state: tauri::State<'_, AppState>,
    track_id: String,
    count: Option<u32>,
) -> Result<Vec<Track>, AppError> {
    let Some((server, user, pass)) = subsonic::creds(&state.db) else {
        return Ok(Vec::new());
    };
    let sid = track_id.trim_start_matches("sub_");
    Ok(subsonic::SubsonicService::similar_songs(
        &HTTP_CLIENT,
        &server,
        &user,
        &pass,
        sid,
        count.unwrap_or(10),
    )
    .await)
}
