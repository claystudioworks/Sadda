//! Browse surfaces: explore charts, home shelves, genres, track radio.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    /// Fetches Explore & Trending Charts. Top artists come from the `ytmusic-rs`
    /// crate's `get_charts`; top tracks/albums still come from the legacy walker
    /// (the crate exposes chart playlists and artists only, no per-track album
    /// carousels). Falls back fully to legacy if the crate path fails.
    pub async fn fetch_explore_charts(
        client: &Client,
        country: Option<&str>,
    ) -> Option<ExploreChartsData> {
        // Legacy walker still provides top_tracks / top_albums.
        let mut data = Self::fetch_explore_charts_legacy(client).await?;

        // Crate path replaces the top-artists section.
        // Country normalization (charts follow the user, Sonora structure):
        // - None / ""        -> dynamic region gl (override -> SADDA_REGION -> OS locale)
        // - "ZZ" (Worldwide) -> "" — the crate contract is `""` for Global charts;
        //   any other invalid selector makes YouTube fall back to an arbitrary
        //   region (this was serving Indian charts to non-Indian users).
        // - explicit ISO code -> passed through (UI only offers supported codes).
        let owned_norm: String;
        let owned_gl: String;
        let country_code: &str = match country.map(|c| c.trim().to_uppercase()) {
            Some(c) if c == "ZZ" => "",
            Some(c) if !c.is_empty() => {
                owned_norm = c;
                owned_norm.as_str()
            }
            _ => {
                owned_gl = crate::region::gl();
                owned_gl.as_str()
            }
        };
        let guard = crate::ytm_client::client().await;
        let charts = guard.get_charts(country_code).await.ok();
        drop(guard);
        if let Some(charts) = charts {
            if let Some(artists) = charts.get("artists").and_then(|a| a.as_array()) {
                let top_artists: Vec<ChartItem> = artists
                    .iter()
                    .filter_map(|a| {
                        let name = a.get("title").and_then(|v| v.as_str())?.to_string();
                        let image = a
                            .get("thumbnails")
                            .and_then(|t| t.as_array())
                            .and_then(|arr| arr.last())
                            .and_then(|t| t.get("url"))
                            .and_then(|u| u.as_str())
                            .map(Self::upscale_thumbnail)
                            .unwrap_or_default();
                        let listeners = a
                            .get("subscribers")
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                        Some(ChartItem {
                            name,
                            artist: None,
                            image,
                            listeners,
                            playcount: None,
                        })
                    })
                    .collect();
                if !top_artists.is_empty() {
                    data.top_artists = top_artists;
                }
            }
        }

        Some(data)
    }

    /// Legacy charts walker (direct InnerTube browse of `FEmusic_charts`).
    pub(super) async fn fetch_explore_charts_legacy(client: &Client) -> Option<ExploreChartsData> {
        let explore_body = serde_json::json!({
            "context": Self::innertube_context(),
            "browseId": "FEmusic_charts"
        });

        let json = Self::innertube_post(client, "browse", &explore_body).await?;

        let mut top_artists: Vec<ChartItem> = Vec::new();
        let mut top_tracks: Vec<Track> = Vec::new();
        let mut top_albums: Vec<ArtistAlbumItem> = Vec::new();

        let sections = json.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
            .and_then(|s| s.as_array());

        // NOTE: the modern charts page links to chart PLAYLISTS (VLOL…/VLPL…)
        // via two-row cards instead of listing tracks inline, and "Top artists"
        // is rendered as musicResponsiveListItemRenderer rows.
        let mut chart_playlist_candidates: Vec<(String, String)> = Vec::new();

        if let Some(section_arr) = sections {
            for sec in section_arr {
                let shelf = sec
                    .get("musicCarouselShelfRenderer")
                    .or_else(|| sec.get("musicShelfRenderer"));
                let title = shelf
                    .and_then(|s| s.get("header"))
                    .and_then(|h| {
                        h.pointer("/musicCarouselShelfBasicHeaderRenderer/title/runs/0/text")
                            .or_else(|| h.pointer("/musicHeaderRenderer/title/runs/0/text"))
                    })
                    .or_else(|| shelf.and_then(|s| s.pointer("/title/runs/0/text")))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");

                let title_lower = title.to_lowercase();

                let items = match shelf
                    .and_then(|s| s.get("contents"))
                    .and_then(|c| c.as_array())
                {
                    Some(i) => i,
                    None => continue,
                };

                for item in items.iter().take(50) {
                    if let Some(two_row) = item.get("musicTwoRowItemRenderer") {
                        let name = two_row
                            .pointer("/title")
                            .and_then(|t| Self::extract_text_from_val(t))
                            .unwrap_or_default();
                        if name.is_empty() {
                            continue;
                        }

                        let page_type = two_row.pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let browse_id = two_row
                            .pointer("/navigationEndpoint/browseEndpoint/browseId")
                            .and_then(|b| b.as_str())
                            .unwrap_or("");
                        let subtitle = two_row
                            .pointer("/subtitle")
                            .and_then(|t| Self::extract_text_from_val(t));
                        let image = two_row
                            .pointer("/thumbnailRenderer")
                            .and_then(|t| Self::extract_best_thumbnail(t))
                            .unwrap_or_default();

                        if page_type.ends_with("ARTIST") || title_lower.contains("artist") {
                            top_artists.push(ChartItem {
                                name,
                                artist: None,
                                image,
                                listeners: subtitle.clone(),
                                playcount: None,
                            });
                        } else if page_type.ends_with("ALBUM") || title_lower.contains("album") {
                            let artist = two_row
                                .pointer("/subtitle")
                                .and_then(|t| Self::extract_runs_index(t, 0))
                                .unwrap_or_else(|| "Various Artists".to_string());
                            top_albums.push(ArtistAlbumItem {
                                id: browse_id.to_string(),
                                name,
                                artist,
                                cover_url: image,
                                release_year: None,
                                release_type: Some("Album".to_string()),
                                track_count: None,
                                playcount: None,
                            });
                        } else if browse_id.starts_with("VL")
                            || browse_id.starts_with("PL")
                            || browse_id.starts_with("OL")
                            || page_type.ends_with("PLAYLIST")
                        {
                            // e.g. "Top 100 Music Videos Egypt", "Trending 20 …"
                            chart_playlist_candidates.push((name, browse_id.to_string()));
                        }
                    } else if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                        let vid = row.pointer("/playlistItemData/videoId")
                            .or_else(|| row.pointer("/doubleTapCommand/watchEndpoint/videoId"))
                            .or_else(|| row.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
                            .and_then(|v| v.as_str());
                        let nav_id = row
                            .pointer("/navigationEndpoint/browseEndpoint/browseId")
                            .and_then(|b| b.as_str())
                            .unwrap_or("");
                        let page_type = row.pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");

                        if page_type.ends_with("ARTIST")
                            || (vid.is_none()
                                && nav_id.starts_with("UC")
                                && title_lower.contains("artist"))
                        {
                            // Modern "Top artists" layout: responsive list rows.
                            let name = row
                                .pointer(
                                    "/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text",
                                )
                                .and_then(|t| Self::extract_text_from_val(t))
                                .unwrap_or_default();
                            let listeners = row
                                .pointer(
                                    "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text",
                                )
                                .and_then(|t| Self::extract_text_from_val(t));
                            let image = row
                                .pointer("/thumbnail")
                                .and_then(|t| Self::extract_best_thumbnail(t))
                                .unwrap_or_default();

                            if !name.is_empty() {
                                top_artists.push(ChartItem {
                                    name,
                                    artist: None,
                                    image,
                                    listeners,
                                    playcount: None,
                                });
                            }
                        } else if let Some(vid) = vid {
                            // Direct track rows (older layouts / some regions).
                            let track_title = row
                                .pointer(
                                    "/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text",
                                )
                                .and_then(|t| Self::extract_text_from_val(t))
                                .unwrap_or_default();

                            let (track_artist, _, _) = row
                                .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer")
                                .map(|c| Self::extract_artist_and_album_runs(c))
                                .unwrap_or_else(|| ("YouTube Artist".to_string(), None, None));

                            let cover = row
                                .pointer("/thumbnail")
                                .and_then(|t| Self::extract_best_thumbnail(t))
                                .or_else(|| {
                                    Some(format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid))
                                });

                            if !track_title.is_empty() {
                                top_tracks.push(Self::with_row_ids(Track {
                                    id: Some(format!("yt_{}", vid)),
                                    t: track_title,
                                    a: track_artist,
                                    d: "3:30".to_string(),
                                    album: Some("Trending".to_string()),
                                    duration_sec: Some(210),
                                    cover_url: cover,
                                    audio_url: None,
                                    date_added: None,
                                    ..Default::default()
                                }, row));
                            }
                        }
                    }
                }
            }
        }

        // Dedupe artists while preserving order.
        {
            let mut seen_names = std::collections::HashSet::new();
            top_artists.retain(|a| seen_names.insert(a.name.clone()));
        }

        // The charts page now links to chart playlists rather than listing tracks:
        // resolve the biggest chart (prefer "Top 100") and pull its actual tracks.
        if top_tracks.is_empty() && !chart_playlist_candidates.is_empty() {
            let picked = chart_playlist_candidates
                .iter()
                .find(|(name, _)| name.to_lowercase().contains("100"))
                .or_else(|| chart_playlist_candidates.first());
            if let Some((_, pl_browse_id)) = picked {
                let clean_id = pl_browse_id.trim_start_matches("VL");
                if let Some(tracks) = Self::fetch_playlist_tracks(client, clean_id).await {
                    top_tracks = tracks
                        .into_iter()
                        .take(100)
                        .map(|mut t| {
                            t.album = Some("Trending".to_string());
                            t
                        })
                        .collect();
                }
            }
        }

        Some(ExploreChartsData {
            top_artists,
            top_tracks,
            top_albums,
        })
    }

    /// Fetches the YouTube Music home page (New Releases) via the `ytmusic-rs`
    /// crate's `get_home`. Returns rows of flattened cards so the frontend can
    /// split them into featured/albums/singles without another mapping layer:
    /// `[{title, items: [{kind: "album"|"song"|"artist"|"playlist",
    ///   id, name, artist, coverUrl, t, a, d, durationSec}]}]`.
    pub async fn fetch_home_data(_client: &Client) -> Option<Vec<serde_json::Value>> {
        let guard = crate::ytm_client::client().await;
        let rows = guard.get_home(3).await.ok();
        drop(guard);
        let rows = rows?;

        let mut sections = Vec::new();
        for row in rows.iter() {
            let title = row
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let contents = row
                .get("contents")
                .and_then(|c| c.as_array())
                .cloned()
                .unwrap_or_default();

            let mut items = Vec::new();
            for c in contents {
                let obj = c.as_object()?;
                // determine kind by resultType or by key presence
                let rt = obj.get("resultType").and_then(|v| v.as_str()).unwrap_or("");
                let kind = match rt {
                    "album" => "album",
                    "artist" => "artist",
                    "playlist" => "playlist",
                    _ => {
                        if obj.get("videoId").is_some() || obj.get("setVideoId").is_some() {
                            "song"
                        } else if obj
                            .get("browseId")
                            .and_then(|v| v.as_str())
                            .map(|s| s.starts_with("MPRE"))
                            .unwrap_or(false)
                        {
                            "album"
                        } else {
                            "song"
                        }
                    }
                };

                let name = match kind {
                    "album" | "playlist" => obj
                        .get("title")
                        .and_then(|v| v.as_str())
                        .or_else(|| obj.get("name").and_then(|v| v.as_str()))
                        .unwrap_or(""),
                    "artist" => obj
                        .get("artist")
                        .and_then(|v| v.as_str())
                        .or_else(|| obj.get("title").and_then(|v| v.as_str()))
                        .unwrap_or(""),
                    _ => obj.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                };
                let artist =
                    crate::ytm_client::parse_artists(obj.get("artists")).unwrap_or_default();
                let id = obj
                    .get("videoId")
                    .and_then(|v| v.as_str())
                    .map(|v| format!("yt_{}", v))
                    .or_else(|| {
                        obj.get("browseId")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                    })
                    .or_else(|| {
                        obj.get("playlistId")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                    })
                    .unwrap_or_default();
                let cover_url = obj
                    .get("thumbnails")
                    .and_then(|t| t.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|u| u.as_str())
                    .map(Self::upscale_thumbnail)
                    .unwrap_or_default();
                let title = obj
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let dur_str = obj
                    .get("duration")
                    .and_then(|v| v.as_str())
                    .unwrap_or("3:30")
                    .to_string();
                let duration_sec = obj
                    .get("duration_seconds")
                    .and_then(|v| v.as_u64())
                    .map(|s| s as u32)
                    .unwrap_or_else(|| crate::ytm_client::parse_duration_to_sec(&dur_str));

                items.push(serde_json::json!({
                    "kind": kind,
                    "id": id,
                    "name": name,
                    "artist": artist,
                    "t": title,
                    "a": artist,
                    "d": dur_str,
                    "durationSec": duration_sec,
                    "coverUrl": cover_url,
                }));
            }

            if !items.is_empty() {
                sections.push(serde_json::json!({"title": title, "items": items}));
            }
        }

        if sections.is_empty() {
            None
        } else {
            Some(sections)
        }
    }

    // ── Sonora-port P5: paginated home gatherer + moods & genres ─────────
    // Mirrors Sonora `crates/music/src/youtube/genres.rs`:
    //   HOME = "FEmusic_home", PAGES = 8, continuation paging,
    //   gather(): Listen again → listen_again, Quick picks → quick_picks
    //   (take 15), Music videos for you → dropped, rest → sections.
    // Plus `FEmusic_moods_and_genres(_category)` for the dynamic
    // country-aware mixes/genres rail. Results are cached 30 min per gl.
    pub(super) const HOME_BROWSE_ID: &str = "FEmusic_home";

    pub(super) const HOME_PAGES: usize = 8;

    pub(super) const GENRES_BROWSE_ID: &str = "FEmusic_moods_and_genres";

    pub(super) const GENRE_PAGE_BROWSE_ID: &str = "FEmusic_moods_and_genres_category";

    pub(super) fn shelf_title(shelf: &Value) -> Option<String> {
        shelf
            .get("header")
            .and_then(|h| {
                h.pointer("/musicCarouselShelfBasicHeaderRenderer/title/runs/0/text")
                    .or_else(|| h.pointer("/musicHeaderRenderer/title/runs/0/text"))
            })
            .or_else(|| shelf.pointer("/title/runs/0/text"))
            .and_then(|v| v.as_str())
            .map(str::to_string)
    }

    pub(super) fn continuation_token(answer: &Value) -> Option<String> {
        // nextContinuationData continuation (Sonora `continuation()`)
        let arr = answer.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/continuations")
            .and_then(|v| v.as_array());
        if let Some(items) = arr {
            for c in items {
                if let Some(tok) = c
                    .pointer("/nextContinuationData/continuation")
                    .and_then(|v| v.as_str())
                {
                    return Some(tok.to_string());
                }
            }
        }
        // Fallback: deep-scan for any nextContinuationData
        fn scan(v: &Value) -> Option<String> {
            match v {
                Value::Object(map) => {
                    if let Some(ncd) = map.get("nextContinuationData") {
                        if let Some(tok) = ncd.get("continuation").and_then(|x| x.as_str()) {
                            return Some(tok.to_string());
                        }
                    }
                    for child in map.values() {
                        if let Some(tok) = scan(child) {
                            return Some(tok);
                        }
                    }
                    None
                }
                Value::Array(arr) => {
                    for child in arr {
                        if let Some(tok) = scan(child) {
                            return Some(tok);
                        }
                    }
                    None
                }
                _ => None,
            }
        }
        scan(answer)
    }

    pub(super) fn gather_home_shelves(answer: &Value, sections: &mut Vec<serde_json::Value>) {
        let contents = answer
            .pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
            .and_then(|v| v.as_array());
        let Some(items) = contents else { return };
        for sec in items {
            let shelf = sec
                .get("musicCarouselShelfRenderer")
                .or_else(|| sec.get("musicShelfRenderer"));
            let Some(shelf) = shelf else { continue };
            let title = Self::shelf_title(shelf).unwrap_or_default();
            if title.is_empty() {
                continue;
            }
            // Sonora gather() routing
            if title == "Music videos for you" {
                continue;
            }
            // Flatten shelf contents into our section shape (reuse fetch_home_data mapping)
            let shelf_contents = shelf.get("contents").and_then(|c| c.as_array());
            let Some(rows) = shelf_contents else { continue };
            let mut mapped = Vec::new();
            for c in rows.iter().take(30) {
                // Two-row cards (playlist/album/artist) or responsive list items (songs)
                if let Some(two) = c.get("musicTwoRowItemRenderer") {
                    let name =
                        Self::extract_text_from_val(two.get("title").unwrap_or(&Value::Null))
                            .unwrap_or_default();
                    if name.is_empty() {
                        continue;
                    }
                    let browse_id = two
                        .pointer("/navigationEndpoint/browseEndpoint/browseId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let playlist_id = two
                        .pointer("/navigationEndpoint/watchPlaylistEndpoint/playlistId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let video_id = two
                        .pointer("/navigationEndpoint/watchEndpoint/videoId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let subtitle = two
                        .get("subtitle")
                        .map(|s| Self::extract_text_from_val(s).unwrap_or_default())
                        .unwrap_or_default();
                    let cover = two
                        .pointer("/thumbnailRenderer")
                        .map(|t| Self::extract_best_thumbnail(t).unwrap_or_default())
                        .unwrap_or_default();
                    let (kind, id) = if !video_id.is_empty() {
                        ("song", format!("yt_{video_id}"))
                    } else if !playlist_id.is_empty() {
                        ("playlist", playlist_id)
                    } else if !browse_id.is_empty() {
                        (
                            if browse_id.starts_with("UC") {
                                "artist"
                            } else {
                                "album"
                            },
                            browse_id,
                        )
                    } else {
                        ("song", String::new())
                    };
                    mapped.push(serde_json::json!({"kind": kind, "id": id, "name": name, "artist": subtitle, "t": name, "a": subtitle, "d": "3:30", "durationSec": 210, "coverUrl": cover}));
                } else if let Some(list) = c.get("musicResponsiveListItemRenderer") {
                    let title_text = list.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if title_text.is_empty() {
                        continue;
                    }
                    let artist_text = list.pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let vid = list
                        .pointer("/navigationEndpoint/watchEndpoint/videoId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let cover = list
                        .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.last())
                        .and_then(|t| t.get("url"))
                        .and_then(|u| u.as_str())
                        .map(Self::upscale_thumbnail)
                        .unwrap_or_default();
                    mapped.push(serde_json::json!({"kind": "song", "id": format!("yt_{vid}"), "name": title_text, "artist": artist_text, "t": title_text, "a": artist_text, "d": "3:30", "durationSec": 210, "coverUrl": cover}));
                }
            }
            if mapped.is_empty() {
                continue;
            }
            // Merge into existing section with same title, else push
            if let Some(existing) = sections
                .iter_mut()
                .find(|s| s.get("title").and_then(|v| v.as_str()) == Some(title.as_str()))
            {
                if let Some(arr) = existing.get_mut("items").and_then(|v| v.as_array_mut()) {
                    arr.extend(mapped);
                }
            } else {
                sections.push(serde_json::json!({"title": title, "items": mapped}));
            }
        }
    }

    /// Paginated `FEmusic_home` with continuation paging (up to 8 pages),
    /// country-aware via dynamic `hl`/`gl`, cached 30 min per `gl`.
    /// Returns generic sections (mixes included — server-driven).
    pub async fn fetch_home_paged(client: &Client) -> Option<Vec<serde_json::Value>> {
        let gl = crate::region::gl();
        let cache_key = format!("home::{gl}");
        if let Some(hit) = crate::cache_hot::home_get(&cache_key).await {
            if let Ok(sections) = serde_json::from_str::<Vec<serde_json::Value>>(&hit) {
                if !sections.is_empty() {
                    return Some(sections);
                }
            }
        }
        let first_body = serde_json::json!({"context": Self::innertube_context(), "browseId": Self::HOME_BROWSE_ID});
        let mut answer = Self::innertube_post(client, "browse", &first_body).await?;
        let mut sections: Vec<serde_json::Value> = Vec::new();
        Self::gather_home_shelves(&answer, &mut sections);
        for _ in 2..=Self::HOME_PAGES {
            let Some(tok) = Self::continuation_token(&answer) else {
                break;
            };
            let body =
                serde_json::json!({"context": Self::innertube_context(), "continuation": tok});
            match Self::innertube_post(client, "browse", &body).await {
                Some(next) => {
                    Self::gather_home_shelves(&next, &mut sections);
                    answer = next;
                }
                None => break,
            }
        }
        if sections.is_empty() {
            return None;
        }
        if let Ok(json) = serde_json::to_string(&sections) {
            crate::cache_hot::home_insert(cache_key, json).await;
        }
        Some(sections)
    }

    /// `FEmusic_moods_and_genres` genre list (id + name), country-aware + cached.
    pub async fn fetch_genres(client: &Client) -> Option<Vec<serde_json::Value>> {
        let gl = crate::region::gl();
        let cache_key = format!("genres::{gl}");
        if let Some(hit) = crate::cache_hot::home_get(&cache_key).await {
            if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(&hit) {
                if !items.is_empty() {
                    return Some(items);
                }
            }
        }
        let body = serde_json::json!({"context": Self::innertube_context(), "browseId": Self::GENRES_BROWSE_ID});
        let answer = Self::innertube_post(client, "browse", &body).await?;
        // gridRenderer → musicNavigationButtonRenderer (params + buttonText)
        let mut out = Vec::new();
        fn scan_buttons(v: &Value, out: &mut Vec<serde_json::Value>) {
            match v {
                Value::Object(map) => {
                    if let Some(btn) = map.get("musicNavigationButtonRenderer") {
                        let params = btn
                            .pointer("/clickCommand/browseEndpoint/params")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        let name = btn
                            .pointer("/buttonText/runs/0/text")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        if !params.is_empty() && !name.is_empty() {
                            out.push(serde_json::json!({"id": params, "name": name}));
                        }
                    }
                    for child in map.values() {
                        scan_buttons(child, out);
                    }
                }
                Value::Array(arr) => {
                    for child in arr {
                        scan_buttons(child, out);
                    }
                }
                _ => {}
            }
        }
        scan_buttons(&answer, &mut out);
        // Dedup by id
        let mut seen = std::collections::HashSet::new();
        out.retain(|g| {
            g.get("id")
                .and_then(|v| v.as_str())
                .map(|id| seen.insert(id.to_string()))
                .unwrap_or(false)
        });
        if out.is_empty() {
            return None;
        }
        if let Ok(json) = serde_json::to_string(&out) {
            crate::cache_hot::home_insert(cache_key, json).await;
        }
        Some(out)
    }

    /// `FEmusic_moods_and_genres_category` page for one genre `params`.
    /// Returns sections in the same shape as `fetch_home_paged`.
    pub async fn fetch_genre_page(client: &Client, params: &str) -> Option<Vec<serde_json::Value>> {
        if params.trim().is_empty() {
            return None;
        }
        let body = serde_json::json!({"context": Self::innertube_context(), "browseId": Self::GENRE_PAGE_BROWSE_ID, "params": params});
        let answer = Self::innertube_post(client, "browse", &body).await?;
        let mut sections: Vec<serde_json::Value> = Vec::new();
        Self::gather_home_shelves(&answer, &mut sections);
        // Continuations for genre pages too (up to 4 extra pages)
        let mut current = answer;
        for _ in 0..4 {
            let Some(tok) = Self::continuation_token(&current) else {
                break;
            };
            let b = serde_json::json!({"context": Self::innertube_context(), "continuation": tok});
            match Self::innertube_post(client, "browse", &b).await {
                Some(next) => {
                    Self::gather_home_shelves(&next, &mut sections);
                    current = next;
                }
                None => break,
            }
        }
        if sections.is_empty() {
            None
        } else {
            Some(sections)
        }
    }

    /// Fetches a dynamic YouTube Music Radio / Automix playlist for a given track or video ID.
    pub async fn fetch_track_radio(client: &Client, video_id: &str) -> Option<Vec<Track>> {
        let clean_id = video_id.trim().trim_start_matches("yt_");
        if clean_id.is_empty() {
            return None;
        }

        // 0. Sonora fork fast path (P1): typed RDAMVM automix, no Mutex.
        let fork_tracks = crate::ytm_fork::track_radio_fast(clean_id).await;
        if !fork_tracks.is_empty() {
            return Some(fork_tracks);
        }

        let radio_playlist_id = format!("RDAMVM{}", clean_id);

        // 1. Primary path: ytmusic-rs crate get_watch_playlist
        let guard = crate::ytm_client::client().await;
        let watch_res = guard
            .get_watch_playlist(Some(clean_id), Some(&radio_playlist_id), 50, false, false)
            .await
            .ok();
        drop(guard);

        if let Some(res) = watch_res {
            if let Some(tracks_arr) = res.get("tracks").and_then(|t| t.as_array()) {
                let tracks: Vec<Track> = tracks_arr
                    .iter()
                    .filter_map(|t| crate::ytm_client::json_to_track(t, Some("Radio")))
                    .collect();
                if !tracks.is_empty() {
                    return Some(tracks);
                }
            }
        }

        // 2. Secondary path: fetch playlist tracks via RDAMVM
        if let Some(tracks) = Self::fetch_playlist_tracks(client, &radio_playlist_id).await {
            if !tracks.is_empty() {
                return Some(tracks);
            }
        }

        // 3. Fallback: InnerTube next endpoint
        let next_body = serde_json::json!({
            "context": Self::innertube_context(),
            "videoId": clean_id,
            "playlistId": radio_playlist_id,
            "isAudioOnly": true
        });
        let next_json = Self::innertube_post(client, "next", &next_body).await?;
        let playlist_panel = next_json
            .pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs/0/tabRenderer/content/musicQueueRenderer/content/playlistPanelRenderer")
            .or_else(|| next_json.pointer("/contents/twoColumnWatchNextResults/playlist/playlist"));

        if let Some(panel) = playlist_panel {
            if let Some(contents) = panel.get("contents").and_then(|c| c.as_array()) {
                let tracks: Vec<Track> = contents
                    .iter()
                    .filter_map(|item| {
                        let row = item.get("playlistPanelVideoRenderer")?;
                        let vid = row.get("videoId").and_then(|v| v.as_str())?;
                        let title = row
                            .pointer("/title/runs/0/text")
                            .and_then(|t| t.as_str())?
                            .to_string();
                        let (artist, album, _) = row
                            .pointer("/shortBylineText")
                            .or_else(|| row.pointer("/longBylineText"))
                            .map(|c| Self::extract_artist_and_album_runs(c))
                            .unwrap_or_else(|| ("YouTube Artist".to_string(), None, None));
                        // Unknown length stays unknown (was a made-up "3:30").
                        let dur = row
                            .pointer("/lengthText/runs/0/text")
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string();
                        let dur_sec = (!dur.is_empty())
                            .then(|| crate::ytm_client::parse_duration_to_sec(&dur));
                        let cover = row
                            .pointer("/thumbnail/thumbnails")
                            .and_then(|t| t.as_array())
                            .and_then(|arr| arr.last())
                            .and_then(|t| t.get("url"))
                            .and_then(|u| u.as_str())
                            .map(Self::upscale_thumbnail)
                            .or_else(|| {
                                Some(format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid))
                            });

                        Some(Self::with_row_ids(Track {
                            id: Some(format!("yt_{}", vid)),
                            t: title,
                            a: artist,
                            d: dur,
                            album,
                            duration_sec: dur_sec,
                            cover_url: cover,
                            ..Default::default()
                        }, row))
                    })
                    .collect();

                if !tracks.is_empty() {
                    return Some(tracks);
                }
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shelf_title_reads_the_carousel_header_then_falls_back_to_a_plain_title() {
        let carousel = json!({ "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": "Quick picks" }] } } } });
        let plain = json!({ "title": { "runs": [{ "text": "Moods" }] } });
        assert_eq!(
            YtMusicEngine::shelf_title(&carousel).as_deref(),
            Some("Quick picks")
        );
        assert_eq!(YtMusicEngine::shelf_title(&plain).as_deref(), Some("Moods"));
        assert_eq!(YtMusicEngine::shelf_title(&json!({})), None);
    }

    #[test]
    fn continuation_token_is_found_at_the_known_path_or_by_deep_scan() {
        let known = json!({ "contents": { "singleColumnBrowseResultsRenderer": { "tabs": [{ "tabRenderer": { "content": { "sectionListRenderer": {
            "continuations": [{ "nextContinuationData": { "continuation": "TOKEN_A" } }] } } } }] } } });
        let buried =
            json!({ "a": [{ "b": { "nextContinuationData": { "continuation": "TOKEN_B" } } }] });
        assert_eq!(
            YtMusicEngine::continuation_token(&known).as_deref(),
            Some("TOKEN_A")
        );
        assert_eq!(
            YtMusicEngine::continuation_token(&buried).as_deref(),
            Some("TOKEN_B")
        );
        assert_eq!(YtMusicEngine::continuation_token(&json!({ "x": 1 })), None);
    }
}
