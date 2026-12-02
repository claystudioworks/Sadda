//! 30-second preview lookups — keyless public APIs.
//!
//! - iTunes Search (`itunes.apple.com/search?entity=song` → `previewUrl` m4a).
//! - Deezer search (`api.deezer.com/search` → `preview` mp3).
//! Both need no auth. Title match is normalized-contains; duration must agree
//! within 25s when the caller knows it. The caller proxies the URL so CORS
//! always passes for the WebAudio chain.

use reqwest::Client;

fn norm(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn title_match(a: &str, b: &str) -> bool {
    let (x, y) = (norm(a), norm(b));
    !x.is_empty() && !y.is_empty() && (x.contains(&y) || y.contains(&x))
}

fn dur_close(have_secs: u64, target: Option<u32>) -> bool {
    match target {
        Some(t) if t > 0 => (have_secs as i64 - t as i64).abs() <= 25,
        _ => true,
    }
}

async fn itunes_preview(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<String> {
    let q = format!("{artist} {title}");
    let res = client
        .get("https://itunes.apple.com/search")
        .query(&[("term", q.as_str()), ("entity", "song"), ("limit", "5")])
        .header("User-Agent", "Sadda/1.0")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let json: serde_json::Value = res.json().await.ok()?;
    let results = json.get("results")?.as_array()?;
    for r in results {
        let name = r.get("trackName").and_then(|v| v.as_str()).unwrap_or("");
        let aname = r.get("artistName").and_then(|v| v.as_str()).unwrap_or("");
        if !title_match(name, title) {
            continue;
        }
        let _ = aname;
        let ms = r
            .get("trackTimeMillis")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if ms > 0 && !dur_close(ms / 1000, duration_sec) {
            continue;
        }
        if let Some(url) = r.get("previewUrl").and_then(|v| v.as_str()) {
            if !url.is_empty() {
                return Some(url.to_string());
            }
        }
    }
    None
}

async fn deezer_preview(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<String> {
    // Plain-text query: Deezer's qualified artist:/track: syntax is flaky
    // over GET (verified empty); plain text ranks the right track first.
    //
    // FUTURE P10 full-stream path (not preview): `api.deezer.com` hands out
    // the track id behind this hit, which feeds `media.deezer.com/v1/get_url`
    // (Sonora `music/src/deezer/client.rs` `MEDIA` + track token flow). The
    // returned audio is `BF_CBC_STRIPE`-encrypted; decrypt it with
    // `crate::deezer_crypto` — `secret()` once per process, then
    // `track_key(&track_id, &secret)` and `deezer_decrypt_chunk()` on each
    // received chunk (or keep a `Striped` body open across the stream).
    // Port: sonora/crates/music/src/deezer/{decrypt.rs,client.rs}.
    let q = format!("{artist} {title}");
    let res = client
        .get("https://api.deezer.com/search")
        .query(&[("q", q.as_str()), ("limit", "5")])
        .header("User-Agent", "Sadda/1.0")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let json: serde_json::Value = res.json().await.ok()?;
    let items = json.get("data")?.as_array()?;
    for it in items {
        let name = it.get("title").and_then(|v| v.as_str()).unwrap_or("");
        if !title_match(name, title) {
            continue;
        }
        let dur = it.get("duration").and_then(|v| v.as_u64()).unwrap_or(0);
        if dur > 0 && !dur_close(dur, duration_sec) {
            continue;
        }
        if let Some(url) = it.get("preview").and_then(|v| v.as_str()) {
            if !url.is_empty() {
                return Some(url.to_string());
            }
        }
    }
    None
}

/// iTunes first (matches more catalog), Deezer second.
pub async fn preview_url(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<String> {
    if let Some(url) = itunes_preview(client, title, artist, duration_sec).await {
        log::debug!("[preview] iTunes hit for '{title}'");
        return Some(url);
    }
    if let Some(url) = deezer_preview(client, title, artist, duration_sec).await {
        log::debug!("[preview] Deezer hit for '{title}'");
        return Some(url);
    }
    None
}
