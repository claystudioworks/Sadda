//! Spotify commands (Web API, Sonora session, PKCE sign-in, playback status).
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

/// Spotify app credentials: runtime app settings first (`spotify_client_id` /
/// `spotify_client_secret`, set from the Spotify login screen), build-time env
/// (`SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`) as fallback.
pub(crate) fn spotify_api_creds(db: &DatabaseManager) -> (String, String) {
    let id = db
        .get_setting("spotify_client_id")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("SPOTIFY_CLIENT_ID")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_default();
    let secret = db
        .get_setting("spotify_client_secret")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("SPOTIFY_CLIENT_SECRET")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_default();
    (id, secret)
}

#[tauri::command]
pub async fn fetch_spotify_artist(artist_id: String) -> Result<ArtistPageData, AppError> {
    debug!("[fetch_spotify_artist] artist_id='{}'", artist_id);
    match SpotifyWebService::fetch_spotify_artist_discography(&HTTP_CLIENT, &artist_id).await {
        Ok(data) => Ok(data),
        Err(spotify_err) => {
            // Name-keyed lookups ("Björk", "Death in June") fall back to
            // YouTube Music so the page loads with no Spotify credentials
            // (the anonymous token is frequently 403'd). Spotify IDs (22
            // alphanumerics) can't map to a YTM query — return the error.
            let looks_like_id =
                artist_id.len() == 22 && artist_id.chars().all(|c| c.is_alphanumeric());
            if !looks_like_id {
                if let Some(data) =
                    YtMusicEngine::fetch_artist_page_data(&HTTP_CLIENT, &artist_id).await
                {
                    info!(
                        "[fetch_spotify_artist] Spotify failed, YTM fallback served '{}'",
                        artist_id
                    );
                    return Ok(data);
                }
            }
            Err(spotify_err.into())
        }
    }
}

#[tauri::command]
pub async fn fetch_spotify_playlist(playlist_id: String) -> Result<Vec<Track>, AppError> {
    debug!("[fetch_spotify_playlist] id='{}'", playlist_id);
    let tracks = SpotifyWebService::fetch_playlist_tracks(&HTTP_CLIENT, &playlist_id).await;
    info!(
        "[fetch_spotify_playlist] '{}' -> {} tracks",
        playlist_id,
        tracks.len()
    );
    Ok(tracks)
}

#[tauri::command]
pub async fn fetch_spotify_playlist_details(
    playlist_id: String,
) -> Result<SpotifyPlaylistResult, AppError> {
    debug!("[fetch_spotify_playlist_details] id='{}'", playlist_id);
    let details = SpotifyWebService::fetch_playlist_full(&HTTP_CLIENT, &playlist_id).await;
    info!(
        "[fetch_spotify_playlist_details] '{}' -> title='{}', {} tracks",
        playlist_id,
        details.title,
        details.tracks.len()
    );
    Ok(details)
}

#[tauri::command]
pub async fn fetch_spotify_user_library(
    state: tauri::State<'_, AppState>,
    token_or_cookie: String,
) -> Result<crate::models::SpotifyUserLibraryData, AppError> {
    debug!("[fetch_spotify_user_library]");
    let library = SpotifyWebService::fetch_user_library(&HTTP_CLIENT, &token_or_cookie).await;
    // Auto-refresh if token expired (401 -> empty library) and we have a stored refresh token
    let is_empty = library.profile.is_none()
        && library.likes.is_empty()
        && library.playlists.is_empty()
        && library.saved_albums.is_empty();
    let looks_like_jwt = token_or_cookie.contains('.')
        && token_or_cookie.len() > 80
        && !token_or_cookie.contains("spotify:")
        && !token_or_cookie.contains("open.spotify.com");
    if is_empty && looks_like_jwt {
        if let (Some(rt), Some(cid)) = (
            state.db.get_setting("spotify_refresh_token"),
            state.db.get_setting("spotify_client_id"),
        ) {
            if !rt.trim().is_empty() && !cid.trim().is_empty() {
                debug!("[fetch_spotify_user_library] empty result, attempting refresh with stored credentials");
                if let Ok(val) =
                    SpotifyWebService::refresh_access_token(&HTTP_CLIENT, &cid, &rt).await
                {
                    let new_token = val
                        .get("access_token")
                        .and_then(|v| v.as_str())
                        .or_else(|| val.get("accessToken").and_then(|v| v.as_str()));
                    if let Some(nt) = new_token {
                        state.db.save_setting("spotify_oauth_token", nt);
                        if let Some(new_rt) = val
                            .get("refresh_token")
                            .and_then(|v| v.as_str())
                            .or_else(|| val.get("refreshToken").and_then(|v| v.as_str()))
                        {
                            state.db.save_setting("spotify_refresh_token", new_rt);
                        }
                        // Retry with fresh token
                        let retry = SpotifyWebService::fetch_user_library(&HTTP_CLIENT, nt).await;
                        if !retry.likes.is_empty()
                            || !retry.playlists.is_empty()
                            || retry.profile.is_some()
                        {
                            info!("[fetch_spotify_user_library] refresh succeeded -> {} likes, {} playlists", retry.likes.len(), retry.playlists.len());
                            return Ok(retry);
                        }
                    }
                }
            }
        }
    }
    info!(
        "[fetch_spotify_user_library] -> {} likes, {} playlists, {} saved albums",
        library.likes.len(),
        library.playlists.len(),
        library.saved_albums.len()
    );
    Ok(library)
}

#[tauri::command]
pub async fn exchange_spotify_pkce_code(
    client_id: String,
    code: String,
    code_verifier: String,
    redirect_uri: String,
) -> Result<serde_json::Value, AppError> {
    SpotifyWebService::exchange_pkce_code(
        &HTTP_CLIENT,
        &client_id,
        &code,
        &code_verifier,
        &redirect_uri,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn refresh_spotify_token(
    client_id: String,
    refresh_token: String,
) -> Result<serde_json::Value, AppError> {
    SpotifyWebService::refresh_access_token(&HTTP_CLIENT, &client_id, &refresh_token)
        .await
        .app_err()
}

// ── Sonora-parity Spotify (librespot session + spclient, same mechanism as
// `sonora/crates/music/src/spotify/*`). Premium OAuth via Spotify's own web
// client; metadata/radio via spclient, never the public Web API. ──────────
#[tauri::command]
pub async fn spotify_sonora_status() -> Result<serde_json::Value, AppError> {
    Ok(crate::spotify_sonora::session::status().await)
}

#[tauri::command]
pub async fn spotify_sonora_restore(state: tauri::State<'_, AppState>) -> Result<bool, AppError> {
    crate::spotify_sonora::session::restore(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_login(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<String, AppError> {
    use tauri::Emitter;
    // Browser is opened by the backend (Sonora `open::that_in_background`
    // parity); the frontend shows a "waiting for browser" state meanwhile.
    let on_url: crate::spotify_sonora::auth::UrlCallback = Box::new(move |url| {
        let _ = app.emit("spotify-auth-url", url);
    });
    crate::spotify_sonora::session::login(&state.app_dir, Some(on_url))
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_logout(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    crate::spotify_sonora::session::logout(&state.app_dir).await;
    for key in [
        "spotify_oauth_token",
        "spotify_refresh_token",
        "spotify_token_expires_at",
        "spotify_user_profile",
    ] {
        state.db.delete_setting(key);
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_native_play(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    track_id: String,
    volume: f32,
) -> Result<(), AppError> {
    crate::spotify_native::play(&app, &state.app_dir, &track_id, volume)
        .await
        .map_err(|e| AppError::Unavailable(format!("Spotify audio could not start: {e:#}")))
}

#[tauri::command]
pub async fn spotify_native_control(
    action: String,
    position: Option<f64>,
    volume: Option<f32>,
) -> Result<(), AppError> {
    match action.as_str() {
        "pause" => crate::spotify_native::pause().await,
        "resume" => crate::spotify_native::resume().await,
        "stop" => crate::spotify_native::stop().await,
        "seek" => crate::spotify_native::seek(position.unwrap_or_default()).await,
        "volume" => crate::spotify_native::set_volume(volume.unwrap_or_default()).await,
        _ => return Err(AppError::InvalidInput("invalid Spotify playback action".into())),
    }
    Ok(())
}

#[tauri::command]
pub async fn spotify_sonora_search(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<Track>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::search::search(&session, &query)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn search_connected_spotify_catalog(
    state: tauri::State<'_, AppState>,
    query: String,
    kind: String,
) -> Result<serde_json::Value, AppError> {
    if kind != "album" && kind != "track" && kind != "artist" {
        return Err(AppError::Upstream("Unsupported search type".into()));
    }
    let token = state.db.get_setting("spotify_oauth_token")
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::Auth("Connect Spotify to use its catalog filters".into()))?;
    let payload: serde_json::Value = HTTP_CLIENT
        .get("https://api.spotify.com/v1/search")
        .bearer_auth(token)
        .query(&[("q", query.as_str()), ("type", kind.as_str()), ("limit", "10")])
        .send().await.map_err(|error| AppError::Upstream(error.to_string()))?
        .error_for_status().map_err(|error| AppError::Upstream(error.to_string()))?
        .json().await.map_err(|error| AppError::Upstream(error.to_string()))?;
    let rows = payload.pointer(&format!("/{kind}s/items")).and_then(|items| items.as_array())
        .ok_or_else(|| AppError::Upstream("Spotify returned no search page".into()))?;
    let results: Vec<_> = rows.iter().filter_map(|item| Some(serde_json::json!({
        "id": item.get("id")?.as_str()?,
        "name": item.get("name")?.as_str()?,
        "artist": item.pointer("/artists/0/name").and_then(|value| value.as_str()),
        "album": item.pointer("/album/name").and_then(|value| value.as_str()),
        "coverUrl": item.pointer("/album/images/0/url").or_else(|| item.pointer("/images/0/url")).and_then(|value| value.as_str()),
        "explicit": item.get("explicit").and_then(|value| value.as_bool()).unwrap_or(false)
    }))).collect();
    Ok(serde_json::json!(results))
}

#[tauri::command]
pub async fn search_connected_spotify_playlists(
    state: tauri::State<'_, AppState>,
    query: String,
    offset: u32,
) -> Result<serde_json::Value, AppError> {
    let token = state.db.get_setting("spotify_oauth_token")
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::Auth("Connect Spotify to search its playlists".into()))?;
    let payload: serde_json::Value = HTTP_CLIENT
        .get("https://api.spotify.com/v1/search")
        .bearer_auth(token)
        .query(&[("q", query.as_str()), ("type", "playlist"), ("limit", "10"), ("offset", &offset.to_string())])
        .send().await.map_err(|error| AppError::Upstream(error.to_string()))?
        .error_for_status().map_err(|error| AppError::Upstream(error.to_string()))?
        .json().await.map_err(|error| AppError::Upstream(error.to_string()))?;
    let items = payload.pointer("/playlists/items").and_then(|items| items.as_array())
        .ok_or_else(|| AppError::Upstream("Spotify returned no playlist page".into()))?;
    let rows: Vec<_> = items.iter().filter_map(|item| Some(serde_json::json!({
        "id": item.get("id")?.as_str()?,
        "title": item.get("name")?.as_str()?,
        "coverUrl": item.pointer("/images/0/url").and_then(|value| value.as_str()),
        "creator": item.pointer("/owner/display_name").and_then(|value| value.as_str())
    }))).collect();
    Ok(serde_json::json!({
        "items": rows,
        "nextOffset": payload.pointer("/playlists/next").and_then(|value| value.as_str()).map(|_| offset + 10)
    }))
}

#[tauri::command]
pub async fn spotify_sonora_home(
    state: tauri::State<'_, AppState>,
) -> Result<crate::spotify_sonora::home::HomeFeed, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await.map_err(|error| AppError::Auth(format!("{error:#}")))?;
    crate::spotify_sonora::home::fetch(&session)
        .await.map_err(|error| AppError::Upstream(format!("{error:#}")))
}

#[tauri::command]
pub async fn spotify_sonora_home_page(
    state: tauri::State<'_, AppState>,
    page_id: String,
) -> Result<Vec<crate::spotify_sonora::home::HomeSection>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await.map_err(|error| AppError::Auth(format!("{error:#}")))?;
    crate::spotify_sonora::home::page(&session, &page_id)
        .await.map_err(|error| AppError::Upstream(format!("{error:#}")))
}

#[tauri::command]
pub async fn spotify_sonora_playlist_tracks(
    state: tauri::State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<Track>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await.map_err(|error| AppError::Auth(format!("{error:#}")))?;
    crate::spotify_sonora::browse::playlist_tracks(&session, &playlist_id)
        .await.map_err(|error| AppError::Upstream(format!("{error:#}")))
}

#[tauri::command]
pub async fn spotify_sonora_playlist_detail(
    state: tauri::State<'_, AppState>,
    playlist_id: String,
) -> Result<crate::spotify_sonora::browse::PlaylistDetail, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await.map_err(|error| AppError::Auth(format!("{error:#}")))?;
    crate::spotify_sonora::browse::playlist_detail(&session, &playlist_id)
        .await.map_err(|error| AppError::Upstream(format!("{error:#}")))
}

#[tauri::command]
pub async fn spotify_sonora_user_profile(
    state: tauri::State<'_, AppState>,
    user_id: String,
) -> Result<crate::spotify_sonora::profiles::UserProfile, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await.map_err(|error| AppError::Auth(format!("{error:#}")))?;
    crate::spotify_sonora::profiles::profile(&session, &user_id)
        .await.map_err(|error| AppError::Upstream(format!("{error:#}")))
}

#[tauri::command]
pub async fn spotify_sonora_saved_tracks(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<Track>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::library::saved_tracks(&session)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_set_track_saved(
    state: tauri::State<'_, AppState>,
    track_id: String,
    saved: bool,
) -> Result<(), AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::collection_write::set_track_saved(&session, &track_id, saved)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_track_radio(
    state: tauri::State<'_, AppState>,
    track_id: String,
) -> Result<Vec<Track>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::browse::track_radio(&session, &track_id)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_album_tracks(
    state: tauri::State<'_, AppState>,
    album_id: String,
) -> Result<Vec<Track>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::browse::album_tracks(&session, &album_id)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn spotify_sonora_lyrics(
    state: tauri::State<'_, AppState>,
    track_id: String,
) -> Result<Option<LyricsResult>, AppError> {
    let session = crate::spotify_sonora::session::require(&state.app_dir)
        .await
        .map_err(crate::spotify_sonora::auth::friendly_error)?;
    crate::spotify_sonora::lyrics::fetch_lyrics(&session, &track_id)
        .await
        .map_err(|e| format!("{e:#}"))
        .app_err()
}

#[tauri::command]
pub async fn resolve_spotify_web_track(track_id: String) -> Result<Option<Track>, AppError> {
    let Some(track_id) = crate::spotify_web::spotify_track_id(&track_id) else {
        return Ok(None);
    };
    debug!("[resolve_spotify_web_track] id='{}'", track_id);
    if let Some(session) = crate::spotify_sonora::session::current().await.filter(|s| !s.is_invalid()) {
        let uri = format!("spotify:track:{track_id}");
        if let Ok(Ok(mut tracks)) = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            crate::spotify_sonora::search::metadata(&session, std::slice::from_ref(&uri)),
        ).await {
            if let Some(track) = tracks.remove(&uri).filter(|track| {
                track.artists.is_some() && track.cover_url.is_some() && track.album.is_some()
            }) {
                return Ok(Some(track));
            }
        }
    }
    let result = SpotifyWebService::fetch_track_metadata(&HTTP_CLIENT, track_id).await;
    match &result {
        Some(t) => info!("[resolve_spotify_web_track] '{}' -> '{}'", track_id, t.t),
        None => warn!("[resolve_spotify_web_track] '{}' returned None", track_id),
    }
    Ok(result)
}

#[tauri::command]
pub async fn get_spotify_web_token() -> Result<Option<String>, AppError> {
    let result = SpotifyWebService::get_anonymous_token(&HTTP_CLIENT).await;
    match &result {
        Some(_) => debug!("[get_spotify_web_token] token acquired"),
        None => warn!("[get_spotify_web_token] failed to acquire token"),
    }
    Ok(result)
}

/// One-call Spotify token status for the login screen.
/// Tries, in order: (1) stored OAuth user token when unexpired
/// (`spotify_token_expires_at` with 60s margin), (2) Client-Credentials app
/// token from stored settings then env, (3) anonymous web token.
/// Returns `{ ok, kind, error }` — `kind` is `oauth` | `client_credentials` |
/// `anonymous`, so the UI can explain what the user gets.
#[tauri::command]
pub async fn get_spotify_access_token(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, AppError> {
    // (1) Stored OAuth token, honoring expiry.
    if let Some(tok) = state
        .db
        .get_setting("spotify_oauth_token")
        .filter(|s| !s.trim().is_empty())
    {
        let fresh = state
            .db
            .get_setting("spotify_token_expires_at")
            .and_then(|v| v.parse::<i64>().ok())
            .map(|exp| chrono::Utc::now().timestamp() + 60 < exp)
            .unwrap_or(true);
        if fresh {
            return Ok(serde_json::json!({ "ok": true, "kind": "oauth", "token": tok }));
        }
    }
    // (2) Client-Credentials (stored settings → env).
    let (cid, csecret) = spotify_api_creds(&state.db);
    if !cid.trim().is_empty() && !csecret.trim().is_empty() {
        match SpotifyService::get_access_token(&HTTP_CLIENT, &cid, &csecret).await {
            Ok(tok) => {
                return Ok(
                    serde_json::json!({ "ok": true, "kind": "client_credentials", "token": tok }),
                )
            }
            Err(e) => warn!(
                "[get_spotify_access_token] client-credentials failed: {}",
                e
            ),
        }
    }
    // (3) Anonymous web token (no setup needed; may 403 on some networks).
    match SpotifyWebService::get_anonymous_token(&HTTP_CLIENT).await {
        Some(tok) => Ok(serde_json::json!({ "ok": true, "kind": "anonymous", "token": tok })),
        None => Ok(serde_json::json!({
            "ok": false,
            "kind": "none",
            "error": "Spotify blocked the anonymous token request. Log in with Spotify (1-Click OAuth) or paste App Client ID + Secret.",
        })),
    }
}

#[tauri::command]
pub async fn start_spotify_pkce_auth(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<SpotifyConnectResult, AppError> {
    // One PKCE approval imports the library for every account. Premium also
    // obtains a librespot session from that same token, as Sonora does.
    let client_id = state
        .db
        .get_setting("spotify_client_id")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("SPOTIFY_CLIENT_ID").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| crate::spotify_sonora::auth::DEFAULT_CLIENT_ID.to_owned());
    let library = SpotifyWebService::start_pkce_auth_flow(&app, &HTTP_CLIENT, Some(client_id.clone()))
        .await
        .app_err()?;
    if library.profile.is_none() {
        return Err(AppError::Unavailable(
            "Spotify authorized the account, but its profile could not be read. Please try again later."
                .into(),
        ));
    }
    let mut premium_session = false;
    let mut playback_error = None;
    if library.profile.as_ref().and_then(|p| p.product.as_deref()) == Some("premium") {
        if let Some(token) = state.db.get_setting("spotify_oauth_token") {
            match crate::spotify_sonora::session::connect_token(&state.app_dir, &client_id, &token).await {
                Ok(_) => premium_session = true,
                Err(error) => playback_error = Some(crate::spotify_sonora::auth::friendly_error(error)),
            }
        }
    }
    // A previous Premium account must not remain the music source after a
    // different free account signs in or the new session fails.
    if !premium_session {
        crate::spotify_sonora::session::logout(&state.app_dir).await;
    }
    Ok(SpotifyConnectResult {
        mode: if premium_session { "premium" } else { "library" },
        playback_error,
        library,
    })
}

#[derive(serde::Serialize)]
pub struct SpotifyConnectResult {
    pub mode: &'static str,
    #[serde(rename = "playbackError")]
    pub playback_error: Option<String>,
    #[serde(flatten)]
    pub library: crate::models::SpotifyUserLibraryData,
}

#[tauri::command]
pub async fn get_spotify_playback_status(
) -> Result<crate::spotify_playback::SpotifyPlaybackStatus, AppError> {
    let connected = crate::spotify_sonora::session::status()
        .await
        .get("connected")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    Ok(crate::spotify_playback::SpotifyPlaybackStatus {
        available: connected,
        mode: if connected { "native-spotify" } else { "disconnected" }.into(),
        reason: if connected {
            "Spotify Premium audio is available through the native librespot player"
        } else {
            "Connect a Spotify Premium account to play Spotify audio"
        }.into(),
        needs_premium: true,
    })
}
