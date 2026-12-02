use md5::{Digest, Md5};
use reqwest::Client;
use std::collections::BTreeMap;

pub struct LastFmScrobbler;

/// GNU FM (Libre.fm) endpoint + auth addresses. Libre.fm runs the same
/// audioscrobbler protocol as Last.fm (Sonora: one `AudioScrobbler` type,
/// different addresses, `batch = 1` → single unindexed params).
const LIBREFM_ENDPOINT: &str = "https://libre.fm/2.0/";
/// Fallback API account when the user pastes none (Sonora uses constant
/// "sonora"; GNU FM needs *some* key to sign the auth handshake).
const LIBREFM_ANON_KEY: &str = "sadda";

impl LastFmScrobbler {
    pub async fn scrobble(
        client: &Client,
        title: &str,
        artist: &str,
        timestamp: u64,
        api_key: &str,
        api_secret: &str,
        session_key: &str,
    ) -> Result<bool, String> {
        let mut params = BTreeMap::new();
        params.insert("method", "track.scrobble");
        params.insert("api_key", api_key);
        params.insert("sk", session_key);

        let ts_str = timestamp.to_string();
        params.insert("timestamp[0]", &ts_str);
        params.insert("track[0]", title);
        params.insert("artist[0]", artist);

        // Compute MD5 api_sig string according to Last.fm API spec
        let mut sig_builder = String::new();
        for (k, v) in &params {
            sig_builder.push_str(k);
            sig_builder.push_str(v);
        }
        sig_builder.push_str(api_secret);

        let mut hasher = Md5::new();
        hasher.update(sig_builder.as_bytes());
        let api_sig = hex::encode(hasher.finalize());

        let mut body_params = params.clone();
        body_params.insert("api_sig", &api_sig);
        body_params.insert("format", "json");

        let res = client
            .post("https://ws.audioscrobbler.com/2.0/")
            .form(&body_params)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        Ok(res.status().is_success())
    }

    fn sign(params: &BTreeMap<&str, &str>, secret: &str) -> String {
        let mut sig_builder = String::new();
        for (k, v) in params {
            sig_builder.push_str(k);
            sig_builder.push_str(v);
        }
        sig_builder.push_str(secret);
        let mut hasher = Md5::new();
        hasher.update(sig_builder.as_bytes());
        hex::encode(hasher.finalize())
    }

    /// Libre.fm scrobble (GNU FM single form: unindexed `track`/`artist` /
    /// `timestamp`, one listen per call — a numbered param would be read as
    /// an array and rejected). Same MD5 signing as Last.fm.
    pub async fn scrobble_librefm(
        client: &Client,
        title: &str,
        artist: &str,
        album: Option<&str>,
        timestamp: u64,
        api_key: &str,
        api_secret: &str,
        session_key: &str,
    ) -> Result<bool, String> {
        let key = if api_key.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_key
        };
        let secret = if api_secret.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_secret
        };
        let mut params = BTreeMap::new();
        params.insert("method", "track.scrobble");
        params.insert("api_key", key);
        params.insert("sk", session_key);
        let ts_str = timestamp.to_string();
        params.insert("timestamp", &ts_str);
        params.insert("track", title);
        params.insert("artist", artist);
        if let Some(album) = album.filter(|a| !a.trim().is_empty()) {
            params.insert("album", album);
        }
        let api_sig = Self::sign(&params, secret);
        let mut body_params = params.clone();
        body_params.insert("api_sig", &api_sig);
        body_params.insert("format", "json");
        let res = client
            .post(LIBREFM_ENDPOINT)
            .form(&body_params)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.status().is_success())
    }

    /// Libre.fm now-playing (same single form, `track.updateNowPlaying`).
    pub async fn now_playing_librefm(
        client: &Client,
        title: &str,
        artist: &str,
        album: Option<&str>,
        duration_secs: u64,
        api_key: &str,
        api_secret: &str,
        session_key: &str,
    ) -> Result<bool, String> {
        let key = if api_key.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_key
        };
        let secret = if api_secret.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_secret
        };
        let mut params = BTreeMap::new();
        params.insert("method", "track.updateNowPlaying");
        params.insert("api_key", key);
        params.insert("sk", session_key);
        params.insert("track", title);
        params.insert("artist", artist);
        let dur_str = duration_secs.to_string();
        params.insert("duration", &dur_str);
        if let Some(album) = album.filter(|a| !a.trim().is_empty()) {
            params.insert("album", album);
        }
        let api_sig = Self::sign(&params, secret);
        let mut body_params = params.clone();
        body_params.insert("api_sig", &api_sig);
        body_params.insert("format", "json");
        let res = client
            .post(LIBREFM_ENDPOINT)
            .form(&body_params)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.status().is_success())
    }

    /// Libre.fm auth handshake: `auth.getToken` → user approves at
    /// `libre.fm/api/auth/?api_key=..&token=..` → `auth.getSession`.
    /// Mirrors the Last.fm frontend flow, server-side (no CORS gamble).
    pub async fn librefm_get_token(client: &Client, api_key: &str) -> Result<String, String> {
        let key = if api_key.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_key
        };
        let res = client
            .get(format!(
                "{LIBREFM_ENDPOINT}?method=auth.getToken&api_key={key}&format=json"
            ))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
        json.get("token")
            .and_then(|t| t.as_str())
            .filter(|t| !t.is_empty())
            .map(str::to_string)
            .ok_or_else(|| format!("Libre.fm refused auth.getToken: {}", json))
    }

    pub fn librefm_auth_url(api_key: &str, token: &str) -> String {
        let key = if api_key.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_key
        };
        format!("https://libre.fm/api/auth/?api_key={key}&token={token}")
    }

    pub async fn librefm_get_session(
        client: &Client,
        api_key: &str,
        api_secret: &str,
        token: &str,
    ) -> Result<(String, String), String> {
        let key = if api_key.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_key
        };
        let secret = if api_secret.trim().is_empty() {
            LIBREFM_ANON_KEY
        } else {
            api_secret
        };
        let mut params = BTreeMap::new();
        params.insert("method", "auth.getSession");
        params.insert("api_key", key);
        params.insert("token", token);
        let api_sig = Self::sign(&params, secret);
        let res = client
            .get(format!("{LIBREFM_ENDPOINT}?method=auth.getSession&api_key={key}&token={token}&api_sig={api_sig}&format=json"))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
        let sk = json
            .pointer("/session/key")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let name = json
            .pointer("/session/name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if sk.is_empty() {
            return Err(format!("Libre.fm refused auth.getSession: {}", json));
        }
        Ok((sk.to_string(), name))
    }
}
