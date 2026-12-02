//! ListenBrainz + Maloja scrobbling — Sonora ports.
//!
//! Faithful to Sonora `crates/music/src/scrobble/{listenbrainz,maloja}.rs`:
//! same endpoints, same payload shapes, same earned-play rule note
//! (≥30s track; submit at ≥240s or half duration — the frontend already
//! enforces this before calling, mirroring Sonora `Play::earned`).
//! `CLIENT` tag renamed to Sadda (Sonora sends "Sonora").

use reqwest::Client;

pub const LISTENBRAINZ_API: &str = "https://api.listenbrainz.org";
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub const LISTENBRAINZ_SETTINGS: &str = "https://listenbrainz.org/settings/";
const CLIENT: &str = "Sadda";

fn lb_api(server: &str) -> String {
    let s = server.trim().trim_end_matches('/');
    if s.is_empty() {
        LISTENBRAINZ_API.to_string()
    } else {
        s.to_string()
    }
}

/// `GET {api}/1/validate-token` → username on success (Sonora `connect`).
pub async fn validate_listenbrainz(
    client: &Client,
    server: &str,
    token: &str,
) -> Result<String, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("ListenBrainz needs a user token.".to_string());
    }
    let res = client
        .get(format!("{}/1/validate-token", lb_api(server)))
        .header(reqwest::header::AUTHORIZATION, format!("Token {token}"))
        .send()
        .await
        .map_err(|e| format!("cannot reach ListenBrainz: {e}"))?;
    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|e| format!("cannot read answer: {e}"))?;
    if json.get("valid").and_then(|v| v.as_bool()).unwrap_or(false) {
        Ok(json
            .get("user_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string())
    } else {
        let msg = json.get("message").and_then(|v| v.as_str()).unwrap_or("");
        Err(format!("ListenBrainz refused the token: {msg}"))
    }
}

/// Submit one listen (`listen_type`: `single` at earned-play, `playing_now`
/// on track start — the latter carries no timestamp, per Sonora `listen()`).
pub async fn submit_listenbrainz(
    client: &Client,
    server: &str,
    token: &str,
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration_ms: u64,
    listened_at: Option<i64>,
    listen_type: &str,
) -> Result<bool, String> {
    let api = lb_api(server);
    let payload = serde_json::json!([{
        "listened_at": listened_at,
        "track_metadata": {
            "artist_name": artist,
            "track_name": title,
            "release_name": album.filter(|a| !a.trim().is_empty()),
            "additional_info": {
                "duration_ms": duration_ms,
                "media_player": CLIENT,
                "submission_client": CLIENT,
            }
        }
    }]);
    // `playing_now` must not carry listened_at (Sonora timed=false).
    let payload = if listen_type == "playing_now" {
        serde_json::json!([{
            "track_metadata": payload[0]["track_metadata"].clone(),
        }])
    } else {
        payload
    };
    let res = client
        .post(format!("{api}/1/submit-listens"))
        .header(
            reqwest::header::AUTHORIZATION,
            format!("Token {}", token.trim()),
        )
        .json(&serde_json::json!({ "listen_type": listen_type, "payload": payload }))
        .send()
        .await
        .map_err(|e| format!("cannot reach ListenBrainz: {e}"))?;
    if res.status().is_success() {
        Ok(true)
    } else {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        Err(format!(
            "ListenBrainz refused the request ({status}): {body}"
        ))
    }
}

fn maloja_api(server: &str) -> String {
    format!("{}/apis/mlj_1", server.trim().trim_end_matches('/'))
}

/// `GET {server}/apis/mlj_1/test?key=` — connectivity + key check.
pub async fn test_maloja(client: &Client, server: &str, key: &str) -> Result<bool, String> {
    let server = server.trim().trim_end_matches('/');
    if server.is_empty() || key.trim().is_empty() {
        return Err("Maloja needs a server url and an api key.".to_string());
    }
    let res = client
        .get(format!("{}/test", maloja_api(server)))
        .query(&[("key", key.trim())])
        .send()
        .await
        .map_err(|e| format!("cannot reach the Maloja server: {e}"))?;
    if res.status().is_success() {
        Ok(true)
    } else {
        Err(format!(
            "the Maloja server refused the api key ({})",
            res.status()
        ))
    }
}

/// One finished listen per request (Maloja has no now-playing concept).
pub async fn scrobble_maloja(
    client: &Client,
    server: &str,
    key: &str,
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration_secs: u64,
    timestamp: i64,
) -> Result<bool, String> {
    let server = server.trim().trim_end_matches('/');
    let res = client
        .post(format!("{}/newscrobble", maloja_api(server)))
        .json(&serde_json::json!({
            "key": key.trim(),
            "artists": [artist],
            "title": title,
            "album": album.filter(|a| !a.trim().is_empty()),
            "length": duration_secs,
            "time": timestamp,
        }))
        .send()
        .await
        .map_err(|e| format!("cannot reach the Maloja server: {e}"))?;
    let json: serde_json::Value = res
        .json()
        .await
        .map_err(|e| format!("cannot read answer: {e}"))?;
    let status = json.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status == "success" || status == "ok" {
        Ok(true)
    } else {
        let reason = json
            .pointer("/error/desc")
            .and_then(|v| v.as_str())
            .unwrap_or(status);
        Err(format!("the Maloja server refused the scrobble: {reason}"))
    }
}
