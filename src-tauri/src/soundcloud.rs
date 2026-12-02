use crate::models::Track as AppTrack;
use log::{debug, info, warn};
use regex::Regex;
use reqwest::Client as HttpClient;
use soundcloud_rs::query::{PlaylistsQuery, TracksQuery, UsersQuery};
use soundcloud_rs::{Client as SCClient, Identifier, RetryConfig, StreamType};
use std::sync::Arc;
use tokio::sync::{OnceCell, RwLock};

static SOUNDCLOUD_CLIENT: OnceCell<Arc<SCClient>> = OnceCell::const_new();
/// When the client_id was last re-scraped after a 401 (see
/// `SoundCloudService::refresh_client_id`).
static LAST_CLIENT_ID_REFRESH: tokio::sync::Mutex<Option<std::time::Instant>> =
    tokio::sync::Mutex::const_new(None);
const CLIENT_ID_REFRESH_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);

pub struct SoundCloudService;

impl SoundCloudService {
    pub fn http_client() -> Result<HttpClient, String> {
        HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .map_err(|e| format!("Failed to build HTTP client: {e}"))
    }

    // soundcloud-rs discovers its own client_id by scraping soundcloud.com with a
    // bare reqwest user-agent, which SoundCloud now blocks, so SCClient::new() fails.
    // Bootstrap the same client_id here using a browser user-agent instead.
    async fn fetch_client_id() -> Result<String, String> {
        let http = Self::http_client()?;

        let html = http
            .get("https://soundcloud.com")
            .send()
            .await
            .map_err(|e| format!("Failed to reach soundcloud.com: {e}"))?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .text()
            .await
            .map_err(|e| format!("Failed to read soundcloud.com body: {e}"))?;

        let script_re = Regex::new(r#"https?://[^\s"]+\.js"#).expect("valid regex");
        let client_id_re =
            Regex::new(r#"client_id["']?\s*[:=]\s*["']?([a-zA-Z0-9]{32})"#).expect("valid regex");

        for m in script_re.find_iter(&html) {
            if let Ok(resp) = http.get(m.as_str()).send().await {
                if let Ok(resp) = resp.error_for_status() {
                    if let Ok(body) = resp.text().await {
                        if let Some(cap) = client_id_re.captures(&body) {
                            return Ok(cap[1].to_string());
                        }
                    }
                }
            }
        }

        Err("Could not discover SoundCloud client_id".to_string())
    }

    pub async fn get_client() -> Result<Arc<SCClient>, String> {
        SOUNDCLOUD_CLIENT
            .get_or_try_init(|| async {
                let client_id = Self::fetch_client_id().await?;
                let client = SCClient {
                    client_id: RwLock::new(client_id),
                    // soundcloud-rs's own 401 handler re-scrapes with the
                    // bare user-agent SoundCloud blocks, so it replaced the
                    // 401 with a scrape error and never recovered. We handle
                    // 401 ourselves in `with_client_id_refresh`.
                    retry_config: RetryConfig {
                        retry_on_401: false,
                        ..RetryConfig::default()
                    },
                };
                Ok(Arc::new(client))
            })
            .await
            .cloned()
    }

    /// True when SoundCloud refused the client_id itself. soundcloud-rs
    /// formats HTTP failures as `HTTP <status>: <body>`. A rotated id
    /// answers 401; 403/404 are per-track (geo block, removed track) and a
    /// new id would not help.
    pub(crate) fn is_client_id_rejected(err_message: &str) -> bool {
        err_message.trim_start().starts_with("HTTP 401")
    }

    /// Whether another client_id scrape is allowed now. One scrape costs
    /// several requests to soundcloud.com, so after a refresh the next one
    /// waits at least `CLIENT_ID_REFRESH_MIN_INTERVAL`.
    pub(crate) fn client_id_refresh_allowed(
        last: Option<std::time::Instant>,
        now: std::time::Instant,
    ) -> bool {
        match last {
            Some(t) => now.saturating_duration_since(t) >= CLIENT_ID_REFRESH_MIN_INTERVAL,
            None => true,
        }
    }

    /// Scrape a fresh client_id into the shared client. `false` when the
    /// refresh was rate-limited or the scrape failed.
    async fn refresh_client_id(client: &SCClient) -> bool {
        {
            let mut last = LAST_CLIENT_ID_REFRESH.lock().await;
            let now = std::time::Instant::now();
            if !Self::client_id_refresh_allowed(*last, now) {
                debug!("[SoundCloud] client_id refresh skipped (refreshed recently)");
                return false;
            }
            *last = Some(now);
        }
        match Self::fetch_client_id().await {
            Ok(id) => {
                *client.client_id.write().await = id;
                info!("[SoundCloud] client_id was rejected (401) — refreshed it");
                true
            }
            Err(e) => {
                warn!("[SoundCloud] client_id refresh failed: {e}");
                false
            }
        }
    }

    /// Run one SoundCloud API call; on a 401 (rotated client_id) refresh
    /// the id once and retry. Before this, a rotation broke every
    /// SoundCloud call until the app restarted, because the id lives in a
    /// process-wide `OnceCell`.
    async fn with_client_id_refresh<T, F, Fut>(
        client: &SCClient,
        op: F,
    ) -> Result<T, soundcloud_rs::Error>
    where
        F: Fn() -> Fut,
        Fut: std::future::Future<Output = Result<T, soundcloud_rs::Error>>,
    {
        match op().await {
            Err(e) if Self::is_client_id_rejected(&e.to_string()) => {
                if Self::refresh_client_id(client).await {
                    op().await
                } else {
                    Err(e)
                }
            }
            other => other,
        }
    }

    /// Whether `track` lists a stream of `stream_type` that
    /// `Client::get_stream_url` can resolve.
    ///
    /// soundcloud-rs's `get_stream_url` calls `.expect()` when the track has
    /// no `media` or no transcoding of the requested protocol, and many
    /// tracks are HLS-only now. Asking one of those for Progressive
    /// panicked: in dev builds the panic killed the Tauri command task, so
    /// the player's invoke never answered and every SoundCloud track waited
    /// out the 30s deadline; release builds use `panic = "abort"`, where it
    /// would take the whole app down. Only ask for a protocol this accepts.
    pub(crate) fn offers_stream(track: &soundcloud_rs::Track, stream_type: &StreamType) -> bool {
        track
            .media
            .as_ref()
            .and_then(|m| m.transcodings.as_ref())
            .is_some_and(|ts| {
                ts.iter().any(|t| {
                    t.url.is_some()
                        && t.format.as_ref().and_then(|f| f.protocol.as_ref()) == Some(stream_type)
                })
            })
    }

    /// `Client::get_stream_url`, but only when `track` offers `stream_type`
    /// (see `offers_stream`), so the library cannot panic on a missing one.
    async fn stream_url_if_offered(
        client: &SCClient,
        track: &soundcloud_rs::Track,
        id: &Identifier,
        stream_type: StreamType,
    ) -> Result<String, String> {
        if !Self::offers_stream(track, &stream_type) {
            return Err(format!("track offers no {stream_type:?} stream"));
        }
        client
            .get_stream_url(id, Some(&stream_type))
            .await
            .map_err(|e| e.to_string())
    }

    fn parse_identifier(id_str: &str) -> Identifier {
        if let Ok(num) = id_str.parse::<i64>() {
            Identifier::Id(num)
        } else {
            Identifier::Urn(id_str.to_string())
        }
    }

    // ── Identity verification helpers ─────────────────────────────────────
    // The SoundCloud fallback previously returned the FIRST playable search
    // result without checking what song it actually was — so when the correct
    // track's stream was restricted (HTTP 404 on the transcoding endpoint),
    // a *different* track by the same artist got played instead (e.g. asked
    // for "The Trigger", played "Death of the West"). Every candidate must
    // now prove it is the requested track before its stream may be used.

    /// Normalize a title for comparison: strip noise words / years / brackets,
    /// lowercase, collapse punctuation & whitespace.
    fn normalize_match_text(input: &str) -> String {
        let cleaned = crate::artist_resolver::clean_title_noise(input);
        let mut out = String::new();
        for c in cleaned.chars() {
            if c.is_alphanumeric() {
                out.extend(c.to_lowercase());
            } else if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
        }
        out.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// Normalize an artist/uploader name, dropping artifacts like " - Topic"
    /// or " - VEVO" suffixes and collapsing whitespace.
    fn normalize_artist_text(input: &str) -> String {
        let mut s = input.trim().to_lowercase();
        for suffix in [" - topic", " topic", " - vevo", " vevo", " - official"] {
            if let Some(idx) = s.find(suffix) {
                s.truncate(idx);
            }
        }
        let mut out = String::new();
        for c in s.chars() {
            if c.is_alphanumeric() {
                out.push(c);
            } else {
                out.push(' ');
            }
        }
        out.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// If the candidate title begins with the requested artist name
    /// ("Death In June - The Trigger"), strip the prefix so only the actual
    /// song title remains for comparison.
    fn strip_artist_prefix(cand_title: &str, artist_hint: &str) -> String {
        let trimmed = cand_title.trim();
        let hint = artist_hint.trim();
        if hint.is_empty() {
            return cand_title.to_string();
        }
        // Case-insensitive prefix match on the ORIGINAL bytes. Never slice
        // `trimmed` with an offset derived from a lowercased copy: 'İ'
        // (U+0130) lowercases to 'i' + U+0307 (3 bytes where the original has
        // 2), so such an offset can land inside a multi-byte character and
        // panic the whole process.
        let hint_lc: String = hint.chars().flat_map(|c| c.to_lowercase()).collect();
        let mut acc = String::new();
        let mut offset = 0usize;
        for ch in trimmed.chars() {
            let ch_lc: String = ch.to_lowercase().collect();
            if acc.len() + ch_lc.len() > hint_lc.len() {
                break;
            }
            acc.push_str(&ch_lc);
            offset += ch.len_utf8();
            if acc.len() == hint_lc.len() {
                break;
            }
        }
        if acc == hint_lc {
            let original_rest = &trimmed[offset..];
            let rest_trimmed = original_rest
                .trim_start_matches(|c: char| matches!(c, '-' | ':' | '–' | '—' | ' ' | '.' | '|'));
            if !rest_trimmed.is_empty() && rest_trimmed.chars().count() > 1 {
                return rest_trimmed.to_string();
            }
        }
        cand_title.to_string()
    }

    fn contains_arabic(s: &str) -> bool {
        s.chars().any(|c| matches!(c, '\u{0600}'..='\u{06FF}' | '\u{0750}'..='\u{077F}' | '\u{08A0}'..='\u{08FF}' | '\u{FB50}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}'))
    }

    /// Score (0..=100) how confidently a SoundCloud candidate matches the
    /// requested track. Requires evidence for BOTH title and artist so we
    /// never play a different song by the same artist. Returns 0 when the
    /// candidate is not the requested track.
    fn score_candidate_match(
        cand_title: &str,
        cand_artist: &str,
        req_title: &str,
        req_artist: &str,
    ) -> u32 {
        let t_req = Self::normalize_match_text(req_title);
        let t_cand_full = Self::normalize_match_text(cand_title);
        let t_cand_own =
            Self::normalize_match_text(&Self::strip_artist_prefix(cand_title, req_artist));
        let a_req = Self::normalize_artist_text(req_artist);
        let a_cand = Self::normalize_artist_text(cand_artist);

        if t_req.is_empty() || t_cand_own.is_empty() {
            return 0;
        }

        let mut score: u32 = 0;
        let mut title_ok = false;

        // Title evidence: exact equality is strongest; substring containment
        // (e.g. "The Trigger (feat. Douglas P)") is accepted for titles of
        // at least 4 characters to avoid over-matching short titles like "Not".
        let exact = t_cand_own == t_req || t_cand_full == t_req;
        let contain =
            t_req.len() >= 4 && (t_cand_own.contains(&t_req) || t_req.contains(&t_cand_own));
        if exact {
            score += 60;
            title_ok = true;
        } else if contain {
            score += 40;
            title_ok = true;
        }

        // Artist evidence: normalized equality or clear containment (handles
        // "Death In June" vs "Death In June - Topic" or "DeathInJuneVEVO").
        let a_req_compact: String = a_req.chars().filter(|c| *c != ' ').collect();
        let a_cand_compact: String = a_cand.chars().filter(|c| *c != ' ').collect();
        let artist_match = !a_req.is_empty()
            && (a_cand == a_req
                || (a_req.len() >= 3 && a_cand.contains(&a_req))
                || (a_cand.len() >= 3 && a_req.contains(&a_cand))
                || (!a_req_compact.is_empty() && a_cand_compact == a_req_compact)
                || (a_req_compact.len() >= 4 && a_cand_compact.contains(&a_req_compact)));
        if artist_match {
            score += 30;
        }

        // A title that carries the artist prefix is self-identifying even when
        // the uploader is a fan channel ("Death In June - The Trigger").
        let lower_full = cand_title.trim().to_lowercase();
        if !a_req.is_empty() && lower_full.starts_with(&a_req) {
            score += 30;
        }

        // Cross-script transliteration (Arabic request vs Latin candidate) is not a mismatch
        // e.g. "زياد رحباني" vs "Ziad Rahbani" or "خلاص" vs "Khalas".
        // For those, title evidence alone is sufficient if it's exact.
        let cross_artist = Self::contains_arabic(req_artist) != Self::contains_arabic(cand_artist);
        let cross_title = Self::contains_arabic(req_title) != Self::contains_arabic(cand_title);
        if cross_artist && title_ok && exact {
            // Exact title with cross-script artist transliteration is highly confident
            // Ensure score passes threshold even without artist points
            if score < 70 {
                score = 70;
            }
            return score;
        }
        if cross_title && title_ok {
            // Cross-script title transliteration — accept strong title match
            if score < 60 {
                score = 60;
            }
            if score >= 60 {
                return score;
            }
        }
        // No artist info at all: only an exact title match is acceptable.
        let threshold = if a_req.is_empty() { 60 } else { 70 };
        if title_ok && score >= threshold {
            score
        } else {
            0
        }
    }

    fn format_duration(ms: Option<i64>) -> (String, Option<u32>) {
        let sec = ms.map(|m| (m / 1000) as u32);
        if let Some(total_sec) = sec {
            let mins = total_sec / 60;
            let secs = total_sec % 60;
            (format!("{}:{:02}", mins, secs), Some(total_sec))
        } else {
            ("0:00".to_string(), None)
        }
    }

    pub fn is_url(input: &str) -> bool {
        let trimmed = input.trim();
        trimmed.starts_with("http://")
            || trimmed.starts_with("https://")
            || trimmed.contains("soundcloud.com")
            || trimmed.contains("on.soundcloud.com")
    }

    /// Extracts the numeric track ID from legacy API-form links like
    /// `https://api.soundcloud.com/tracks/537130554` or
    /// `https://api-v2.soundcloud.com/tracks/537130554?client_id=...`.
    pub fn extract_api_track_id(input: &str) -> Option<String> {
        let lower = input.trim().to_lowercase();
        if !(lower.contains("api.soundcloud.com/tracks/")
            || lower.contains("api-v2.soundcloud.com/tracks/"))
        {
            return None;
        }
        let after = input.split("/tracks/").nth(1)?;
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            None
        } else {
            Some(digits)
        }
    }

    pub async fn resolve_url_tracks(url_str: &str) -> Result<Vec<AppTrack>, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .map_err(|e| e.to_string())?;

        // 0. Legacy API-form links (api[.-v2.]soundcloud.com/tracks/<id>) can't
        // go through /resolve — fetch the track JSON directly by numeric ID.
        let trimmed_input = url_str.trim();
        if let Some(numeric_id) = Self::extract_api_track_id(trimmed_input) {
            let endpoint = format!(
                "https://api-v2.soundcloud.com/tracks/{}?client_id={}",
                numeric_id, client_id
            );
            let resp = http
                .get(&endpoint)
                .send()
                .await
                .map_err(|e| format!("SoundCloud track fetch failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!(
                    "SoundCloud track fetch failed with HTTP {}",
                    resp.status()
                ));
            }
            let val: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse track JSON: {e}"))?;
            let mut results = Vec::new();
            if let Some(track) = Self::json_val_to_app_track(&client, &val).await {
                results.push(track);
            }
            return Ok(results);
        }

        // 1. Unshorten URL by following HTTP redirects (e.g. on.soundcloud.com -> soundcloud.com/...)
        let resp = http
            .get(url_str.trim())
            .send()
            .await
            .map_err(|e| format!("Failed to reach link: {e}"))?;

        let final_url = resp.url().as_str().to_string();

        // 2. Query SoundCloud API /resolve endpoint
        let resolve_endpoint = format!(
            "https://api-v2.soundcloud.com/resolve?url={}&client_id={}",
            urlencoding::encode(&final_url),
            client_id
        );

        let resolve_resp = http
            .get(&resolve_endpoint)
            .send()
            .await
            .map_err(|e| format!("SoundCloud resolve request failed: {e}"))?;

        if !resolve_resp.status().is_success() {
            return Err(format!(
                "SoundCloud link resolve failed with HTTP {}",
                resolve_resp.status()
            ));
        }

        let val: serde_json::Value = resolve_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse resolve JSON: {e}"))?;

        let kind = val.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        let mut results = Vec::new();

        if kind == "track" {
            if let Some(track) = Self::json_val_to_app_track(&client, &val).await {
                results.push(track);
            }
        } else if kind == "playlist" {
            let playlist_title = val
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("SoundCloud Playlist")
                .to_string();

            if let Some(tracks_arr) = val.get("tracks").and_then(|t| t.as_array()) {
                let mut full_tracks = tracks_arr.clone();

                let stub_ids: Vec<String> = tracks_arr
                    .iter()
                    .filter(|t| t.get("title").is_none() && t.get("id").is_some())
                    .filter_map(|t| t.get("id").and_then(|i| i.as_i64()).map(|i| i.to_string()))
                    .collect();

                if !stub_ids.is_empty() {
                    for chunk in stub_ids.chunks(50) {
                        let ids_param = chunk.join(",");
                        let tracks_endpoint = format!(
                            "https://api-v2.soundcloud.com/tracks?ids={}&client_id={}",
                            ids_param, client_id
                        );
                        if let Ok(resp) = http.get(&tracks_endpoint).send().await {
                            if let Ok(hydrated_vec) = resp.json::<Vec<serde_json::Value>>().await {
                                for h_track in hydrated_vec {
                                    if let Some(h_id) = h_track.get("id").and_then(|i| i.as_i64()) {
                                        if let Some(pos) = full_tracks.iter().position(|t| {
                                            t.get("id").and_then(|i| i.as_i64()) == Some(h_id)
                                        }) {
                                            full_tracks[pos] = h_track;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                for t_val in &full_tracks {
                    if let Some(mut track) = Self::json_val_to_app_track(&client, t_val).await {
                        track.album = Some(playlist_title.clone());
                        results.push(track);
                    }
                }
            }
        } else if kind == "user" {
            if let Some(user_id) = val.get("id").and_then(|i| i.as_i64()) {
                return Self::get_user_tracks(&user_id.to_string()).await;
            }
        }

        Ok(results)
    }

    async fn json_val_to_app_track(
        _client: &SCClient,
        val: &serde_json::Value,
    ) -> Option<AppTrack> {
        let track_id = val.get("id")?.as_i64()?;
        let raw_title = val
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled Track");

        let raw_uploader = val
            .get("user")
            .and_then(|u| u.get("username"))
            .and_then(|v| v.as_str())
            .unwrap_or("SoundCloud Artist");

        let uploader_url = val
            .get("user")
            .and_then(|u| u.get("permalink_url"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .or_else(|| {
                val.get("user")
                    .and_then(|u| u.get("permalink"))
                    .and_then(|v| v.as_str())
                    .map(|p| format!("https://soundcloud.com/{}", p))
            });

        // Intelligently resolve canonical artist & clean title with confidence gate
        let resolved = crate::artist_resolver::resolve_soundcloud_metadata(raw_title, raw_uploader);

        let duration_ms = val.get("duration").and_then(|v| v.as_i64());
        let (d_str, d_sec) = Self::format_duration(duration_ms);

        let artwork = val
            .get("artwork_url")
            .and_then(|v| v.as_str())
            .map(|s| s.replace("-large.", "-t500x500."))
            .or_else(|| {
                val.get("user")
                    .and_then(|u| u.get("avatar_url"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            });

        let created_at = val
            .get("created_at")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        // Human-facing permalink (https://soundcloud.com/artist/track) used for
        // copy-link — never the api.soundcloud.com JSON endpoint.
        let external_url = val
            .get("permalink_url")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        Some(AppTrack {
            id: Some(format!("sc_{}", track_id)),
            t: resolved.title,
            a: resolved.artist,
            d: d_str,
            album: None,
            duration_sec: d_sec,
            cover_url: artwork,
            audio_url: None, // Stream URL resolved lazily on demand
            date_added: created_at,
            confidence: Some(resolved.confidence),
            original_uploader: Some(resolved.original_uploader),
            uploader_name: Some(raw_uploader.to_string()),
            uploader_url,
            external_url,
            artist_source: Some(resolved.artist_source),
            ..Default::default()
        })
    }

    pub async fn resolve_audio_stream(title: &str, artist: &str) -> Option<String> {
        debug!(
            "[SoundCloud] resolve_audio_stream '{}' by '{}'",
            title, artist
        );
        if Self::is_url(title) {
            if let Ok(tracks) = Self::resolve_url_tracks(title).await {
                if let Some(t) = tracks.into_iter().next() {
                    if let Some(url) = t.audio_url {
                        info!("[SoundCloud] resolved URL title -> stream");
                        return Some(url);
                    }
                }
            }
        }
        if Self::is_url(artist) {
            if let Ok(tracks) = Self::resolve_url_tracks(artist).await {
                if let Some(t) = tracks.into_iter().next() {
                    if let Some(url) = t.audio_url {
                        info!("[SoundCloud] resolved URL artist -> stream");
                        return Some(url);
                    }
                }
            }
        }

        let client = Self::get_client().await.ok()?;
        let query_str = format!("{} {}", artist, title);
        let q = TracksQuery {
            q: Some(query_str),
            limit: Some(10),
            ..Default::default()
        };

        let sc: &SCClient = &client;
        let qr = &q;
        let tracks =
            match Self::with_client_id_refresh(sc, move || sc.search_tracks(Some(qr))).await {
                Ok(t) => t,
                Err(e) => {
                    warn!(
                        "[SoundCloud] search failed for '{}' by '{}': {e}",
                        title, artist
                    );
                    return None;
                }
            };
        debug!(
            "[SoundCloud] found {} search results",
            tracks.collection.len()
        );

        // Verify candidate metadata BEFORE spending API calls on stream
        // resolution, and never play a candidate that isn't the requested
        // track — even if it's the only playable result.
        let mut best: Option<(u32, String)> = None;
        for sc_track in tracks.collection {
            let cand_title = sc_track.title.as_deref().unwrap_or("");
            let cand_artist = sc_track
                .user
                .as_ref()
                .and_then(|u| u.username.as_deref())
                .unwrap_or("");

            let score = Self::score_candidate_match(cand_title, cand_artist, title, artist);
            if score == 0 {
                debug!(
                    "[SoundCloud] skipping mismatched result '{}' by '{}' while looking for '{}' by '{}'",
                    cand_title, cand_artist, title, artist
                );
                continue;
            }

            let Some(track_id) = sc_track.id else {
                continue;
            };
            let id = Identifier::Id(track_id);

            let mut stream_url: Option<String> = None;
            if let Ok(url) =
                Self::stream_url_if_offered(&client, &sc_track, &id, StreamType::Progressive).await
            {
                if !url.contains("/preview/") {
                    stream_url = Some(url);
                } else {
                    debug!(
                        "[SoundCloud] skipping 30-second preview URL for verified track {:?}",
                        track_id
                    );
                }
            }
            if stream_url.is_none() {
                if let Ok(url) =
                    Self::stream_url_if_offered(&client, &sc_track, &id, StreamType::Hls).await
                {
                    if !url.contains("/preview/") {
                        stream_url = Some(url);
                    } else {
                        debug!("[SoundCloud] skipping 30-second preview HLS URL for verified track {:?}", track_id);
                    }
                }
            }

            if let Some(url) = stream_url {
                info!(
                    "[SoundCloud] verified match '{}' by '{}' (track {:?}, score {}) → stream",
                    cand_title, cand_artist, track_id, score
                );
                match &best {
                    Some((best_score, _)) if *best_score >= score => {}
                    _ => best = Some((score, url)),
                }
            }
        }

        if let Some((score, url)) = best {
            info!(
                "[SoundCloud] resolved verified stream (best score {})",
                score
            );
            return Some(url);
        }
        warn!(
            "[SoundCloud] no verified playable stream found for '{}' by '{}' — refusing to play an unverified match",
            title, artist
        );
        None
    }

    /// Resolve a stream for an exact SoundCloud track ID, but only after
    /// verifying the track's own metadata matches the requested title/artist.
    /// Used when the user picked a specific SoundCloud track (sc_<id>) so a
    /// fuzzy search can never substitute a different song.
    pub async fn resolve_track_stream_verified(
        identifier: &str,
        title: &str,
        artist: &str,
    ) -> Option<String> {
        let client = Self::get_client().await.ok()?;
        let id_clean = identifier.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);

        // Fetch the track's own metadata for verification.
        let sc: &SCClient = &client;
        let idr = &id;
        let track = match Self::with_client_id_refresh(sc, move || sc.get_track(idr)).await {
            Ok(t) => t,
            Err(e) => {
                warn!("[SoundCloud] exact track {} lookup failed: {e}", id_clean);
                return None;
            }
        };
        let cand_title = track.title.as_deref().unwrap_or("");
        let cand_artist = track
            .user
            .as_ref()
            .and_then(|u| u.username.as_deref())
            .unwrap_or("");

        let score = Self::score_candidate_match(cand_title, cand_artist, title, artist);
        if score == 0 {
            warn!(
                "[SoundCloud] exact track {} ('{}' by '{}') does NOT match requested '{}' by '{}' — refusing to play",
                id_clean, cand_title, cand_artist, title, artist
            );
            return None;
        }
        info!(
            "[SoundCloud] exact track {} verified ('{}' by '{}', score {})",
            id_clean, cand_title, cand_artist, score
        );

        if let Ok(url) =
            Self::stream_url_if_offered(&client, &track, &id, StreamType::Progressive).await
        {
            if !url.contains("/preview/") {
                return Some(url);
            }
            debug!(
                "[SoundCloud] exact track {} has 30-second preview progressive URL",
                id_clean
            );
        }
        if let Ok(url) = Self::stream_url_if_offered(&client, &track, &id, StreamType::Hls).await {
            if !url.contains("/preview/") {
                return Some(url);
            }
            debug!(
                "[SoundCloud] exact track {} has 30-second preview HLS URL",
                id_clean
            );
        }
        warn!(
            "[SoundCloud] exact track {} has no playable (non-preview) stream",
            id_clean
        );
        None
    }

    pub async fn search_tracks(query: &str) -> Result<Vec<AppTrack>, String> {
        if Self::is_url(query) {
            return Self::resolve_url_tracks(query).await;
        }

        let client = Self::get_client().await?;
        let q = TracksQuery {
            q: Some(query.to_string()),
            limit: Some(50),
            ..Default::default()
        };

        let res = client
            .search_tracks(Some(&q))
            .await
            .map_err(|e| e.to_string())?;

        let mut tracks = Vec::new();
        for t in res.collection {
            let raw_title = t.title.as_deref().unwrap_or("Untitled Track");
            let raw_artist = t
                .user
                .as_ref()
                .and_then(|u| u.username.as_deref())
                .unwrap_or("SoundCloud Artist");

            let resolved =
                crate::artist_resolver::resolve_soundcloud_metadata(raw_title, raw_artist);
            let (d_str, d_sec) = Self::format_duration(t.duration);
            let track_id_str = t.id.map(|i: i64| format!("sc_{}", i));
            let artwork = t
                .artwork_url
                .or_else(|| t.user.as_ref().and_then(|u| u.avatar_url.clone()));

            let uploader_url = t.user.as_ref().and_then(|u| u.permalink_url.clone());

            tracks.push(AppTrack {
                id: track_id_str,
                t: resolved.title,
                a: resolved.artist,
                d: d_str,
                album: None,
                duration_sec: d_sec,
                cover_url: artwork,
                audio_url: None, // Resolved lazily on playback
                date_added: None,
                confidence: Some(resolved.confidence),
                original_uploader: Some(resolved.original_uploader),
                uploader_name: Some(raw_artist.to_string()),
                uploader_url,
                external_url: t.permalink_url.clone(),
                artist_source: Some(resolved.artist_source),
                ..Default::default()
            });
        }
        Ok(tracks)
    }

    pub async fn search_playlists(query: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let q = PlaylistsQuery {
            q: Some(query.to_string()),
            limit: Some(50),
            ..Default::default()
        };
        let playlists = client
            .search_playlists(Some(&q))
            .await
            .map_err(|e| e.to_string())?;
        serde_json::to_value(playlists).map_err(|e| e.to_string())
    }

    pub async fn search_users(query: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let q = UsersQuery {
            q: Some(query.to_string()),
            limit: Some(50),
            ..Default::default()
        };
        let users = client
            .search_users(Some(&q))
            .await
            .map_err(|e| e.to_string())?;
        serde_json::to_value(users).map_err(|e| e.to_string())
    }

    pub async fn get_stream_url(identifier_str: &str) -> Result<String, String> {
        let client = Self::get_client().await?;
        let id_clean = identifier_str.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);
        let track = client.get_track(&id).await.map_err(|e| e.to_string())?;

        if let Ok(url) =
            Self::stream_url_if_offered(&client, &track, &id, StreamType::Progressive).await
        {
            if !url.contains("/preview/") {
                return Ok(url);
            }
        }
        let hls_url = Self::stream_url_if_offered(&client, &track, &id, StreamType::Hls).await?;
        if hls_url.contains("/preview/") {
            return Err("SoundCloud stream is a 30-second preview".to_string());
        }
        Ok(hls_url)
    }

    pub async fn get_track_details(identifier_str: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let id_clean = identifier_str.trim_start_matches("sc_");

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .map_err(|e| e.to_string())?;

        // Fetch raw track JSON directly from API (gives us description, playback_count, likes_count, etc.)
        let track_url = format!(
            "https://api-v2.soundcloud.com/tracks/{}?client_id={}",
            id_clean, client_id
        );
        let comments_url = format!(
            "https://api-v2.soundcloud.com/tracks/{}/comments?client_id={}&limit=200&threaded=0&filter_replies=0",
            id_clean, client_id
        );

        let id = Self::parse_identifier(id_clean);

        // Fetch track JSON, comments, and related ALL concurrently
        let (track_res, comments_res, related_res) = tokio::join!(
            http.get(&track_url).send(),
            http.get(&comments_url).send(),
            client.get_track_related(&id, None),
        );

        // Parse raw track JSON (has description, playback_count, likes_count, reposts_count, user, etc.)
        let track_json: serde_json::Value = match track_res {
            Ok(resp) if resp.status().is_success() => {
                resp.json().await.unwrap_or(serde_json::Value::Null)
            }
            _ => serde_json::Value::Null,
        };

        // Parse comments
        let comments_json: serde_json::Value = match comments_res {
            Ok(resp) if resp.status().is_success() => {
                resp.json().await.unwrap_or(serde_json::Value::Null)
            }
            _ => serde_json::Value::Null,
        };

        // Parse the waveform samples file from `waveform_url`. We fetch it with the
        // browser-UA http client (the same waveform soundcloud-rs exposes via its
        // get_track_waveform), instead of soundcloud-rs's internal get_track_waveform,
        // which panics on `Missing waveform URL` and uses a default reqwest UA.
        let waveform_json: serde_json::Value =
            match track_json.get("waveform_url").and_then(|v| v.as_str()) {
                Some(wf_url) => {
                    let full_url = if wf_url.contains('?') {
                        format!("{wf_url}&client_id={client_id}")
                    } else {
                        format!("{wf_url}?client_id={client_id}")
                    };
                    match http.get(&full_url).send().await {
                        Ok(resp) if resp.status().is_success() => resp
                            .json::<serde_json::Value>()
                            .await
                            .unwrap_or(serde_json::Value::Null),
                        _ => serde_json::Value::Null,
                    }
                }
                None => serde_json::Value::Null,
            };

        // Serialize related tracks
        let related_json = match related_res {
            Ok(rel) => serde_json::to_value(rel).unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let res = serde_json::json!({
            "track": track_json,
            "comments": comments_json,
            "waveform": waveform_json,
            "related": related_json,
        });

        Ok(res)
    }

    pub async fn get_playlist(identifier_str: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let id_clean = identifier_str.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);
        let playlist = client.get_playlist(&id).await.map_err(|e| e.to_string())?;
        serde_json::to_value(playlist).map_err(|e| e.to_string())
    }

    pub async fn get_user_tracks(identifier_str: &str) -> Result<Vec<AppTrack>, String> {
        let client = Self::get_client().await?;
        let id_clean = identifier_str.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);
        let tracks_resp = client
            .get_user_tracks(&id, None)
            .await
            .map_err(|e| e.to_string())?;

        let mut tracks = Vec::new();
        for t in tracks_resp.collection {
            let raw_title = t.title.as_deref().unwrap_or("Untitled Track");
            let raw_artist = t
                .user
                .as_ref()
                .and_then(|u| u.username.as_deref())
                .unwrap_or("SoundCloud Artist");

            let resolved =
                crate::artist_resolver::resolve_soundcloud_metadata(raw_title, raw_artist);
            let (d_str, d_sec) = Self::format_duration(t.duration);
            let artwork = t
                .artwork_url
                .or_else(|| t.user.as_ref().and_then(|u| u.avatar_url.clone()));

            let uploader_url = t.user.as_ref().and_then(|u| u.permalink_url.clone());

            tracks.push(AppTrack {
                id: t.id.map(|i: i64| format!("sc_{}", i)),
                t: resolved.title,
                a: resolved.artist,
                d: d_str,
                album: None,
                duration_sec: d_sec,
                cover_url: artwork,
                audio_url: None,
                date_added: None,
                confidence: Some(resolved.confidence),
                original_uploader: Some(resolved.original_uploader),
                uploader_name: Some(raw_artist.to_string()),
                uploader_url,
                external_url: t.permalink_url.clone(),
                artist_source: Some(resolved.artist_source),
                ..Default::default()
            });
        }
        Ok(tracks)
    }

    pub async fn download_track(
        identifier_str: &str,
        destination: Option<String>,
        filename: Option<String>,
    ) -> Result<String, String> {
        let client = Self::get_client().await?;
        let id_clean = identifier_str.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);
        client
            .download_track(
                &id,
                Some(&StreamType::Progressive),
                destination.as_deref(),
                filename.as_deref(),
            )
            .await
            .map_err(|e| format!("Download failed: {e}"))?;
        Ok("Download completed successfully".to_string())
    }

    pub async fn get_track_comments(identifier_str: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let id_clean = identifier_str.trim_start_matches("sc_");

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .map_err(|e| e.to_string())?;

        let url = format!(
            "https://api-v2.soundcloud.com/tracks/{}/comments?client_id={}&limit=200",
            id_clean, client_id
        );

        let resp = http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Comments request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "SoundCloud comments failed with HTTP {}",
                resp.status()
            ));
        }

        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse comments JSON: {e}"))?;

        Ok(val)
    }

    pub async fn get_related_tracks(identifier_str: &str) -> Result<Vec<AppTrack>, String> {
        let client = Self::get_client().await?;
        let id_clean = identifier_str.trim_start_matches("sc_");
        let id = Self::parse_identifier(id_clean);

        if let Ok(rel_resp) = client.get_track_related(&id, None).await {
            let mut tracks = Vec::new();
            for t in rel_resp.collection {
                let raw_title = t.title.as_deref().unwrap_or("Untitled Track");
                let raw_artist = t
                    .user
                    .as_ref()
                    .and_then(|u| u.username.as_deref())
                    .unwrap_or("SoundCloud Artist");

                let resolved =
                    crate::artist_resolver::resolve_soundcloud_metadata(raw_title, raw_artist);
                let (d_str, d_sec) = Self::format_duration(t.duration);
                let artwork = t
                    .artwork_url
                    .or_else(|| t.user.as_ref().and_then(|u| u.avatar_url.clone()));

                let uploader_url = t.user.as_ref().and_then(|u| u.permalink_url.clone());

                tracks.push(AppTrack {
                    id: t.id.map(|i: i64| format!("sc_{}", i)),
                    t: resolved.title,
                    a: resolved.artist,
                    d: d_str,
                    album: None,
                    duration_sec: d_sec,
                    cover_url: artwork,
                    audio_url: None,
                    date_added: None,
                    confidence: Some(resolved.confidence),
                    original_uploader: Some(resolved.original_uploader),
                    uploader_name: Some(raw_artist.to_string()),
                    uploader_url,
                    external_url: t.permalink_url.clone(),
                    artist_source: Some(resolved.artist_source),
                    ..Default::default()
                });
            }
            return Ok(tracks);
        }

        Ok(Vec::new())
    }

    pub async fn get_user_profile(identifier_str: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let id_clean = identifier_str.trim_start_matches("sc_");

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .map_err(|e| e.to_string())?;

        let url = format!(
            "https://api-v2.soundcloud.com/users/{}?client_id={}",
            id_clean, client_id
        );

        let resp = http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("User profile request failed: {e}"))?;

        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse user JSON: {e}"))?;

        Ok(val)
    }

    pub async fn get_user_likes(identifier_str: &str) -> Result<Vec<AppTrack>, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let id_clean = identifier_str.trim_start_matches("sc_");

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .map_err(|e| e.to_string())?;

        let url = format!(
            "https://api-v2.soundcloud.com/users/{}/likes?client_id={}&limit=50",
            id_clean, client_id
        );

        let resp = http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("User likes request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "SoundCloud user likes failed with HTTP {}",
                resp.status()
            ));
        }

        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse user likes JSON: {e}"))?;

        let mut tracks = Vec::new();
        if let Some(arr) = val.get("collection").and_then(|c| c.as_array()) {
            for item in arr {
                let track_val = item.get("track").unwrap_or(item);
                if let Some(t) = Self::json_val_to_app_track(&client, track_val).await {
                    tracks.push(t);
                }
            }
        }

        Ok(tracks)
    }

    pub async fn get_full_user_page(identifier_str: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;

        let mut id_clean = identifier_str.trim();
        if let Some(stripped) = id_clean.strip_prefix("sc:") {
            id_clean = stripped.trim();
        }
        if let Some(stripped) = id_clean.strip_prefix("sc_") {
            id_clean = stripped.trim();
        }
        if let Some(pos) = id_clean.find("soundcloud.com/") {
            let after = &id_clean[pos + "soundcloud.com/".len()..];
            let seg = after.split('/').next().unwrap_or(after);
            if !seg.is_empty() {
                id_clean = seg;
            }
        }

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
            .build()
            .map_err(|e| e.to_string())?;

        // 1. Resolve user profile JSON (numeric ID, permalink, or username search)
        let mut user_json: serde_json::Value = serde_json::Value::Null;

        if !id_clean.is_empty() && id_clean.chars().all(|c| c.is_ascii_digit()) {
            let url = format!(
                "https://api-v2.soundcloud.com/users/{}?client_id={}",
                id_clean, client_id
            );
            if let Ok(resp) = http.get(&url).send().await {
                if resp.status().is_success() {
                    user_json = resp.json().await.unwrap_or(serde_json::Value::Null);
                }
            }
        }

        if user_json.is_null() || user_json.get("id").is_none() {
            let resolve_url = format!(
                "https://api-v2.soundcloud.com/resolve?url=https://soundcloud.com/{}&client_id={}",
                urlencoding::encode(id_clean),
                client_id
            );
            if let Ok(resp) = http.get(&resolve_url).send().await {
                if resp.status().is_success() {
                    user_json = resp.json().await.unwrap_or(serde_json::Value::Null);
                }
            }
        }

        if user_json.is_null() || user_json.get("id").is_none() {
            let search_url = format!(
                "https://api-v2.soundcloud.com/search/users?q={}&client_id={}&limit=5",
                urlencoding::encode(id_clean),
                client_id
            );
            if let Ok(resp) = http.get(&search_url).send().await {
                if resp.status().is_success() {
                    if let Ok(s_val) = resp.json::<serde_json::Value>().await {
                        if let Some(arr) = s_val.get("collection").and_then(|c| c.as_array()) {
                            let exact = arr
                                .iter()
                                .find(|u| {
                                    u.get("username")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.eq_ignore_ascii_case(id_clean))
                                        .unwrap_or(false)
                                        || u.get("permalink")
                                            .and_then(|v| v.as_str())
                                            .map(|s| s.eq_ignore_ascii_case(id_clean))
                                            .unwrap_or(false)
                                })
                                .or_else(|| arr.first());

                            if let Some(u) = exact {
                                user_json = u.clone();
                            }
                        }
                    }
                }
            }
        }

        if user_json.is_null() || user_json.get("id").is_none() {
            return Err("SoundCloud user profile not found".to_string());
        }

        let user_id = user_json.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if user_id == 0 {
            return Err("Invalid SoundCloud user ID".to_string());
        }

        // 2. Fetch tracks, popular tracks, likes, reposts, playlists, related artists in parallel
        let tracks_url = format!(
            "https://api-v2.soundcloud.com/users/{}/tracks?client_id={}&limit=50",
            user_id, client_id
        );
        let top_url = format!(
            "https://api-v2.soundcloud.com/users/{}/toptracks?client_id={}&limit=20",
            user_id, client_id
        );
        let likes_url = format!(
            "https://api-v2.soundcloud.com/users/{}/likes?client_id={}&limit=50",
            user_id, client_id
        );
        let reposts_url = format!(
            "https://api-v2.soundcloud.com/stream/users/{}/reposts?client_id={}&limit=50",
            user_id, client_id
        );
        let playlists_url = format!(
            "https://api-v2.soundcloud.com/users/{}/playlists?client_id={}&limit=20",
            user_id, client_id
        );
        let related_url = format!(
            "https://api-v2.soundcloud.com/users/{}/relatedartists?client_id={}&limit=20",
            user_id, client_id
        );

        let (tracks_res, top_res, likes_res, reposts_res, playlists_res, related_res) = tokio::join!(
            http.get(&tracks_url).send(),
            http.get(&top_url).send(),
            http.get(&likes_url).send(),
            http.get(&reposts_url).send(),
            http.get(&playlists_url).send(),
            http.get(&related_url).send(),
        );

        let tracks_raw: serde_json::Value = match tracks_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let top_raw: serde_json::Value = match top_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let likes_raw: serde_json::Value = match likes_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let reposts_raw: serde_json::Value = match reposts_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let playlists_raw: serde_json::Value = match playlists_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        let related_raw: serde_json::Value = match related_res {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(serde_json::Value::Null),
            _ => serde_json::Value::Null,
        };

        Ok(serde_json::json!({
            "user": user_json,
            "tracks": tracks_raw,
            "top_tracks": top_raw,
            "likes": likes_raw,
            "reposts": reposts_raw,
            "playlists": playlists_raw,
            "related_artists": related_raw,
        }))
    }

    pub async fn search_tracks_filtered(
        query: String,
        genre: Option<String>,
    ) -> Result<Vec<AppTrack>, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .map_err(|e| e.to_string())?;

        let mut url = format!(
            "https://api-v2.soundcloud.com/search/tracks?q={}&client_id={}&limit=50",
            urlencoding::encode(&query),
            client_id
        );

        if let Some(g) = genre {
            if !g.trim().is_empty() {
                url.push_str(&format!("&genres={}", urlencoding::encode(&g.trim())));
            }
        }

        let resp = http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Search filtered request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "SoundCloud search failed with HTTP {}",
                resp.status()
            ));
        }

        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse search JSON: {e}"))?;

        let mut tracks = Vec::new();
        if let Some(arr) = val.get("collection").and_then(|c| c.as_array()) {
            for track_val in arr {
                if let Some(t) = Self::json_val_to_app_track(&client, track_val).await {
                    tracks.push(t);
                }
            }
        }

        Ok(tracks)
    }

    pub async fn fetch_my_soundcloud_library(input: &str) -> Result<serde_json::Value, String> {
        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let clean = input.trim();

        if clean.is_empty() {
            return Err("Username, profile link, or OAuth token cannot be empty".to_string());
        }

        let http = HttpClient::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
            .build()
            .map_err(|e| e.to_string())?;

        // 1. Try OAuth Token flow if clean input looks like an OAuth token or header
        if clean.starts_with("2-")
            || clean.starts_with("OAuth ")
            || clean.contains('-') && clean.len() > 25 && !clean.contains("soundcloud.com")
        {
            let token_val = clean.trim_start_matches("OAuth ").trim();
            let auth_header = format!("OAuth {}", token_val);
            let me_url = format!("https://api-v2.soundcloud.com/me?client_id={}", client_id);
            if let Ok(resp) = http
                .get(&me_url)
                .header("Authorization", &auth_header)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(me_json) = resp.json::<serde_json::Value>().await {
                        // Fetch OAuth likes with cursor pagination & 429 retry
                        let likes_url = format!("https://api-v2.soundcloud.com/me/likes/tracks?client_id={}&limit=200&linked_partitioning=true", client_id);
                        let liked_tracks = Self::fetch_soundcloud_paginated_collection(
                            &http,
                            &likes_url,
                            Some(&auth_header),
                            &client,
                            &client_id,
                        )
                        .await;

                        // Fetch OAuth reposts with cursor pagination & 429 retry
                        let reposts_url = format!("https://api-v2.soundcloud.com/me/reposts/tracks?client_id={}&limit=200&linked_partitioning=true", client_id);
                        let reposted_tracks = Self::fetch_soundcloud_paginated_collection(
                            &http,
                            &reposts_url,
                            Some(&auth_header),
                            &client,
                            &client_id,
                        )
                        .await;

                        // Fetch OAuth playlists & hydrate
                        let playlists_url = format!(
                            "https://api-v2.soundcloud.com/me/playlists?client_id={}&limit=100",
                            client_id
                        );
                        let mut hydrated_playlists = Vec::new();
                        if let Ok(p_resp) = http
                            .get(&playlists_url)
                            .header("Authorization", &auth_header)
                            .send()
                            .await
                        {
                            if p_resp.status().is_success() {
                                if let Ok(val) = p_resp.json::<serde_json::Value>().await {
                                    let arr = val
                                        .as_array()
                                        .cloned()
                                        .or_else(|| {
                                            val.get("collection")
                                                .and_then(|c| c.as_array())
                                                .cloned()
                                        })
                                        .unwrap_or_default();
                                    for pl_item in arr {
                                        let h = Self::hydrate_soundcloud_playlist(
                                            &client, &http, &client_id, &pl_item,
                                        )
                                        .await;
                                        hydrated_playlists.push(h);
                                    }
                                }
                            }
                        }

                        return Ok(serde_json::json!({
                            "profile": me_json,
                            "likes": liked_tracks,
                            "reposts": reposted_tracks,
                            "playlists": hydrated_playlists,
                        }));
                    }
                }
            }
        }

        // 2. Username or Profile Link Flow (Public Sync via resolve endpoint)
        let profile_url = if clean.starts_with("http://") || clean.starts_with("https://") {
            clean.to_string()
        } else if clean.contains("soundcloud.com") {
            format!("https://{}", clean)
        } else {
            format!("https://soundcloud.com/{}", clean.trim_start_matches('@'))
        };

        let resolve_endpoint = format!(
            "https://api-v2.soundcloud.com/resolve?url={}&client_id={}",
            urlencoding::encode(&profile_url),
            client_id
        );

        let resolve_resp = http
            .get(&resolve_endpoint)
            .send()
            .await
            .map_err(|e| format!("SoundCloud profile resolve request failed: {e}"))?;

        if !resolve_resp.status().is_success() {
            return Err(format!(
                "Could not find SoundCloud user '{}'. Please check your username or profile URL.",
                clean
            ));
        }

        let user_val: serde_json::Value = resolve_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse user profile: {e}"))?;

        let kind = user_val.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        if kind != "user" {
            return Err(format!(
                "The link '{}' is not a SoundCloud user profile.",
                clean
            ));
        }

        let user_id = user_val
            .get("id")
            .and_then(|i| i.as_i64())
            .ok_or_else(|| "User ID missing from profile".to_string())?;

        // 3. Fetch User Public Likes (with cursor pagination & 429 retry)
        let user_likes_url = format!(
            "https://api-v2.soundcloud.com/users/{}/likes?client_id={}&limit=200&linked_partitioning=true",
            user_id, client_id
        );
        let liked_tracks = Self::fetch_soundcloud_paginated_collection(
            &http,
            &user_likes_url,
            None,
            &client,
            &client_id,
        )
        .await;

        // 4. Fetch User Public Reposts / Stream (with cursor pagination & 429 retry)
        let user_reposts_url = format!(
            "https://api-v2.soundcloud.com/stream/users/{}/reposts?client_id={}&limit=200&linked_partitioning=true",
            user_id, client_id
        );
        let mut reposted_tracks = Self::fetch_soundcloud_paginated_collection(
            &http,
            &user_reposts_url,
            None,
            &client,
            &client_id,
        )
        .await;
        if reposted_tracks.is_empty() {
            let alt_reposts_url = format!(
                "https://api-v2.soundcloud.com/users/{}/reposts?client_id={}&limit=200&linked_partitioning=true",
                user_id, client_id
            );
            reposted_tracks = Self::fetch_soundcloud_paginated_collection(
                &http,
                &alt_reposts_url,
                None,
                &client,
                &client_id,
            )
            .await;
        }

        // 5. Fetch User Public Playlists & Hydrate
        let user_playlists_url = format!(
            "https://api-v2.soundcloud.com/users/{}/playlists?client_id={}&limit=100",
            user_id, client_id
        );
        let mut hydrated_playlists = Vec::new();
        if let Ok(resp) = http.get(&user_playlists_url).send().await {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    let arr = val
                        .as_array()
                        .cloned()
                        .or_else(|| val.get("collection").and_then(|c| c.as_array()).cloned())
                        .unwrap_or_default();
                    for pl_item in arr {
                        let h =
                            Self::hydrate_soundcloud_playlist(&client, &http, &client_id, &pl_item)
                                .await;
                        hydrated_playlists.push(h);
                    }
                }
            }
        }

        Ok(serde_json::json!({
            "profile": user_val,
            "likes": liked_tracks,
            "reposts": reposted_tracks,
            "playlists": hydrated_playlists,
        }))
    }

    /// Fetches a paginated endpoint from SoundCloud API, following `next_href` with 429 backoff retry.
    async fn fetch_soundcloud_paginated_collection(
        http: &HttpClient,
        initial_url: &str,
        auth_header: Option<&str>,
        client: &SCClient,
        client_id: &str,
    ) -> Vec<AppTrack> {
        let mut tracks = Vec::new();
        let mut current_url = Some(initial_url.to_string());
        let mut pages = 0;

        while let Some(url) = current_url {
            if pages >= 50000 {
                break;
            }
            pages += 1;

            let mut retries = 0;
            let mut response_val: Option<serde_json::Value> = None;

            while retries < 3 {
                let mut req = http.get(&url);
                if let Some(auth) = auth_header {
                    req = req.header("Authorization", auth);
                }

                match req.send().await {
                    Ok(resp) => {
                        if resp.status().as_u16() == 429 {
                            let wait_sec = resp
                                .headers()
                                .get("retry-after")
                                .and_then(|h| h.to_str().ok())
                                .and_then(|s| s.parse::<u64>().ok())
                                .unwrap_or(2);
                            tokio::time::sleep(tokio::time::Duration::from_secs(wait_sec)).await;
                            retries += 1;
                            continue;
                        } else if resp.status().is_success() {
                            if let Ok(val) = resp.json::<serde_json::Value>().await {
                                response_val = Some(val);
                            }
                            break;
                        } else {
                            break;
                        }
                    }
                    Err(_) => {
                        retries += 1;
                        tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
                    }
                }
            }

            let val = match response_val {
                Some(v) => v,
                None => break,
            };

            if let Some(arr) = val
                .get("collection")
                .and_then(|c| c.as_array())
                .or_else(|| val.as_array())
            {
                let mut stub_ids = Vec::new();
                for item in arr {
                    let track_val = item
                        .get("track")
                        .or_else(|| item.get("target"))
                        .unwrap_or(item);
                    if track_val.get("title").is_none() {
                        if let Some(id_num) = track_val.get("id").and_then(|i| i.as_i64()) {
                            stub_ids.push(id_num.to_string());
                        }
                    }
                }

                if !stub_ids.is_empty() {
                    for chunk in stub_ids.chunks(50) {
                        let ids_param = chunk.join(",");
                        let tracks_endpoint = format!(
                            "https://api-v2.soundcloud.com/tracks?ids={}&client_id={}",
                            ids_param, client_id
                        );
                        if let Ok(resp) = http.get(&tracks_endpoint).send().await {
                            if let Ok(hydrated_vec) = resp.json::<Vec<serde_json::Value>>().await {
                                for h_track in hydrated_vec {
                                    if let Some(t) =
                                        Self::json_val_to_app_track(client, &h_track).await
                                    {
                                        tracks.push(t);
                                    }
                                }
                            }
                        }
                    }
                }

                for item in arr {
                    let track_val = item
                        .get("track")
                        .or_else(|| item.get("target"))
                        .unwrap_or(item);
                    if track_val.get("title").is_some() {
                        if let Some(mut t) = Self::json_val_to_app_track(client, track_val).await {
                            if let Some(like_created_at) =
                                item.get("created_at").and_then(|v| v.as_str())
                            {
                                t.date_added = Some(like_created_at.to_string());
                            }
                            tracks.push(t);
                        }
                    }
                }
            }

            current_url = val.get("next_href").and_then(|v| v.as_str()).map(|s| {
                if s.contains("client_id=") {
                    s.to_string()
                } else {
                    format!("{}&client_id={}", s, client_id)
                }
            });
        }

        tracks
    }

    async fn hydrate_soundcloud_playlist(
        client: &SCClient,
        http: &HttpClient,
        client_id: &str,
        pl_val: &serde_json::Value,
    ) -> serde_json::Value {
        let title = pl_val
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("SoundCloud Playlist")
            .to_string();

        let description = pl_val
            .get("description")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let artwork_url = pl_val
            .get("artwork_url")
            .and_then(|v| v.as_str())
            .map(|s| s.replace("-large.", "-t500x500."));

        let mut app_tracks = Vec::new();
        if let Some(tracks_arr) = pl_val.get("tracks").and_then(|t| t.as_array()) {
            let mut full_tracks = tracks_arr.clone();

            let stub_ids: Vec<String> = tracks_arr
                .iter()
                .filter(|t| t.get("title").is_none() && t.get("id").is_some())
                .filter_map(|t| t.get("id").and_then(|i| i.as_i64()).map(|i| i.to_string()))
                .collect();

            if !stub_ids.is_empty() {
                for chunk in stub_ids.chunks(50) {
                    let ids_param = chunk.join(",");
                    let tracks_endpoint = format!(
                        "https://api-v2.soundcloud.com/tracks?ids={}&client_id={}",
                        ids_param, client_id
                    );
                    if let Ok(resp) = http.get(&tracks_endpoint).send().await {
                        if let Ok(hydrated_vec) = resp.json::<Vec<serde_json::Value>>().await {
                            for h_track in hydrated_vec {
                                if let Some(h_id) = h_track.get("id").and_then(|i| i.as_i64()) {
                                    if let Some(pos) = full_tracks.iter().position(|t| {
                                        t.get("id").and_then(|i| i.as_i64()) == Some(h_id)
                                    }) {
                                        full_tracks[pos] = h_track;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            for t_val in &full_tracks {
                if let Some(mut track) = Self::json_val_to_app_track(client, t_val).await {
                    track.album = Some(title.clone());
                    app_tracks.push(track);
                }
            }
        }

        serde_json::json!({
            "title": title,
            "description": description,
            "artwork_url": artwork_url,
            "tracks": app_tracks,
        })
    }

    /// Runs a 1-click OAuth authorization flow with local HTTP callback listener for SoundCloud
    pub async fn start_pkce_auth_flow(
        _app: &tauri::AppHandle,
    ) -> Result<serde_json::Value, String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let client = Self::get_client().await?;
        let client_id = client.get_client_id_value().await;
        let redirect_uri = "http://127.0.0.1:8889/callback";

        let listener = tokio::net::TcpListener::bind("127.0.0.1:8889")
            .await
            .map_err(|e| {
                format!(
                    "Could not start local auth callback server on port 8889: {}",
                    e
                )
            })?;

        let auth_url = format!(
            "https://soundcloud.com/connect?client_id={}&response_type=code_and_token&redirect_uri={}&scope=non-expiring",
            client_id,
            urlencoding::encode(redirect_uri)
        );

        let _ = tauri_plugin_opener::open_url(&auth_url, None::<&str>);

        let (mut socket, _) =
            tokio::time::timeout(tokio::time::Duration::from_secs(120), listener.accept())
                .await
                .map_err(|_| "OAuth authorization timed out. Please try again.")?
                .map_err(|e| e.to_string())?;

        let mut buf = [0u8; 4096];
        let n = socket.read(&mut buf).await.map_err(|e| e.to_string())?;
        let req_str = String::from_utf8_lossy(&buf[..n]);

        let mut extracted_token = req_str
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|path| {
                if let Some(code) = path.split("code=").nth(1) {
                    Some(code.split('&').next().unwrap_or("").to_string())
                } else if let Some(token) = path.split("access_token=").nth(1) {
                    Some(token.split('&').next().unwrap_or("").to_string())
                } else if let Some(token) = path.split("oauth_token=").nth(1) {
                    Some(token.split('&').next().unwrap_or("").to_string())
                } else {
                    None
                }
            })
            .unwrap_or_default();

        let html_response = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<!DOCTYPE html><html><head><title>SoundCloud Connected</title><style>body{background:#121212;color:#ff5500;font-family:system-ui,sans-serif;text-align:center;padding-top:60px;}h1{font-size:28px;}p{color:#b3b3b3;}</style></head><body><h1>☁ SoundCloud Connected Successfully!</h1><p>Syncing your library... You can close this tab now and return to Sadda.</p><script>if(window.location.hash){fetch('/token_received?'+window.location.hash.substring(1));}setTimeout(()=>window.close(),1500);</script></body></html>";
        let _ = socket.write_all(html_response.as_bytes()).await;
        let _ = socket.flush().await;

        if extracted_token.is_empty() {
            if let Ok(Ok((mut second_socket, _))) =
                tokio::time::timeout(tokio::time::Duration::from_secs(5), listener.accept()).await
            {
                let mut buf2 = [0u8; 2048];
                if let Ok(n2) = second_socket.read(&mut buf2).await {
                    let req2_str = String::from_utf8_lossy(&buf2[..n2]);
                    if let Some(tok) = req2_str
                        .split("access_token=")
                        .nth(1)
                        .or_else(|| req2_str.split("code=").nth(1))
                    {
                        extracted_token = tok.split('&').next().unwrap_or("").to_string();
                    }
                }
                let _ = second_socket.write_all(b"HTTP/1.1 200 OK\r\n\r\nOK").await;
            }
        }

        if extracted_token.is_empty() {
            return Err(
                "Could not obtain authorization code or token from SoundCloud.".to_string(),
            );
        }

        Self::fetch_my_soundcloud_library(&extracted_token).await
    }
}

/// Regression tests for the playback failure taxonomy
/// (docs/PLAYBACK_FAILURES.md): SoundCloud client_id rotation.
#[cfg(test)]
mod client_id_rotation_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    #[test]
    fn only_a_401_means_the_client_id_rotated() {
        assert!(SoundCloudService::is_client_id_rejected(
            "HTTP 401: {\"code\":401,\"message\":\"\"}"
        ));
        // Per-track refusals: a new client_id would not help.
        assert!(!SoundCloudService::is_client_id_rejected(
            "HTTP 403: geo blocked"
        ));
        assert!(!SoundCloudService::is_client_id_rejected(
            "HTTP 404: not found"
        ));
        assert!(!SoundCloudService::is_client_id_rejected(
            "Missing resolved stream URL"
        ));
        // A 401 somewhere in a body or id is not a status line.
        assert!(!SoundCloudService::is_client_id_rejected(
            "HTTP 404: track 4012345 not found"
        ));
    }

    #[test]
    fn client_id_refresh_is_rate_limited() {
        let now = Instant::now();
        assert!(SoundCloudService::client_id_refresh_allowed(None, now));
        assert!(!SoundCloudService::client_id_refresh_allowed(
            Some(now),
            now
        ));
        let later = now + CLIENT_ID_REFRESH_MIN_INTERVAL + Duration::from_secs(1);
        assert!(SoundCloudService::client_id_refresh_allowed(
            Some(now),
            later
        ));
    }

    fn offline_client() -> SCClient {
        SCClient {
            client_id: RwLock::new("old-client-id".to_string()),
            retry_config: RetryConfig::default(),
        }
    }

    // A non-401 error must pass through untouched: no scrape, no retry.
    #[tokio::test]
    async fn other_errors_are_not_retried() {
        let client = offline_client();
        let counter = AtomicUsize::new(0);
        let calls = &counter;
        let res: Result<(), soundcloud_rs::Error> =
            SoundCloudService::with_client_id_refresh(&client, move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Err(soundcloud_rs::Error::new("HTTP 404: gone"))
            })
            .await;
        assert!(res.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    // With a refresh not allowed (one just happened), a 401 returns the
    // original error after one call instead of looping on the scrape.
    #[tokio::test]
    async fn a_401_while_rate_limited_returns_the_original_error() {
        *LAST_CLIENT_ID_REFRESH.lock().await = Some(Instant::now());
        let client = offline_client();
        let counter = AtomicUsize::new(0);
        let calls = &counter;
        let res: Result<(), soundcloud_rs::Error> =
            SoundCloudService::with_client_id_refresh(&client, move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Err(soundcloud_rs::Error::new("HTTP 401: unauthorized"))
            })
            .await;
        let err = res.expect_err("must fail");
        assert!(err.to_string().starts_with("HTTP 401"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(*client.client_id.read().await, "old-client-id");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track_with(protocols: &[StreamType]) -> soundcloud_rs::Track {
        soundcloud_rs::Track {
            media: Some(soundcloud_rs::Media {
                transcodings: Some(
                    protocols
                        .iter()
                        .map(|p| soundcloud_rs::Transcoding {
                            url: Some("https://api-v2.soundcloud.com/media/x/stream".into()),
                            format: Some(soundcloud_rs::TranscodingFormat {
                                protocol: Some(p.clone()),
                                mime_type: None,
                            }),
                            ..Default::default()
                        })
                        .collect(),
                ),
            }),
            ..Default::default()
        }
    }

    #[test]
    fn an_hls_only_track_is_never_asked_for_progressive() {
        let hls_only = track_with(&[StreamType::Hls]);
        assert!(!SoundCloudService::offers_stream(
            &hls_only,
            &StreamType::Progressive
        ));
        assert!(SoundCloudService::offers_stream(
            &hls_only,
            &StreamType::Hls
        ));
    }

    #[test]
    fn a_track_without_media_offers_no_stream() {
        let bare = soundcloud_rs::Track::default();
        assert!(!SoundCloudService::offers_stream(
            &bare,
            &StreamType::Progressive
        ));
        assert!(!SoundCloudService::offers_stream(&bare, &StreamType::Hls));
    }

    #[test]
    fn strip_artist_prefix_survives_lowercase_byte_expansion() {
        // İ (U+0130) lowercases to 'i' + U+0307: 3 bytes where the original
        // has 2. The old implementation computed the slice offset on the
        // lowercased string (which can be longer) and then sliced the
        // ORIGINAL title with it — here that lands inside 汉 (bytes 4..7 of
        // "İbo汉 Song") and panicked the whole app. Must strip cleanly.
        let stripped = SoundCloudService::strip_artist_prefix("İbo汉 Song", "İbo");
        assert_eq!(stripped, "汉 Song");
    }

    #[test]
    fn rejects_same_artist_different_track() {
        // THE bug: 'Death of the West' (Olav.Seyh) must NOT satisfy a request
        // for 'The Trigger' by 'Death In June' — same artist, wrong song.
        let score = SoundCloudService::score_candidate_match(
            "Death In June - Death Of The West",
            "Olav.Seyh",
            "The Trigger",
            "Death In June",
        );
        assert_eq!(score, 0, "same artist, different track must be rejected");
    }

    #[test]
    fn rejects_other_artist_tracks_in_search() {
        let score = SoundCloudService::score_candidate_match(
            "Death in June - The Calling (mk II)",
            "Beto A. ♫",
            "The Trigger",
            "Death In June",
        );
        assert_eq!(score, 0, "other track by fan channel must be rejected");
    }

    #[test]
    fn accepts_exact_match() {
        let score = SoundCloudService::score_candidate_match(
            "The Trigger",
            "Death In June",
            "The Trigger",
            "Death In June",
        );
        assert!(score >= 70, "exact match must be accepted, got {score}");
    }

    #[test]
    fn accepts_feat_variant() {
        let score = SoundCloudService::score_candidate_match(
            "The Trigger (feat. Douglas P)",
            "Death In June",
            "The Trigger",
            "Death In June",
        );
        assert!(score >= 70, "feat. variant must be accepted, got {score}");
    }

    #[test]
    fn accepts_artist_prefixed_title_on_fan_channel() {
        // Fan-channel uploader, but the title is self-identifying.
        let score = SoundCloudService::score_candidate_match(
            "Death In June - The Trigger",
            "SomeFanChannel",
            "The Trigger",
            "Death In June",
        );
        assert!(
            score >= 70,
            "artist-prefixed title must be accepted, got {score}"
        );
    }

    #[test]
    fn rejects_cover_by_other_artist() {
        let score = SoundCloudService::score_candidate_match(
            "The Trigger",
            "Some Cover Band",
            "The Trigger",
            "Death In June",
        );
        assert_eq!(score, 0, "cover by another artist must be rejected");
    }

    #[test]
    fn rejects_short_title_substring_false_positive() {
        // 'Not' must not match 'Not Only Did I Lose You'.
        let score = SoundCloudService::score_candidate_match(
            "Not Only Did I Lose You",
            "Big Thief",
            "Not",
            "Big Thief",
        );
        assert_eq!(score, 0, "short titles must require exact equality");
    }

    #[test]
    fn accepts_topic_suffix_uploader() {
        let score = SoundCloudService::score_candidate_match(
            "The Trigger",
            "Death In June - Topic",
            "The Trigger",
            "Death In June",
        );
        assert!(
            score >= 70,
            "Topic-suffixed uploader must match, got {score}"
        );
    }
}
