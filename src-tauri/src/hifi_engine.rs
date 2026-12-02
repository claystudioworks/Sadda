use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use log::{debug, info, warn};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;

use crate::artist_resolver::RawTrackInput;
use crate::models::{AlbumPageData, ResolvedTrack, SearchAlbum, SearchArtist, Track};

pub struct HifiEngine;

/// Year prefix of a Tidal `streamStartDate` (e.g. "2024-04-01" → "2024").
/// Char-based: a non-ASCII date must not panic the command thread.
fn stream_start_year(s: &str) -> String {
    s.chars().take(4).collect()
}

/// HTTP status from the Hi-Fi search that means the service is down for
/// now (not "this song is not on Tidal").
pub(crate) fn hifi_search_is_outage(status: u16) -> bool {
    status >= 500 || matches!(status, 401 | 403 | 429)
}

/// Pause for the Hi-Fi tier after an outage answer: 1 min, doubling to
/// 30 min; the first good answer resets it. The app log had 499 searches,
/// 0 hits, a median 363 ms (p90 819 ms) each before any YouTube tier ran.
static HIFI_SEARCH_BACKOFF: crate::backoff::Backoff = crate::backoff::Backoff::new(
    Duration::from_secs(60),
    Duration::from_secs(30 * 60),
);

fn normalize_hifi_base(raw: &str) -> String {
    let t = raw.trim().trim_end_matches('/');
    if t.is_empty() {
        return String::new();
    }
    if t.contains("://") {
        t.to_string()
    } else {
        format!("http://{}", t)
    }
}

impl HifiEngine {
    /// Tests connectivity to a user-provided HiFi / Tidal proxy endpoint.
    pub async fn test_endpoint(client: &Client, raw_url: &str) -> Result<Value, String> {
        let base_url = normalize_hifi_base(raw_url);
        if base_url.is_empty() {
            return Err("Endpoint URL cannot be empty".to_string());
        }

        // Test with a lightweight search query
        let test_url = format!("{}/search/?s=test", base_url);
        let resp = client
            .get(&test_url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| format!("Failed to connect to Hi-Fi endpoint: {}", e))?;

        let status = resp.status();
        if !status.is_success() {
            return Err(format!("Hi-Fi endpoint returned HTTP {}", status));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("Hi-Fi endpoint returned invalid JSON: {}", e))?;

        info!("[HifiEngine] Endpoint test successful for '{}'", base_url);
        Ok(serde_json::json!({
            "ok": true,
            "status": status.as_u16(),
            "message": "Hi-Fi endpoint is active and responding",
            "sample": body
        }))
    }

    /// Queries the Tidal / HiFi catalog for tracks, artists, and albums matching a search query.
    pub async fn search_catalog(
        client: &Client,
        raw_url: &str,
        query: &str,
    ) -> Option<(Vec<RawTrackInput>, Vec<SearchArtist>, Vec<SearchAlbum>)> {
        let base_url = normalize_hifi_base(raw_url);
        if base_url.is_empty() || query.trim().is_empty() {
            return None;
        }

        let search_url = format!(
            "{}/search/?s={}",
            base_url,
            urlencoding::encode(query.trim())
        );
        let resp = client
            .get(&search_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let json: Value = resp.json().await.ok()?;
        let track_items = Self::extract_track_items(&json)?;

        let mut tracks: Vec<RawTrackInput> = Vec::new();
        let mut artists_map: HashMap<String, SearchArtist> = HashMap::new();
        let mut albums_map: HashMap<String, SearchAlbum> = HashMap::new();

        for item in track_items {
            let track_id = match item.get("id") {
                Some(v) => v.to_string().trim_matches('"').to_string(),
                None => continue,
            };
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            if title.is_empty() {
                continue;
            }

            let artist = item
                .get("artist")
                .and_then(|a| a.get("name").and_then(|n| n.as_str()))
                .or_else(|| {
                    item.get("artists")
                        .and_then(|arr| arr.as_array())
                        .and_then(|a| a.first())
                        .and_then(|i| i.get("name").and_then(|n| n.as_str()))
                })
                .unwrap_or_default()
                .to_string();

            let album_name = item
                .get("album")
                .and_then(|a| a.get("title").and_then(|t| t.as_str()))
                .map(|s| s.to_string());

            let cover_url = item
                .get("album")
                .and_then(|a| a.get("cover").and_then(|c| c.as_str()))
                .map(|cov| {
                    if cov.starts_with("http") {
                        cov.to_string()
                    } else {
                        format!(
                            "https://resources.tidal.com/images/{}/640x640.jpg",
                            cov.replace('-', "/")
                        )
                    }
                });

            let duration_sec = item
                .get("duration")
                .and_then(|d| d.as_f64())
                .map(|d| d as u32);

            tracks.push(RawTrackInput {
                id: Some(format!("tidal_{}", track_id)),
                title,
                artist: artist.clone(),
                album: album_name.clone(),
                cover_url: cover_url.clone(),
                audio_url: None,
                duration_sec,
                source_platform: Some("tidal".to_string()),
                links: Default::default(),
            });

            // Extract artist entity
            if let Some(art) = item.get("artist") {
                let art_id = art
                    .get("id")
                    .map(|v| v.to_string().trim_matches('"').to_string());
                let art_name = art.get("name").and_then(|v| v.as_str()).unwrap_or(&artist);
                let art_pic = art.get("picture").and_then(|p| p.as_str()).map(|pic| {
                    if pic.starts_with("http") {
                        pic.to_string()
                    } else {
                        format!(
                            "https://resources.tidal.com/images/{}/750x750.jpg",
                            pic.replace('-', "/")
                        )
                    }
                });

                if let Some(ref aid) = art_id {
                    artists_map
                        .entry(aid.clone())
                        .or_insert_with(|| SearchArtist {
                            id: Some(format!("tidal_{}", aid)),
                            name: art_name.to_string(),
                            image: art_pic.unwrap_or_default(),
                            listeners: None,
                            followers: None,
                            popularity: None,
                            score: 0.0,
                        });
                }
            }

            // Extract album entity
            if let Some(alb) = item.get("album") {
                let alb_id = alb
                    .get("id")
                    .map(|v| v.to_string().trim_matches('"').to_string());
                let alb_title = alb.get("title").and_then(|v| v.as_str()).unwrap_or("");
                if let Some(ref aid) = alb_id {
                    if !alb_title.is_empty() {
                        albums_map
                            .entry(aid.clone())
                            .or_insert_with(|| SearchAlbum {
                                id: format!("tidal_{}", aid),
                                name: alb_title.to_string(),
                                artist: artist.clone(),
                                cover_url: cover_url.clone().unwrap_or_default(),
                                release_year: None,
                                release_type: Some("Album".to_string()),
                                track_count: None,
                                score: 0.0,
                            });
                    }
                }
            }
        }

        let artists = artists_map.into_values().collect();
        let albums = albums_map.into_values().collect();

        Some((tracks, artists, albums))
    }

    /// Fetches a full album by Tidal album ID from the `/album/?id={id}` endpoint.
    pub async fn fetch_tidal_album(
        client: &Client,
        raw_url: &str,
        album_id: &str,
    ) -> Option<AlbumPageData> {
        let base_url = normalize_hifi_base(raw_url);
        let clean_id = album_id.trim_start_matches("tidal_");
        if base_url.is_empty() || clean_id.is_empty() {
            return None;
        }

        let album_url = format!("{}/album/?id={}", base_url, clean_id);
        let resp = client
            .get(&album_url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let json: Value = resp.json().await.ok()?;
        let items = json
            .get("data")
            .and_then(|d| d.get("items"))
            .and_then(|i| i.as_array())
            .or_else(|| json.get("items").and_then(|i| i.as_array()))?;

        if items.is_empty() {
            return None;
        }

        let first_item = items.first()?.get("item").unwrap_or(items.first()?);
        let album_name = first_item.get("album")?.get("title")?.as_str()?.to_string();
        let artist_name = first_item
            .get("artist")
            .and_then(|a| a.get("name").and_then(|n| n.as_str()))
            .unwrap_or("Unknown Artist")
            .to_string();

        let cover_url = first_item
            .get("album")
            .and_then(|a| a.get("cover").and_then(|c| c.as_str()))
            .map(|cov| {
                if cov.starts_with("http") {
                    cov.to_string()
                } else {
                    format!(
                        "https://resources.tidal.com/images/{}/640x640.jpg",
                        cov.replace('-', "/")
                    )
                }
            })
            .unwrap_or_default();

        let release_date = first_item
            .get("streamStartDate")
            .and_then(|d| d.as_str())
            .map(stream_start_year)
            .unwrap_or_else(|| "Release".to_string());

        let mut tracks: Vec<Track> = Vec::new();
        let mut total_duration = 0.0;

        for (idx, raw_entry) in items.iter().enumerate() {
            let entry = raw_entry.get("item").unwrap_or(raw_entry);
            let tr_id = entry
                .get("id")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .unwrap_or_else(|| format!("{}_{}", clean_id, idx));
            let tr_title = entry
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled")
                .to_string();
            let tr_artist = entry
                .get("artist")
                .and_then(|a| a.get("name").and_then(|n| n.as_str()))
                .unwrap_or(&artist_name)
                .to_string();
            let tr_dur = entry
                .get("duration")
                .and_then(|d| d.as_f64())
                .unwrap_or(0.0);
            total_duration += tr_dur;

            tracks.push(Track {
                id: Some(format!("tidal_{}", tr_id)),
                t: tr_title,
                a: tr_artist,
                d: format!("{}:{:02}", (tr_dur as u64) / 60, (tr_dur as u64) % 60),
                album: Some(album_name.clone()),
                cover_url: Some(cover_url.clone()),
                duration_sec: Some(tr_dur as u32),
                audio_url: None,
                date_added: None,
                played_at: None,
                play_count: None,
                confidence: None,
                original_uploader: None,
                uploader_name: None,
                uploader_url: None,
                external_url: None,
                artist_source: Some("tidal".to_string()),
                artists: None,
                artist_id: None,
                artist_ids: None,
                album_id: None,
                // Sonora local-parity fields (models.rs Track extension):
                // HiFi/Tidal rows carry none of these.
                album_artist: None,
                track_no: None,
                disc_no: None,
                year: None,
                genre: None,
                composer: None,
                replaygain_track_gain: None,
                replaygain_track_peak: None,
                replaygain_album_gain: None,
                replaygain_album_peak: None,
                mtime: None,
                file_size: None,
                track_total: None,
                disc_total: None,
                publisher: None,
                // Tidal returns the ISRC: the cross-platform key for this recording.
                isrc: entry
                    .get("isrc")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string),
                comment: None,
                embedded_lyrics: None,
            });
        }

        let total_tracks = tracks.len();
        let album_type = if total_tracks == 1 {
            "Single"
        } else if total_tracks <= 6 {
            "EP"
        } else {
            "Album"
        };

        Some(AlbumPageData {
            name: album_name.clone(),
            artist: artist_name.clone(),
            cover_url,
            artist_avatar: None,
            release_date: release_date.clone(),
            release_year: release_date.clone(),
            total_tracks: total_tracks as u32,
            total_duration: format!("{}:00", (total_duration / 60.0) as u64),
            album_type: Some(album_type.to_string()),
            label: None,
            copyright: Some(format!("© {} {}", release_date, artist_name)),
            description: None,
            tracks,
            more_by_artist: Vec::new(),
        })
    }

    /// Resolves a track to a direct Lossless FLAC or high-quality audio stream via Hi-Fi proxy.
    pub async fn resolve_hifi_stream(
        client: &Client,
        raw_url: &str,
        quality: &str,
        title: &str,
        artist: &str,
        _album: Option<&str>,
    ) -> Option<ResolvedTrack> {
        let base_url = normalize_hifi_base(raw_url);
        if base_url.is_empty() {
            return None;
        }

        let quality_str = if quality.trim().is_empty() {
            "LOSSLESS"
        } else {
            quality.trim()
        };

        // If title/id is a direct tidal ID (e.g. tidal_20115564)
        if title.starts_with("tidal_") {
            let direct_id = title.trim_start_matches("tidal_");
            if let Some(stream_url) =
                Self::fetch_stream_url(client, &base_url, direct_id, quality_str).await
            {
                return Some(ResolvedTrack {
                    stream_url,
                    title: title.to_string(),
                    artist: artist.to_string(),
                    thumbnail: None,
                    duration_sec: None,
                    source: "hifi_tidal".to_string(),
                    source_type: Some(crate::models::StreamSource::HiFi),
                    headers: HashMap::new(),

                    loudness_db: None,
                });
            }
        }

        // ── 1. Search for matching track on Tidal ─────────────────────────
        // Down a moment ago (e.g. the Tidal token cannot be refreshed): skip
        // straight to the next tier instead of paying for another failure.
        if let Some(left) = HIFI_SEARCH_BACKOFF.remaining() {
            debug!("[HifiEngine] paused for {}s after an outage, skipping", left.as_secs());
            return None;
        }
        let query = format!("{} {}", artist, title);
        let search_url = format!("{}/search/?s={}", base_url, urlencoding::encode(&query));

        debug!("[HifiEngine] Searching: {}", search_url);
        let resp = match client
            .get(&search_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(e) => {
                let pause = HIFI_SEARCH_BACKOFF.record_failure();
                warn!(
                    "[HifiEngine] Search request failed ({}) — skipping Hi-Fi for {}s",
                    e,
                    pause.as_secs()
                );
                return None;
            }
        };

        if !resp.status().is_success() {
            if hifi_search_is_outage(resp.status().as_u16()) {
                let pause = HIFI_SEARCH_BACKOFF.record_failure();
                warn!(
                    "[HifiEngine] Search HTTP error: {} — skipping Hi-Fi for {}s",
                    resp.status(),
                    pause.as_secs()
                );
            } else {
                warn!("[HifiEngine] Search HTTP error: {}", resp.status());
            }
            return None;
        }
        HIFI_SEARCH_BACKOFF.record_success();

        let search_json: Value = resp.json().await.ok()?;

        // Extract track list from potential response formats
        let tracks = Self::extract_track_items(&search_json)?;
        if tracks.is_empty() {
            debug!("[HifiEngine] No tracks returned for query '{}'", query);
            return None;
        }

        // Rank and find best matching track
        let matched_track = HifiEngine::find_best_match(&tracks, title, artist)?;
        let track_id = matched_track
            .get("id")?
            .to_string()
            .trim_matches('"')
            .to_string();
        let track_title = matched_track
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(title)
            .to_string();

        let track_artist = matched_track
            .get("artist")
            .and_then(|a| a.get("name").and_then(|n| n.as_str()))
            .or_else(|| {
                matched_track
                    .get("artists")
                    .and_then(|arr| arr.as_array())
                    .and_then(|a| a.first())
                    .and_then(|item| item.get("name").and_then(|n| n.as_str()))
            })
            .unwrap_or(artist)
            .to_string();

        let duration_sec = matched_track.get("duration").and_then(|d| d.as_f64());

        let thumbnail = matched_track
            .get("album")
            .and_then(|alb| alb.get("cover").and_then(|c| c.as_str()))
            .map(|cov| {
                if cov.starts_with("http") {
                    cov.to_string()
                } else {
                    format!(
                        "https://resources.tidal.com/images/{}/640x640.jpg",
                        cov.replace('-', "/")
                    )
                }
            });

        info!(
            "[HifiEngine] Found Tidal match: '{}' by '{}' (ID: {}) -> resolving stream...",
            track_title, track_artist, track_id
        );

        // ── 2. Request stream info / manifest ────────────────────────────
        let stream_url = Self::fetch_stream_url(client, &base_url, &track_id, quality_str).await?;

        info!(
            "[HifiEngine] Successfully resolved FLAC stream for '{}' (ID: {})",
            track_title, track_id
        );

        Some(ResolvedTrack {
            stream_url,
            title: track_title,
            artist: track_artist,
            thumbnail,
            duration_sec,
            source: "hifi_tidal".to_string(),
            source_type: Some(crate::models::StreamSource::HiFi),
            headers: HashMap::new(),

            loudness_db: None,
        })
    }

    /// Extract track items list regardless of wrapper key structure.
    fn extract_track_items(json: &Value) -> Option<Vec<Value>> {
        if let Some(arr) = json.as_array() {
            return Some(arr.clone());
        }

        if let Some(data) = json.get("data") {
            if let Some(items) = data.get("items").and_then(|i| i.as_array()) {
                return Some(items.clone());
            }
            if let Some(tracks) = data.get("tracks") {
                if let Some(items) = tracks.get("items").and_then(|i| i.as_array()) {
                    return Some(items.clone());
                }
                if let Some(arr) = tracks.as_array() {
                    return Some(arr.clone());
                }
            }
        }

        if let Some(tracks) = json.get("tracks") {
            if let Some(items) = tracks.get("items").and_then(|i| i.as_array()) {
                return Some(items.clone());
            }
            if let Some(arr) = tracks.as_array() {
                return Some(arr.clone());
            }
        }

        if let Some(items) = json.get("items").and_then(|i| i.as_array()) {
            return Some(items.clone());
        }

        None
    }

    /// Match the best track using fuzzy title and artist comparison.
    fn find_best_match(tracks: &[Value], target_title: &str, target_artist: &str) -> Option<Value> {
        let t_norm = target_title.to_lowercase();
        let a_norm = target_artist.to_lowercase();

        let mut best_score = 0.0f64;
        let mut best_track: Option<Value> = None;

        for track in tracks {
            let title = track
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_lowercase();

            let artist = track
                .get("artist")
                .and_then(|a| a.get("name").and_then(|n| n.as_str()))
                .or_else(|| {
                    track
                        .get("artists")
                        .and_then(|arr| arr.as_array())
                        .and_then(|a| a.first())
                        .and_then(|item| item.get("name").and_then(|n| n.as_str()))
                })
                .unwrap_or_default()
                .to_lowercase();

            // Calculate similarity score
            let title_sim = strsim::jaro_winkler(&t_norm, &title);
            // No free credit for missing artists: an unnamed result must prove
            // itself through the title alone instead of inheriting 0.7.
            let artist_sim = if !artist.is_empty() && !a_norm.is_empty() {
                strsim::jaro_winkler(&a_norm, &artist)
            } else {
                0.0
            };

            let combined_score = (title_sim * 0.6) + (artist_sim * 0.4);

            // Substring bonus
            let bonus = if title.contains(&t_norm) || t_norm.contains(&title) {
                0.15
            } else {
                0.0
            } + if !a_norm.is_empty()
                && (artist.contains(&a_norm) || a_norm.contains(&artist))
            {
                0.15
            } else {
                0.0
            };

            let total = combined_score + bonus;

            // Confidence gate: the artist must actually agree when both sides
            // are known — a matching title alone is how unrelated covers land here.
            let artist_agrees = a_norm.is_empty()
                || artist.is_empty()
                || artist_sim >= 0.70
                || artist.contains(&a_norm)
                || a_norm.contains(&artist);

            if total > best_score && total >= 0.75 && artist_agrees {
                best_score = total;
                best_track = Some(track.clone());
            }
        }

        // NO blind fallback: returning an arbitrary first result produced
        // completely unrelated streams. If nothing confidently matches,
        // report failure so the engine falls back to YouTube Music tiers.
        best_track
    }

    /// True when the playbackinfo payload carries a DASH (MPD) manifest.
    fn is_dash_playbackinfo(json: &Value) -> bool {
        json.pointer("/data/manifestMimeType")
            .or_else(|| json.get("manifestMimeType"))
            .and_then(|v| v.as_str())
            .map(|s| s.contains("dash"))
            .unwrap_or(false)
    }

    /// Decodes the DASH MPD and returns its media duration in seconds.
    fn dash_duration_seconds(json: &Value) -> Option<f64> {
        let b64 = json
            .pointer("/data/manifest")
            .or_else(|| json.get("manifest"))
            .and_then(|v| v.as_str())?;
        let decoded = BASE64_STANDARD.decode(b64).ok()?;
        let xml = String::from_utf8(decoded).ok()?;
        let pos = xml.find("mediaPresentationDuration=\"")? + "mediaPresentationDuration=\"".len();
        let rest = &xml[pos..];
        let end = rest.find('"')?;
        parse_iso8601_seconds(&rest[..end])
    }

    /// Fetch the direct stream URL via `/track/` or `/trackManifests/`.
    async fn fetch_stream_url(
        client: &Client,
        base_url: &str,
        track_id: &str,
        quality: &str,
    ) -> Option<String> {
        // Attempt 1: /track/?id={id}&quality={quality}
        let track_url = format!("{}/track/?id={}&quality={}", base_url, track_id, quality);
        if let Ok(resp) = client
            .get(&track_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<Value>().await {
                    // Tidal now serves MPEG-DASH manifests whose "initialization"
                    // segment is only a few hundred bytes — validate_stream_size
                    // would misread full FLAC streams as preview clips. Route
                    // DASH through the proxy's assembly endpoint (/stream/{id}),
                    // gated on real track duration from the MPD.
                    if Self::is_dash_playbackinfo(&json) {
                        match Self::dash_duration_seconds(&json) {
                            Some(d) if d < 40.0 => {
                                warn!(
                                    "[HifiEngine] DASH manifest is only {:.0}s (preview/ad clip?) → falling back",
                                    d
                                );
                            }
                            _ => {
                                let assembled = format!(
                                    "{}/stream/{}?quality={}",
                                    base_url.trim_end_matches('/'),
                                    track_id,
                                    quality
                                );
                                // The assembly endpoint streams the MPD live, so its
                                // total size isn't knowable up front — validate that it
                                // exists (a missing/stale route 404s) instead of size.
                                if Self::validate_endpoint_alive(client, &assembled).await {
                                    return Some(assembled);
                                }
                            }
                        }
                    }
                    if let Some(url) = Self::parse_stream_from_json(&json) {
                        return Self::validate_stream_size(client, &url)
                            .await
                            .then_some(url);
                    }
                }
            }
        }

        // Attempt 2: /trackManifests/?id={id}&quality={quality}
        let manifest_url = format!(
            "{}/trackManifests/?id={}&quality={}",
            base_url, track_id, quality
        );
        if let Ok(resp) = client
            .get(&manifest_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<Value>().await {
                    if let Some(url) = Self::parse_stream_from_json(&json) {
                        return Self::validate_stream_size(client, &url)
                            .await
                            .then_some(url);
                    }
                }
            }
        }

        None
    }

    /// Lightweight aliveness check for the DASH assembly endpoint
    /// (`/stream/{id}`): confirms the route exists and responds successfully.
    /// Unlike `validate_stream_size` this doesn't require a known total size,
    /// since assembled streams are generated live without Content-Length.
    async fn validate_endpoint_alive(client: &Client, url: &str) -> bool {
        match client
            .get(url)
            .header("Range", "bytes=0-0")
            .timeout(Duration::from_secs(6))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => true,
            Ok(r) => {
                warn!(
                    "[HifiEngine] assembly endpoint probe returned {} → falling back",
                    r.status()
                );
                false
            }
            Err(e) => {
                warn!("[HifiEngine] assembly endpoint probe failed: {}", e);
                false
            }
        }
    }

    /// Probes the resolved stream with a 1-byte range request and rejects it if
    /// the total size is too small to be a full-length track. The Tidal CDN's
    /// `sp-ad-cf` mediatrack endpoints serve short ad-tier preview clips for
    /// unauthenticated/limited sessions — those play a fragment (or nothing)
    /// and immediately fire "ended", which makes the player race through the
    /// queue. A real LOSSLESS/HIGH track is always multiple megabytes.
    async fn validate_stream_size(client: &Client, url: &str) -> bool {
        const MIN_FULL_TRACK_BYTES: u64 = 1_000_000; // ~1 MB

        let resp = match client
            .get(url)
            .header("Range", "bytes=0-1")
            .timeout(Duration::from_secs(5))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                warn!("[HifiEngine] stream probe failed: {}", e);
                return false;
            }
        };

        if !resp.status().is_success() {
            warn!(
                "[HifiEngine] stream probe returned status {}",
                resp.status()
            );
            return false;
        }

        // Total size from "Content-Range: bytes 0-1/<total>"; fall back to Content-Length.
        let total = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.rsplit('/').next().and_then(|t| t.parse::<u64>().ok()))
            .or_else(|| {
                resp.headers()
                    .get("content-length")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
            })
            .unwrap_or(0);

        if total >= MIN_FULL_TRACK_BYTES {
            true
        } else {
            warn!(
                "[HifiEngine] rejected stream: only {} bytes (preview/ad clip?) → falling back to YouTube Music",
                total
            );
            false
        }
    }

    /// Parses direct stream URL from diverse HiFi API manifest response schemas.
    fn parse_stream_from_json(json: &Value) -> Option<String> {
        // 1. Direct URL properties
        if let Some(u) = json.get("originalTrackUrl").and_then(|v| v.as_str()) {
            if !u.is_empty() {
                return Some(u.to_string());
            }
        }
        if let Some(u) = json.get("url").and_then(|v| v.as_str()) {
            if !u.is_empty() {
                return Some(u.to_string());
            }
        }
        if let Some(urls) = json.get("urls").and_then(|v| v.as_array()) {
            if let Some(first) = urls.first().and_then(|v| v.as_str()) {
                if !first.is_empty() {
                    return Some(first.to_string());
                }
            }
        }
        if let Some(data) = json.get("data") {
            if let Some(u) = data.get("url").and_then(|v| v.as_str()) {
                if !u.is_empty() {
                    return Some(u.to_string());
                }
            }
            if let Some(urls) = data.get("urls").and_then(|v| v.as_array()) {
                if let Some(first) = urls.first().and_then(|v| v.as_str()) {
                    if !first.is_empty() {
                        return Some(first.to_string());
                    }
                }
            }
        }

        // 2. Base64 encoded manifest (Tidal bts JSON or DASH XML format)
        let manifest_str = json.get("manifest").and_then(|v| v.as_str()).or_else(|| {
            json.get("data")
                .and_then(|d| d.get("manifest"))
                .and_then(|v| v.as_str())
        });

        if let Some(manifest_b64) = manifest_str {
            if let Ok(decoded_bytes) = BASE64_STANDARD.decode(manifest_b64) {
                // Try JSON format
                if let Ok(manifest_json) = serde_json::from_slice::<Value>(&decoded_bytes) {
                    if let Some(urls) = manifest_json.get("urls").and_then(|v| v.as_array()) {
                        if let Some(first) = urls.first().and_then(|v| v.as_str()) {
                            if !first.is_empty() {
                                return Some(first.to_string());
                            }
                        }
                    }
                    if let Some(u) = manifest_json.get("url").and_then(|v| v.as_str()) {
                        if !u.is_empty() {
                            return Some(u.to_string());
                        }
                    }
                }

                // Try XML / Plaintext URL extraction (MPEG-DASH)
                if let Ok(xml_str) = std::str::from_utf8(&decoded_bytes) {
                    // Extract initialization or media URL
                    if let Some(pos) = xml_str.find("initialization=\"") {
                        let rest = &xml_str[pos + 16..];
                        if let Some(end) = rest.find('"') {
                            let url = &rest[..end];
                            if url.starts_with("http") {
                                return Some(url.replace("&amp;", "&"));
                            }
                        }
                    }
                    if let Some(pos) = xml_str.find("media=\"") {
                        let rest = &xml_str[pos + 7..];
                        if let Some(end) = rest.find('"') {
                            let url = &rest[..end];
                            if url.starts_with("http") {
                                return Some(url.replace("&amp;", "&").replace("$Number$", "1"));
                            }
                        }
                    }
                }
            }
        }

        None
    }
}

/// Parses an ISO-8601 duration like `PT5M29.359S` into seconds.
fn parse_iso8601_seconds(s: &str) -> Option<f64> {
    let s = s.strip_prefix('P')?;
    let mut total = 0f64;
    let mut num = String::new();
    let mut in_time = false;
    for ch in s.chars() {
        match ch {
            'T' => in_time = true,
            '0'..='9' | '.' => num.push(ch),
            'H' if in_time => {
                total += num.parse::<f64>().unwrap_or(0.0) * 3600.0;
                num.clear();
            }
            'M' if in_time => {
                total += num.parse::<f64>().unwrap_or(0.0) * 60.0;
                num.clear();
            }
            'S' if in_time => {
                total += num.parse::<f64>().unwrap_or(0.0);
                num.clear();
            }
            'D' => {
                total += num.parse::<f64>().unwrap_or(0.0) * 86400.0;
                num.clear();
            }
            _ => {}
        }
    }
    Some(total)
}

#[cfg(test)]
mod match_tests {
    use super::*;

    fn tr(id: &str, title: &str, artist: &str) -> Value {
        serde_json::json!({"id": id, "title": title, "artist": {"name": artist}})
    }

    #[test]
    fn rejects_unrelated_first_result() {
        // The old code returned tracks[0] blindly — e.g. Amerie for Sirens Lament
        let tracks = vec![
            tr("1", "All I Have", "Amerie"),
            tr("2", "All I Have To Give", "Backstreet Boys"),
        ];
        assert_eq!(
            HifiEngine::find_best_match(&tracks, "all i have", "sirens lament"),
            None
        );
    }

    #[test]
    fn accepts_correct_match() {
        let tracks = vec![
            tr("1", "Some Other Song", "Someone Else"),
            tr("2", "Bala Wala Chi", "Ziad Al Rahbani"),
        ];
        let m = HifiEngine::find_best_match(&tracks, "bala wala chi", "ziad al rahbani").unwrap();
        assert_eq!(m.get("id").and_then(|v| v.as_str()), Some("2"));
    }

    #[test]
    fn no_blind_fallback_when_nothing_matches() {
        let tracks = vec![tr("1", "Totally Different", "Unknown Band")];
        assert_eq!(
            HifiEngine::find_best_match(&tracks, "korai", "andra dare"),
            None
        );
    }
}

#[cfg(test)]
mod year_tests {
    use super::stream_start_year;

    #[test]
    fn stream_start_year_handles_non_ascii_dates() {
        // A user-configured HiFi proxy can return fullwidth digits; the old
        // byte slice panicked inside fetch_tidal_album's command thread.
        assert_eq!(stream_start_year("2024-04-01"), "2024");
        assert_eq!(stream_start_year("２０２４-04-01"), "２０２４");
        assert_eq!(stream_start_year(""), "");
    }
}

#[cfg(test)]
mod outage_pause_tests {
    use super::{hifi_search_is_outage, HifiEngine};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn server_errors_and_refusals_count_as_an_outage() {
        for s in [500, 502, 503, 401, 403, 429] {
            assert!(hifi_search_is_outage(s), "{s}");
        }
        for s in [200, 204, 400, 404] {
            assert!(!hifi_search_is_outage(s), "{s}");
        }
    }

    // The app log: 499 Hi-Fi searches, 0 hits, each costing a median 363 ms
    // before the YouTube tiers even started (embedded server answering 500
    // while the Tidal token refresh fails). After an outage answer the next
    // resolve must not ask again.
    #[tokio::test]
    async fn an_outage_answer_pauses_further_searches() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                counter.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock
                        .write_all(b"HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                        .await;
                });
            }
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");
        for _ in 0..3 {
            let got = HifiEngine::resolve_hifi_stream(&client, &base, "LOSSLESS", "Lionsong", "Björk", None).await;
            assert!(got.is_none());
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1, "only the first resolve may reach the failing server");
    }
}
