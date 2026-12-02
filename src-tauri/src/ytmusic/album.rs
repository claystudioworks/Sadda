//! Album pages (crate path first, legacy InnerTube walker as fallback).
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    pub(super) fn find_album_browse_ids(val: &Value, out: &mut Vec<String>) {
        if let Some(id) = val
            .pointer("/navigationEndpoint/browseEndpoint/browseId")
            .or_else(|| {
                val.pointer(
                    "/musicResponsiveListItemRenderer/navigationEndpoint/browseEndpoint/browseId",
                )
            })
            .or_else(|| {
                val.pointer("/musicTwoRowItemRenderer/navigationEndpoint/browseEndpoint/browseId")
            })
            .and_then(|v: &Value| v.as_str())
        {
            if (id.starts_with("MPREb_") || id.starts_with("OLAK5uy_") || id.starts_with("VL"))
                && !out.contains(&id.to_string())
            {
                out.push(id.to_string());
            }
        }
        if let Some(obj) = val.as_object() {
            for (_k, v) in obj {
                Self::find_album_browse_ids(v, out);
            }
        } else if let Some(arr) = val.as_array() {
            for v in arr {
                Self::find_album_browse_ids(v, out);
            }
        }
    }

    /// Fetches official, full-fidelity Album & Single Page data directly from YouTube Music InnerTube
    pub async fn fetch_album_page_data(
        client: &Client,
        browse_id: &str,
        artist_name: Option<&str>,
        album_name: Option<&str>,
    ) -> Option<AlbumPageData> {
        let clean_browse_id = browse_id.trim();

        // Primary path: ytmusic-rs crate (album search + get_album)
        if let Some(page) =
            Self::fetch_album_page_data_crate(client, clean_browse_id, artist_name, album_name)
                .await
        {
            return Some(page);
        }

        // Fallback: legacy InnerTube flow
        Self::fetch_album_page_data_legacy(client, clean_browse_id, artist_name, album_name).await
    }

    /// Crate-based album page: resolves a `MPRE*` browse id (search when the
    /// caller passed a title, preserving catalog's title-as-browse_id contract)
    /// then maps `get_album` into [`AlbumPageData`].
    pub(super) async fn fetch_album_page_data_crate(
        client: &Client,
        clean_browse_id: &str,
        artist_name: Option<&str>,
        album_name: Option<&str>,
    ) -> Option<AlbumPageData> {
        let final_browse_id = if clean_browse_id.starts_with("MPREb_")
            || clean_browse_id.starts_with("VL")
            || clean_browse_id.starts_with("OLAK5uy")
        {
            Some(clean_browse_id.to_string())
        } else {
            Self::resolve_album_browse_id_crate(client, clean_browse_id, artist_name, album_name)
                .await
        };

        let browse_id = final_browse_id?;
        let guard = crate::ytm_client::client().await;
        let album = guard.get_album(&browse_id).await.ok();
        drop(guard);
        let album = album?;

        let name = album
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(album_name.unwrap_or("Unknown Album"))
            .to_string();
        let artist = album
            .get("artists")
            .and_then(|a| a.as_array())
            .and_then(|arr| arr.first())
            .and_then(|a| a.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or(artist_name.unwrap_or("Unknown Artist"))
            .to_string();

        let album_artist_id = album
            .get("artists")
            .and_then(|a| a.as_array())
            .and_then(|arr| arr.iter().find_map(|a| a.get("id").and_then(|v| v.as_str())))
            .map(str::to_string);

        let cover_url = album
            .get("thumbnails")
            .and_then(|t| t.as_array())
            .and_then(|arr| arr.last())
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(Self::upscale_thumbnail)
            .unwrap_or_default();

        // year is embedded in the album "type" subtitle, e.g. "Album • 2024 • 10 songs"
        let subtitle = album.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let release_year = regex::Regex::new(r"\b(19\d\d|20\d\d)\b")
            .ok()
            .and_then(|re| re.find(subtitle).map(|m| m.as_str().to_string()))
            .or_else(|| {
                album
                    .get("year")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "2024".to_string());
        let release_date = release_year.clone();

        let description = album
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let tracks: Vec<Track> = album
            .get("tracks")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter_map(|t| {
                crate::ytm_client::json_to_track(t, Some(&name)).map(|mut tr| {
                    if tr.a.is_empty() {
                        tr.a = artist.clone();
                    }
                    if tr.album.is_none() {
                        tr.album = Some(name.clone());
                    }
                    // Tracks on an album page belong to that album, and fall
                    // back to the album artist's channel when rows carry no link.
                    if tr.album_id.is_none() && browse_id.starts_with("MPREb_") {
                        tr.album_id = Some(browse_id.clone());
                    }
                    if tr.artist_id.is_none() {
                        tr.artist_id = album_artist_id.clone();
                    }
                    tr
                })
            })
            .collect();
        if tracks.is_empty() {
            return None;
        }

        let total_tracks = tracks.len() as u32;
        let total_duration_sec: u32 = tracks.iter().filter_map(|t| t.duration_sec).sum();
        let total_duration = if total_duration_sec > 0 {
            let mins = total_duration_sec / 60;
            let secs = total_duration_sec % 60;
            format!("{}:{:02}", mins, secs)
        } else {
            format!("{} tracks", total_tracks)
        };

        let album_type = if total_tracks <= 3 {
            "Single"
        } else if total_tracks <= 6 {
            "EP"
        } else {
            "Album"
        };

        Some(AlbumPageData {
            name,
            artist: artist.clone(),
            cover_url,
            artist_avatar: None,
            release_date,
            release_year: release_year.clone(),
            total_tracks,
            total_duration,
            album_type: Some(album_type.to_string()),
            label: None,
            copyright: Some(format!("© {} {}", release_year, artist)),
            description: description.clone(),
            tracks,
            more_by_artist: Vec::new(),
        })
    }

    /// Resolve a `MPRE*` album browse id from an album/artist name using the
    /// crate's album search (mirrors the legacy three-pass matching behaviour).
    pub(super) async fn resolve_album_browse_id_crate(
        _client: &Client,
        clean_browse_id: &str,
        artist_name: Option<&str>,
        album_name: Option<&str>,
    ) -> Option<String> {
        let query = match (artist_name, album_name) {
            (Some(art), Some(alb)) => format!("{} {}", art, alb),
            (Some(art), None) => art.to_string(),
            (None, Some(alb)) => alb.to_string(),
            (None, None) => clean_browse_id.to_string(),
        };

        let guard = crate::ytm_client::client().await;
        let search = guard
            .search(
                &query,
                Some(crate::ytm_client::FILTER_ALBUMS),
                None,
                10,
                false,
            )
            .await
            .ok();
        drop(guard);
        let results = search?;

        let target = album_name.unwrap_or(clean_browse_id).to_lowercase();
        let target_artist = artist_name.unwrap_or("").to_lowercase();

        // pass 1: title + artist match
        for item in &results {
            let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let artist = crate::ytm_client::parse_artists(item.get("artists")).unwrap_or_default();
            let id = item.get("browseId").and_then(|v| v.as_str()).unwrap_or("");
            if id.starts_with("MPRE")
                && title_matches(title, &target)
                && !target_artist.is_empty()
                && artist.to_lowercase().contains(&target_artist)
            {
                return Some(id.to_string());
            }
        }
        // pass 2: title match only
        for item in &results {
            let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let id = item.get("browseId").and_then(|v| v.as_str()).unwrap_or("");
            if id.starts_with("MPRE") && title_matches(title, &target) {
                return Some(id.to_string());
            }
        }
        // pass 3: first album result — only when no album name was asked for.
        // With a name, an unrelated first hit opened (and cached) the wrong
        // album; "not found" is the honest answer.
        if album_name.is_some() {
            return None;
        }
        results.iter().find_map(|item| {
            let id = item.get("browseId").and_then(|v| v.as_str()).unwrap_or("");
            if id.starts_with("MPRE") {
                Some(id.to_string())
            } else {
                None
            }
        })
    }

    /// Legacy album page flow (search + browse).
    pub(super) async fn fetch_album_page_data_legacy(
        client: &Client,
        clean_browse_id: &str,
        artist_name: Option<&str>,
        album_name: Option<&str>,
    ) -> Option<AlbumPageData> {
        // If browse_id is not a direct browse ID (starts with MPREb_ or VL / OLAK5uy), search for the album
        let final_browse_id = if clean_browse_id.starts_with("MPREb_")
            || clean_browse_id.starts_with("VL")
            || clean_browse_id.starts_with("OLAK5uy")
        {
            if clean_browse_id.starts_with("OLAK5uy") && !clean_browse_id.starts_with("VL") {
                format!("VL{}", clean_browse_id)
            } else {
                clean_browse_id.to_string()
            }
        } else {
            // Search album on InnerTube
            let query = match (artist_name, album_name) {
                (Some(art), Some(alb)) => format!("{} {}", art, alb),
                (Some(art), None) => art.to_string(),
                (None, Some(alb)) => alb.to_string(),
                (None, None) => clean_browse_id.to_string(),
            };

            let search_body = serde_json::json!({
                "context": Self::innertube_context(),
                "query": query,
                "params": "EgWKAQIYAWoKEAMQBBAJEAoQBQ%3D%3D"
            });

            let search_json = Self::innertube_post(client, "search", &search_body).await?;
            let items = search_json.pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicShelfRenderer/contents")
                .or_else(|| search_json.pointer("/contents/sectionListRenderer/contents/0/musicShelfRenderer/contents"))
                .and_then(|c| c.as_array());

            let extract_album_item =
                |item: &serde_json::Value| -> Option<(String, String, String)> {
                    let browse_id = item.pointer("/musicResponsiveListItemRenderer/navigationEndpoint/browseEndpoint/browseId")
                    .or_else(|| item.pointer("/musicTwoRowItemRenderer/navigationEndpoint/browseEndpoint/browseId"))
                    .or_else(|| item.pointer("/navigationEndpoint/browseEndpoint/browseId"))
                    .or_else(|| item.pointer("/musicCardShelfRenderer/title/runs/0/navigationEndpoint/browseEndpoint/browseId"))
                    .and_then(|v| v.as_str())?;

                    let title = item.pointer("/musicResponsiveListItemRenderer/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                    .or_else(|| item.pointer("/musicTwoRowItemRenderer/title/runs/0/text"))
                    .or_else(|| item.pointer("/title/runs/0/text"))
                    .or_else(|| item.pointer("/musicCardShelfRenderer/title/runs/0/text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or_default()
                    .to_string();

                    let subtitle = item.pointer("/musicResponsiveListItemRenderer/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")
                    .or_else(|| item.pointer("/musicTwoRowItemRenderer/subtitle/runs"))
                    .or_else(|| item.pointer("/subtitle/runs"))
                    .or_else(|| item.pointer("/musicCardShelfRenderer/subtitle/runs"))
                    .and_then(|r| r.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.get("text").and_then(|t| t.as_str())).collect::<Vec<_>>().join(" "))
                    .unwrap_or_default();

                    Some((browse_id.to_string(), title, subtitle))
                };

            let mut resolved_id = None;
            if let Some(item_arr) = items {
                // Pass 1: find item strictly matching album name & artist
                for item in item_arr {
                    if let Some((b_id, title, subtitle)) = extract_album_item(item) {
                        let is_album_type = subtitle.to_lowercase().contains("album")
                            || subtitle.to_lowercase().contains("single")
                            || subtitle.to_lowercase().contains("ep")
                            || subtitle.to_lowercase().contains("ألبوم")
                            || subtitle.to_lowercase().contains("سينجل");
                        let title_matches = album_name.map_or(true, |alb| {
                            let t_clean = title.to_lowercase();
                            let a_clean = alb.to_lowercase();
                            t_clean == a_clean
                                || t_clean.contains(&a_clean)
                                || a_clean.contains(&t_clean)
                        });
                        let artist_matches = artist_name.map_or(true, |art| {
                            let s_clean = subtitle.to_lowercase();
                            let a_clean = art.to_lowercase();
                            s_clean.contains(&a_clean)
                        });

                        if is_album_type && title_matches && artist_matches {
                            resolved_id = Some(b_id);
                            break;
                        }
                    }
                }
                // Pass 2: find item matching title and album type
                if resolved_id.is_none() {
                    for item in item_arr {
                        if let Some((b_id, title, subtitle)) = extract_album_item(item) {
                            let is_album_type = subtitle.to_lowercase().contains("album")
                                || subtitle.to_lowercase().contains("single")
                                || subtitle.to_lowercase().contains("ep")
                                || subtitle.to_lowercase().contains("ألبوم")
                                || subtitle.to_lowercase().contains("سينجل");
                            let title_matches = album_name.map_or(true, |alb| {
                                let t_clean = title.to_lowercase();
                                let a_clean = alb.to_lowercase();
                                t_clean == a_clean
                                    || t_clean.contains(&a_clean)
                                    || a_clean.contains(&t_clean)
                            });
                            if is_album_type && title_matches {
                                resolved_id = Some(b_id);
                                break;
                            }
                        }
                    }
                }
                // Pass 3: find item matching title
                if resolved_id.is_none() {
                    for item in item_arr {
                        if let Some((b_id, title, _)) = extract_album_item(item) {
                            let title_matches = album_name.map_or(true, |alb| {
                                let t_clean = title.to_lowercase();
                                let a_clean = alb.to_lowercase();
                                t_clean == a_clean
                                    || t_clean.contains(&a_clean)
                                    || a_clean.contains(&t_clean)
                            });
                            if title_matches {
                                resolved_id = Some(b_id);
                                break;
                            }
                        }
                    }
                }
                // Fallback: take first item's browseId — only without a name
                // to match (see resolve_album_browse_id_crate pass 3).
                if resolved_id.is_none() && album_name.is_none() {
                    resolved_id = item_arr
                        .first()
                        .and_then(|item| extract_album_item(item).map(|(id, _, _)| id));
                }
            }

            if resolved_id.is_none() && album_name.is_none() {
                // Secondary search: Search without filter params to find singles, EPs, or releases.
                // It yields bare ids with no titles to check, so it is only
                // safe when no specific album name was requested.
                let fallback_search_body = serde_json::json!({
                    "context": Self::innertube_context(),
                    "query": query
                });
                if let Some(fb_json) =
                    Self::innertube_post(client, "search", &fallback_search_body).await
                {
                    let mut found_ids: Vec<String> = Vec::new();
                    Self::find_album_browse_ids(&fb_json, &mut found_ids);
                    if let Some(first_id) = found_ids.into_iter().next() {
                        resolved_id = Some(first_id);
                    }
                }
            }

            resolved_id?
        };

        let browse_body = serde_json::json!({
            "context": Self::innertube_context(),
            "browseId": final_browse_id
        });

        let json = Self::innertube_post(client, "browse", &browse_body).await?;

        let header = json.get("header")?;
        let detail_header = header
            .get("musicDetailHeaderRenderer")
            .or_else(|| header.get("musicResponsiveHeaderRenderer"))
            .or_else(|| header.get("musicVisualHeaderRenderer"));

        let resolved_album_name = detail_header
            .and_then(|h| h.get("title"))
            .and_then(|t| Self::extract_text_from_val(t))
            .or_else(|| album_name.map(|s| s.to_string()))
            .unwrap_or_else(|| "Unknown Album".to_string());

        let resolved_artist_name = detail_header
            .and_then(|h| h.get("subtitle"))
            .and_then(|s| Self::extract_runs_index(s, 0))
            .or_else(|| {
                detail_header
                    .and_then(|h| h.pointer("/straplineTextOne/runs/0/text"))
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
            })
            .or_else(|| artist_name.map(|s| s.to_string()))
            .unwrap_or_else(|| "Unknown Artist".to_string());

        let release_year = detail_header
            .and_then(|h| h.get("subtitle"))
            .and_then(|s| Self::extract_text_from_val(s))
            .and_then(|txt| {
                let re = regex::Regex::new(r"\b(19\d\d|20\d\d)\b").ok()?;
                re.find(&txt).map(|m| m.as_str().to_string())
            })
            .unwrap_or_else(|| "2024".to_string());

        let release_date = release_year.clone();

        let cover_url = detail_header
            .and_then(|h| h.get("thumbnail"))
            .and_then(|t| Self::extract_best_thumbnail(t))
            .unwrap_or_default();

        let description = detail_header
            .and_then(|h| h.get("description"))
            .and_then(|d| Self::extract_text_from_val(d));

        let second_subtitle = detail_header
            .and_then(|h| h.get("secondSubtitle"))
            .and_then(|s| Self::extract_text_from_val(s))
            .unwrap_or_default();

        let mut tracks: Vec<Track> = Vec::new();

        // 1. Locate the exact album tracklist contents from the primary section shelf in sequential order
        let shelf_contents = json
            .pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicShelfRenderer/contents")
            .or_else(|| json.pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents/0/musicShelfRenderer/contents"))
            .or_else(|| json.pointer("/contents/sectionListRenderer/contents/0/musicShelfRenderer/contents"))
            .or_else(|| json.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/musicShelfRenderer/contents"))
            .and_then(|c| c.as_array());

        if let Some(items) = shelf_contents {
            for item in items {
                if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                    let video_id = row
                        .pointer("/playlistItemData/videoId")
                        .or_else(|| row.pointer("/doubleTapCommand/watchEndpoint/videoId"))
                        .or_else(|| row.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
                        .or_else(|| row.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId"))
                        .or_else(|| row.pointer("/navigationEndpoint/watchEndpoint/videoId"))
                        .and_then(|v| v.as_str());

                    let title = row
                        .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                        .and_then(|t| Self::extract_text_from_val(t))
                        .unwrap_or_default();

                    // Parse runs in flexColumns[1] for: Artist + Collaborators (ft.), and playcount
                    let mut track_artist = String::new();
                    let mut played_at = None;

                    if let Some(runs) = row
                        .pointer(
                            "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs",
                        )
                        .and_then(|r| r.as_array())
                    {
                        let mut artist_parts: Vec<String> = Vec::new();
                        let mut reached_bullet = false;

                        for run in runs {
                            if let Some(txt) = run.get("text").and_then(|t| t.as_str()) {
                                let trimmed = txt.trim();
                                if trimmed == "•" || trimmed == "·" || trimmed == "|" {
                                    reached_bullet = true;
                                    continue;
                                }

                                if !reached_bullet {
                                    artist_parts.push(txt.to_string());
                                } else {
                                    // Text after bullet is play count or view count
                                    if !trimmed.is_empty() {
                                        played_at = Some(trimmed.to_string());
                                    }
                                }
                            }
                        }

                        let combined_artists = artist_parts.concat().trim().to_string();
                        if !combined_artists.is_empty() {
                            track_artist = combined_artists;
                        }
                    }

                    if track_artist.is_empty() {
                        track_artist = resolved_artist_name.clone();
                    }

                    let duration_str = row
                        .pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text")
                        .and_then(|t| Self::extract_text_from_val(t))
                        .unwrap_or_else(|| "3:30".to_string());

                    let duration_sec = Self::parse_duration_to_sec(&duration_str);

                    let cover = row
                        .pointer("/thumbnail")
                        .and_then(|t| Self::extract_best_thumbnail(t))
                        .or_else(|| {
                            row.pointer("/musicThumbnailRenderer/thumbnail/thumbnails")
                                .and_then(|t| Self::extract_best_thumbnail(t))
                        })
                        .unwrap_or_else(|| {
                            video_id
                                .map(|vid| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", vid))
                                .unwrap_or_else(|| cover_url.clone())
                        });

                    if let Some(vid) = video_id {
                        let id_str = format!("yt_{}", vid);
                        tracks.push(Self::with_row_ids(Track {
                            id: Some(id_str),
                            t: if title.is_empty() {
                                format!("Track {}", tracks.len() + 1)
                            } else {
                                title
                            },
                            a: track_artist,
                            d: duration_str,
                            album: Some(resolved_album_name.clone()),
                            duration_sec: Some(duration_sec),
                            cover_url: Some(cover),
                            audio_url: None,
                            date_added: None,
                            played_at,
                            ..Default::default()
                        }, row));
                    }
                }
            }
        }

        // If direct shelf contents was empty, fallback to generic recursive extraction
        if tracks.is_empty() {
            Self::extract_playlist_items(&json, &mut tracks);
        }

        let total_tracks = tracks.len() as u32;
        let total_duration_sec: u32 = tracks.iter().filter_map(|t| t.duration_sec).sum();
        let total_duration = if total_duration_sec > 0 {
            let mins = total_duration_sec / 60;
            let secs = total_duration_sec % 60;
            format!("{}:{:02}", mins, secs)
        } else if !second_subtitle.is_empty() {
            second_subtitle
        } else {
            format!("{} tracks", total_tracks)
        };

        let album_type = if total_tracks <= 3 {
            "Single"
        } else if total_tracks <= 6 {
            "EP"
        } else {
            "Album"
        };

        Some(AlbumPageData {
            name: resolved_album_name,
            artist: resolved_artist_name.clone(),
            cover_url,
            artist_avatar: None,
            release_date,
            release_year: release_year.clone(),
            total_tracks,
            total_duration,
            album_type: Some(album_type.to_string()),
            label: None,
            copyright: Some(format!("© {} {}", release_year, resolved_artist_name)),
            description: description.clone(),
            tracks,
            more_by_artist: Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn collects_album_ids_once_and_ignores_artist_ids() {
        let tree = json!({
            "contents": [
                { "musicTwoRowItemRenderer": { "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_one" } } } },
                { "musicResponsiveListItemRenderer": { "navigationEndpoint": { "browseEndpoint": { "browseId": "OLAK5uy_two" } } } },
                { "musicTwoRowItemRenderer": { "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_one" } } } },
                { "navigationEndpoint": { "browseEndpoint": { "browseId": "UCartist" } } }
            ]
        });
        let mut ids = Vec::new();
        YtMusicEngine::find_album_browse_ids(&tree, &mut ids);
        assert_eq!(ids, vec!["MPREb_one", "OLAK5uy_two"]);
    }
}
