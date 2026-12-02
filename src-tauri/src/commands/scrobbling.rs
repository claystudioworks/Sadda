//! Scrobbling commands: Last.fm signing, Libre.fm, ListenBrainz, Maloja.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

/// Last.fm request signature (`api_sig`): md5 of the sorted `key + value`
/// pairs followed by the API secret. The secret stays in Rust: the user's
/// `lastfm_api_secret` setting (keychain), else `LASTFM_API_SECRET` from the
/// runtime env, else from the build env of an official release.
#[tauri::command]
pub fn lastfm_sign(
    state: tauri::State<'_, AppState>,
    params: std::collections::BTreeMap<String, String>,
) -> Result<String, AppError> {
    let secret = state
        .db
        .get_setting("lastfm_api_secret")
        .or_else(|| std::env::var("LASTFM_API_SECRET").ok())
        .or_else(|| option_env!("LASTFM_API_SECRET").map(str::to_owned))
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Last.fm API secret is not configured. Add it in Settings → Sources → Last.fm."
                .to_string()
        })?;
    Ok(lastfm_signature(&params, &secret))
}

pub(crate) fn lastfm_signature(
    params: &std::collections::BTreeMap<String, String>,
    secret: &str,
) -> String {
    use md5::{Digest, Md5};
    let mut input = String::new();
    for (k, v) in params {
        input.push_str(k);
        input.push_str(v);
    }
    input.push_str(secret);
    format!("{:x}", Md5::digest(input.as_bytes()))
}

#[cfg(test)]
mod lastfm_sign_tests {
    #[test]
    fn signs_sorted_pairs_then_secret() {
        let params: std::collections::BTreeMap<String, String> = [
            ("token", "123"),
            ("method", "track.scrobble"),
            ("api_key", "key"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        assert_eq!(
            super::lastfm_signature(&params, "secret"),
            "9ce8ad759b06c151c3d3e7bb39481a81"
        );
    }
}

#[tauri::command]
pub async fn scrobble_librefm_track(
    title: String,
    artist: String,
    album: Option<String>,
    timestamp: u64,
    api_key: String,
    api_secret: String,
    session_key: String,
) -> Result<bool, AppError> {
    debug!("[scrobble_librefm_track] '{}' by '{}'", title, artist);
    LastFmScrobbler::scrobble_librefm(
        &HTTP_CLIENT,
        &title,
        &artist,
        album.as_deref(),
        timestamp,
        &api_key,
        &api_secret,
        &session_key,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn librefm_now_playing(
    title: String,
    artist: String,
    album: Option<String>,
    duration_secs: u64,
    api_key: String,
    api_secret: String,
    session_key: String,
) -> Result<bool, AppError> {
    LastFmScrobbler::now_playing_librefm(
        &HTTP_CLIENT,
        &title,
        &artist,
        album.as_deref(),
        duration_secs,
        &api_key,
        &api_secret,
        &session_key,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn librefm_get_token(api_key: String) -> Result<String, AppError> {
    LastFmScrobbler::librefm_get_token(&HTTP_CLIENT, &api_key)
        .await
        .app_err()
}

#[tauri::command]
pub async fn librefm_auth_url(api_key: String, token: String) -> Result<String, AppError> {
    Ok(LastFmScrobbler::librefm_auth_url(&api_key, &token))
}

#[tauri::command]
pub async fn librefm_get_session(
    api_key: String,
    api_secret: String,
    token: String,
) -> Result<serde_json::Value, AppError> {
    let (sk, name) =
        LastFmScrobbler::librefm_get_session(&HTTP_CLIENT, &api_key, &api_secret, &token).await?;
    Ok(serde_json::json!({ "session_key": sk, "username": name }))
}

#[tauri::command]
pub async fn validate_listenbrainz(
    server: String,
    token: String,
) -> Result<serde_json::Value, AppError> {
    match scrobble_services::validate_listenbrainz(&HTTP_CLIENT, &server, &token).await {
        Ok(user) => Ok(serde_json::json!({ "valid": true, "user": user })),
        Err(e) => Ok(serde_json::json!({ "valid": false, "error": e })),
    }
}

#[tauri::command]
pub async fn submit_listenbrainz(
    server: String,
    token: String,
    artist: String,
    title: String,
    album: Option<String>,
    duration_ms: u64,
    listened_at: Option<i64>,
    listen_type: String,
) -> Result<bool, AppError> {
    debug!(
        "[submit_listenbrainz] {} '{}' by '{}'",
        listen_type, title, artist
    );
    scrobble_services::submit_listenbrainz(
        &HTTP_CLIENT,
        &server,
        &token,
        &artist,
        &title,
        album.as_deref(),
        duration_ms,
        listened_at,
        &listen_type,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn test_maloja(server: String, key: String) -> Result<bool, AppError> {
    scrobble_services::test_maloja(&HTTP_CLIENT, &server, &key)
        .await
        .app_err()
}

#[tauri::command]
pub async fn scrobble_maloja(
    server: String,
    key: String,
    artist: String,
    title: String,
    album: Option<String>,
    duration_secs: u64,
    timestamp: i64,
) -> Result<bool, AppError> {
    debug!("[scrobble_maloja] '{}' by '{}'", title, artist);
    scrobble_services::scrobble_maloja(
        &HTTP_CLIENT,
        &server,
        &key,
        &artist,
        &title,
        album.as_deref(),
        duration_secs,
        timestamp,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn scrobble_track(
    title: String,
    artist: String,
    timestamp: u64,
    api_key: String,
    api_secret: String,
    session_key: String,
) -> Result<bool, AppError> {
    debug!(
        "[scrobble_track] '{}' by '{}' ts={}",
        title, artist, timestamp
    );
    let result = LastFmScrobbler::scrobble(
        &HTTP_CLIENT,
        &title,
        &artist,
        timestamp,
        &api_key,
        &api_secret,
        &session_key,
    )
    .await;
    match &result {
        Ok(true) => info!("[scrobble_track] '{}' scrobbled", title),
        Ok(false) => warn!("[scrobble_track] '{}' rejected by Last.fm", title),
        Err(e) => warn!("[scrobble_track] '{}' failed: {}", title, e),
    }
    result.app_err()
}
