//! YouTube / YouTube Music URL and playlist resolution.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    pub fn is_youtube_url(input: &str) -> bool {
        let trimmed = input.trim();
        trimmed.contains("youtube.com")
            || trimmed.contains("youtu.be")
            || trimmed.contains("music.youtube.com")
    }

    /// Resolves YouTube and YouTube Music URLs (videos & playlists) into structured Track objects
    pub async fn resolve_youtube_url(client: &Client, url_str: &str) -> Result<Vec<Track>, String> {
        let url_trimmed = url_str.trim();

        // 1. Check if playlist URL
        if url_trimmed.contains("list=") {
            let playlist_id = url_trimmed
                .split("list=")
                .nth(1)
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("");
            if !playlist_id.is_empty() {
                println!(
                    "[Rust:YtMusicEngine] Resolving playlist ID '{}'...",
                    playlist_id
                );
                if let Some(tracks) = Self::fetch_playlist_tracks(client, playlist_id).await {
                    if !tracks.is_empty() {
                        return Ok(tracks);
                    }
                }
            }
        }

        // 2. Extract Single Video ID
        let video_id = if url_trimmed.contains("v=") {
            url_trimmed
                .split("v=")
                .nth(1)
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("")
        } else if url_trimmed.contains("youtu.be/") {
            url_trimmed
                .split("youtu.be/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
        } else if url_trimmed.contains("/watch/") {
            url_trimmed
                .split("/watch/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
        } else {
            ""
        };

        if !video_id.is_empty() {
            // Tier A: YouTube oEmbed with Browser User-Agent
            let oembed_url = format!(
                "https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={}&format=json",
                video_id
            );
            if let Ok(res) = client
                .get(&oembed_url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .header("Accept", "application/json")
                .send()
                .await
            {
                if res.status().is_success() {
                    if let Ok(val) = res.json::<serde_json::Value>().await {
                        let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                        let author = val.get("author_name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                        let cover = val.get("thumbnail_url")
                            .and_then(|u| u.as_str())
                            .map(|u| Self::upscale_thumbnail(u))
                            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id));

                        if !title.is_empty() && title != "YouTube Track" {
                            let clean_t = clean_html_title(&title);
                            let raw_author = clean_html_title(&author);
                            let clean_author = raw_author.trim_end_matches(" - Topic").trim();

                            let (final_title, final_artist) = if clean_t.contains(" - ") {
                                let parts: Vec<&str> = clean_t.splitn(2, " - ").collect();
                                (parts[1].trim().to_string(), parts[0].trim().to_string())
                            } else if !clean_author.is_empty() && !clean_author.eq_ignore_ascii_case("YouTube") {
                                (clean_t, clean_author.to_string())
                            } else {
                                (clean_t, "Unknown Artist".to_string())
                            };

                            return Ok(vec![Track {
                                id: Some(format!("yt_{}", video_id)),
                                t: final_title,
                                a: final_artist,
                                d: "3:30".to_string(),
                                album: None,
                                duration_sec: Some(210),
                                cover_url: Some(cover),
                                audio_url: None,
                                date_added: None,
                                ..Default::default()
                            }]);
                        }
                    }
                }
            }

            // Tier B: HTML Page Metadata Extraction (og:title & itemprop="name" author)
            let watch_url = format!("https://www.youtube.com/watch?v={}", video_id);
            if let Ok(res) = client
                .get(&watch_url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .header("Accept-Language", "en-US,en;q=0.9")
                .send()
                .await
            {
                if res.status().is_success() {
                    if let Ok(html) = res.text().await {
                        let mut extracted_title = String::new();
                        let mut extracted_author = String::new();

                        if let Some(pos) = html.find("property=\"og:title\" content=\"") {
                            let sub = &html[pos + 28..];
                            if let Some(end) = sub.find('"') {
                                extracted_title = sub[..end].to_string();
                            }
                        } else if let Some(pos) = html.find("name=\"title\" content=\"") {
                            let sub = &html[pos + 22..];
                            if let Some(end) = sub.find('"') {
                                extracted_title = sub[..end].to_string();
                            }
                        }

                        if let Some(pos) = html.find("itemprop=\"name\" content=\"") {
                            let sub = &html[pos + 25..];
                            if let Some(end) = sub.find('"') {
                                extracted_author = sub[..end].to_string();
                            }
                        } else if let Some(pos) = html.find("\"author\":\"") {
                            let sub = &html[pos + 10..];
                            if let Some(end) = sub.find('"') {
                                extracted_author = sub[..end].to_string();
                            }
                        }

                        if !extracted_title.is_empty() {
                            let clean_t = clean_html_title(&extracted_title);
                            let raw_author = clean_html_title(&extracted_author);
                            let clean_author = raw_author.trim_end_matches(" - Topic").trim();

                            let (final_title, final_artist) = if clean_t.contains(" - ") {
                                let parts: Vec<&str> = clean_t.splitn(2, " - ").collect();
                                (parts[1].trim().to_string(), parts[0].trim().to_string())
                            } else if !clean_author.is_empty() && !clean_author.eq_ignore_ascii_case("YouTube") {
                                (clean_t, clean_author.to_string())
                            } else {
                                (clean_t, "Unknown Artist".to_string())
                            };

                            return Ok(vec![Track {
                                id: Some(format!("yt_{}", video_id)),
                                t: final_title,
                                a: final_artist,
                                d: "3:30".to_string(),
                                album: None,
                                duration_sec: Some(210),
                                cover_url: Some(format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id)),
                                audio_url: None,
                                date_added: None,
                                ..Default::default()
                            }]);
                        }
                    }
                }
            }

            return Ok(vec![Track {
                id: Some(format!("yt_{}", video_id)),
                t: format!("YouTube Track ({})", video_id),
                a: "YouTube Artist".to_string(),
                d: "3:30".to_string(),
                album: Some("YouTube".to_string()),
                duration_sec: Some(210),
                cover_url: Some(format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video_id)),
                audio_url: None,
                date_added: None,
                ..Default::default()
            }]);
        }

        Err("Failed to parse YouTube URL".to_string())
    }

    pub async fn fetch_playlist_tracks(client: &Client, playlist_id: &str) -> Option<Vec<Track>> {
        let browse_id = if playlist_id.starts_with("VL") {
            playlist_id.to_string()
        } else {
            format!("VL{}", playlist_id)
        };

        // Primary path: ytmusic-rs crate get_playlist, bounded so a stalled
        // backend (or a lock held by a stuck caller) can't hang us forever.
        let playlist = tokio::time::timeout(std::time::Duration::from_secs(25), async {
            let guard = crate::ytm_client::client().await;
            let out = guard
                .get_playlist(playlist_id, Some(200), false, 0)
                .await
                .ok();
            drop(guard);
            out
        })
        .await
        .ok()
        .flatten();
        if let Some(playlist) = playlist {
            let mut results: Vec<Track> = playlist
                .get("tracks")
                .and_then(|t| t.as_array())
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter_map(|t| {
                    crate::ytm_client::json_to_track(t, None).map(|mut tr| {
                        // keep the app's playlist album convention when the crate
                        // didn't resolve an album
                        if tr.album.is_none() {
                            tr.album = Some("YouTube Playlist".to_string());
                        }
                        tr
                    })
                })
                .collect::<Vec<Track>>();

            if !results.is_empty() {
                Self::enrich_playlist_titles(client, &mut results).await;
                return Some(results);
            }
        }

        // Fallback: legacy InnerTube renderer walker
        Self::fetch_playlist_tracks_legacy(client, &browse_id).await
    }

    /// oEmbed enrichment for plain-YouTube entries whose titles the data source
    /// couldn't resolve (shared by both the crate and legacy playlist paths).
    /// Bounded: at most 50 tracks, 6 lookups at a time, 8 s per request — an
    /// auto-generated playlist with hundreds of title-less rows used to mean
    /// hundreds of sequential unbounded lookups (minutes, or forever).
    pub(super) async fn enrich_playlist_titles(client: &Client, results: &mut [Track]) {
        const MAX_ENRICH_TRACKS: usize = 50;
        const CONCURRENCY: usize = 6;
        const PER_REQUEST: std::time::Duration = std::time::Duration::from_secs(8);

        let pending: Vec<(usize, String)> = results
            .iter()
            .enumerate()
            .filter(|(_, tr)| tr.t.starts_with("YouTube Track") || tr.a == "YouTube Artist")
            .filter_map(|(i, tr)| {
                tr.id
                    .as_ref()
                    .map(|id| (i, id.trim_start_matches("yt_").to_string()))
            })
            .take(MAX_ENRICH_TRACKS)
            .collect();
        if pending.is_empty() {
            return;
        }

        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(CONCURRENCY));
        let mut set = tokio::task::JoinSet::new();
        for (idx, raw_vid) in pending {
            let http = client.clone();
            let sem = sem.clone();
            set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let oembed_url = format!("https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={}&format=json", raw_vid);
                let res = tokio::time::timeout(
                    PER_REQUEST,
                    http.get(&oembed_url)
                        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                        .send(),
                )
                .await
                .ok()?
                .ok()?;
                let val: Value = tokio::time::timeout(PER_REQUEST, res.json())
                    .await
                    .ok()?
                    .ok()?;
                let title = val
                    .get("title")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                let author = val
                    .get("author_name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
                Some((idx, title, author))
            });
        }
        while let Some(joined) = set.join_next().await {
            if let Ok(Some((idx, title, author))) = joined {
                if let (Some(entry), Some(t)) = (results.get_mut(idx), title) {
                    entry.t = clean_html_title(&t);
                }
                if let (Some(entry), Some(a)) = (results.get_mut(idx), author) {
                    entry.a = clean_html_title(&a);
                }
            }
        }
    }

    /// Legacy InnerTube playlist walker.
    pub(super) async fn fetch_playlist_tracks_legacy(
        client: &Client,
        browse_id: &str,
    ) -> Option<Vec<Track>> {
        let body = serde_json::json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250715.01.00",
                    "hl": "en",
                    "gl": "US",
                    "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                }
            },
            "browseId": browse_id
        });

        let res = client
            .post("https://music.youtube.com/youtubei/v1/browse?key=AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("Content-Type", "application/json")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("X-Goog-Api-Key", "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(&body)
            .send()
            .await
            .ok()?;

        if !res.status().is_success() {
            return None;
        }

        let json: Value = res.json().await.ok()?;
        let mut results = Vec::new();
        Self::extract_playlist_items(&json, &mut results);

        // Same bounded enrichment as the crate path (no duplicated loop).
        Self::enrich_playlist_titles(client, &mut results).await;

        if results.is_empty() {
            None
        } else {
            Some(results)
        }
    }

    pub(super) fn extract_playlist_items(val: &Value, out: &mut Vec<Track>) {
        if let Some(obj) = val.as_object() {
            // 1. YouTube Music item renderer: musicResponsiveListItemRenderer
            if let Some(item) = obj.get("musicResponsiveListItemRenderer") {
                let video_id = item
                    .get("playlistItemData")
                    .and_then(|d| d.get("videoId"))
                    .and_then(|v| v.as_str())
                    .or_else(|| {
                        item.get("doubleTapCommand")
                            .and_then(|c| c.get("watchEndpoint"))
                            .and_then(|w| w.get("videoId"))
                            .and_then(|v| v.as_str())
                    })
                    .or_else(|| item.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId").and_then(|v| v.as_str()))
                    .or_else(|| item.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId").and_then(|v| v.as_str()))
                    .or_else(|| item.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(|v| v.as_str()))
                    .or_else(|| {
                        item.get("menu")
                            .and_then(|m| m.get("menuRenderer"))
                            .and_then(|mr| mr.get("items"))
                            .and_then(|it| it.as_array())
                            .and_then(|arr| {
                                for i in arr {
                                    if let Some(vid) = i.get("menuNavigationItemRenderer")
                                        .and_then(|n| n.get("navigationEndpoint"))
                                        .and_then(|e| e.get("watchEndpoint"))
                                        .and_then(|w| w.get("videoId"))
                                        .and_then(|v| v.as_str()) {
                                            return Some(vid);
                                        }
                                }
                                None
                            })
                    });

                if let Some(vid) = video_id {
                    let id_str = format!("yt_{}", vid);
                    if !out.iter().any(|tr| tr.id.as_deref() == Some(&id_str)) {
                        let mut title = String::new();
                        let mut artist = String::new();
                        let mut album = String::new();
                        let mut duration_str = String::from("3:30");
                        let mut duration_sec = 210u32;

                        if let Some(flex) = item.get("flexColumns").and_then(|f| f.as_array()) {
                            // Flex Column 0: Title
                            if let Some(c0) = flex
                                .get(0)
                                .and_then(|c| c.get("musicResponsiveListItemFlexColumnRenderer"))
                            {
                                if let Some(t) = Self::extract_text_from_val(c0) {
                                    title = t;
                                }
                            }
                            // Flex Column 1: Artist & Album
                            if let Some(c1) = flex
                                .get(1)
                                .and_then(|c| c.get("musicResponsiveListItemFlexColumnRenderer"))
                            {
                                let (combined_artist, alb, _) =
                                    Self::extract_artist_and_album_runs(c1);
                                if !combined_artist.is_empty() {
                                    artist = combined_artist;
                                }
                                if let Some(a) = alb {
                                    album = a;
                                }
                            }
                        }

                        if let Some(fixed) = item.get("fixedColumns").and_then(|f| f.as_array()) {
                            if let Some(c0) = fixed
                                .get(0)
                                .and_then(|c| c.get("musicResponsiveListItemFixedColumnRenderer"))
                            {
                                if let Some(d) = Self::extract_text_from_val(c0) {
                                    duration_sec = Self::parse_duration_to_sec(&d);
                                    duration_str = d;
                                }
                            }
                        }

                        let cover = item
                            .pointer("/thumbnail")
                            .and_then(|t| Self::extract_best_thumbnail(t))
                            .or_else(|| {
                                item.pointer("/musicThumbnailRenderer/thumbnail/thumbnails")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                            })
                            .unwrap_or_else(|| {
                                format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid)
                            });

                        out.push(Self::with_row_ids(Track {
                            id: Some(id_str),
                            t: if title.is_empty() {
                                format!("YouTube Track ({})", vid)
                            } else {
                                title
                            },
                            a: if artist.is_empty() {
                                "YouTube Artist".to_string()
                            } else {
                                artist
                            },
                            d: duration_str,
                            album: if album.is_empty() {
                                Some("YouTube Playlist".to_string())
                            } else {
                                Some(album)
                            },
                            duration_sec: Some(duration_sec),
                            cover_url: Some(cover),
                            audio_url: None,
                            date_added: None,
                            ..Default::default()
                        }, item));
                    }
                }
            }
            // 2. Standard YouTube item renderer: playlistVideoRenderer or playlistPanelVideoRenderer
            else if let Some(item) = obj
                .get("playlistVideoRenderer")
                .or_else(|| obj.get("playlistPanelVideoRenderer"))
            {
                if let Some(vid) = item.get("videoId").and_then(|v| v.as_str()) {
                    let id_str = format!("yt_{}", vid);
                    if !out.iter().any(|tr| tr.id.as_deref() == Some(&id_str)) {
                        let title =
                            Self::extract_text_from_val(item.get("title").unwrap_or(&Value::Null))
                                .unwrap_or_else(|| format!("YouTube Track ({})", vid));

                        let artist = Self::extract_text_from_val(
                            item.get("shortBylineText").unwrap_or(&Value::Null),
                        )
                        .or_else(|| {
                            Self::extract_text_from_val(
                                item.get("longBylineText").unwrap_or(&Value::Null),
                            )
                        })
                        .or_else(|| {
                            Self::extract_text_from_val(
                                item.get("ownerText").unwrap_or(&Value::Null),
                            )
                        })
                        .unwrap_or_else(|| "YouTube Artist".to_string());

                        let dur_str = Self::extract_text_from_val(
                            item.get("lengthText").unwrap_or(&Value::Null),
                        )
                        .unwrap_or_else(|| "3:30".to_string());
                        let dur_sec = Self::parse_duration_to_sec(&dur_str);

                        let cover = item
                            .pointer("/thumbnail")
                            .and_then(|t| Self::extract_best_thumbnail(t))
                            .or_else(|| {
                                item.pointer("/musicThumbnailRenderer/thumbnail/thumbnails")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                            })
                            .unwrap_or_else(|| {
                                format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid)
                            });

                        out.push(Self::with_row_ids(Track {
                            id: Some(id_str),
                            t: title,
                            a: artist,
                            d: dur_str,
                            album: Some("YouTube Playlist".to_string()),
                            duration_sec: Some(dur_sec),
                            cover_url: Some(cover),
                            audio_url: None,
                            date_added: None,
                            ..Default::default()
                        }, item));
                    }
                }
            }

            for (_k, v) in obj {
                Self::extract_playlist_items(v, out);
            }
        } else if let Some(arr) = val.as_array() {
            for item in arr {
                Self::extract_playlist_items(item, out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_youtube_hosts_only() {
        assert!(YtMusicEngine::is_youtube_url(
            "https://music.youtube.com/watch?v=abc"
        ));
        assert!(YtMusicEngine::is_youtube_url("  https://youtu.be/abc  "));
        assert!(!YtMusicEngine::is_youtube_url("https://soundcloud.com/a/b"));
    }
}
