//! Artist browse-id resolution and artist pages.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    /// Resolves an artist channel browseId (e.g. UC...) from an artist name
    pub async fn resolve_artist_browse_id(client: &Client, artist_name: &str) -> Option<String> {
        let trimmed = artist_name.trim();
        if trimmed.starts_with("UC") || trimmed.starts_with("FEmusic_") {
            return Some(trimmed.to_string());
        }

        // Primary path: ytmusic-rs crate artist search
        let guard = crate::ytm_client::client().await;
        let search = guard
            .search(
                trimmed,
                Some(crate::ytm_client::FILTER_ARTISTS),
                None,
                5,
                false,
            )
            .await;
        drop(guard);
        if let Ok(results) = search {
            for item in results.iter() {
                if let Some(id) = item.get("browseId").and_then(|v| v.as_str()) {
                    if id.starts_with("UC") || id.starts_with("FEmusic_") {
                        return Some(id.to_string());
                    }
                }
            }
        }

        // Fallback: legacy InnerTube artist search
        Self::resolve_artist_browse_id_legacy(client, trimmed).await
    }

    /// Legacy artist browseId resolution (direct InnerTube search).
    pub(super) async fn resolve_artist_browse_id_legacy(
        client: &Client,
        trimmed: &str,
    ) -> Option<String> {
        let search_body = serde_json::json!({
            "context": Self::innertube_context(),
            "query": trimmed,
            "params": "EgWKAQIgAWoKEAMQBBAJEAoQBQ%3D%3D"
        });

        if let Some(json) = Self::innertube_post(client, "search", &search_body).await {
            let contents = json.pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
                .or_else(|| json.pointer("/contents/sectionListRenderer/contents"));

            if let Some(sections) = contents.and_then(|c| c.as_array()) {
                for section in sections {
                    let items = section
                        .pointer("/musicShelfRenderer/contents")
                        .or_else(|| section.pointer("/musicCardShelfRenderer/contents"))
                        .or_else(|| section.pointer("/itemSectionRenderer/contents"));

                    if let Some(item_arr) = items.and_then(|i| i.as_array()) {
                        for item in item_arr {
                            let browse_id = item.pointer("/musicResponsiveListItemRenderer/navigationEndpoint/browseEndpoint/browseId")
                                .or_else(|| item.pointer("/musicCardShelfRenderer/title/runs/0/navigationEndpoint/browseEndpoint/browseId"))
                                .and_then(|v| v.as_str());
                            if let Some(id) = browse_id {
                                if id.starts_with("UC") || id.starts_with("FEmusic_") {
                                    return Some(id.to_string());
                                }
                            }
                        }
                    }

                    if let Some(id) = section.pointer("/musicCardShelfRenderer/header/musicCardShelfHeaderBasicRenderer/title/runs/0/navigationEndpoint/browseEndpoint/browseId").and_then(|v| v.as_str()) {
                        if id.starts_with("UC") {
                            return Some(id.to_string());
                        }
                    }
                }
            }
        }

        // Fallback: search without filter and look for artist item
        let fallback_body = serde_json::json!({
            "context": Self::innertube_context(),
            "query": trimmed
        });
        if let Some(json2) = Self::innertube_post(client, "search", &fallback_body).await {
            if let Some(sections) = json2.pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents").and_then(|s| s.as_array()) {
                for section in sections {
                    if let Some(items) = section.pointer("/musicShelfRenderer/contents").and_then(|c| c.as_array()) {
                        for item in items {
                            let is_artist = item.pointer("/musicResponsiveListItemRenderer/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")
                                .and_then(|r| r.as_array())
                                .map(|arr| arr.iter().any(|run| run.get("text").and_then(|t| t.as_str()) == Some("Artist")))
                                .unwrap_or(false);

                            if is_artist {
                                if let Some(id) = item.pointer("/musicResponsiveListItemRenderer/navigationEndpoint/browseEndpoint/browseId").and_then(|v| v.as_str()) {
                                    return Some(id.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }

        None
    }

    /// Fetches official, full-fidelity Artist Page data from the `ytmusic-rs` crate
    /// (`get_artist` for header + top songs, `get_artist_albums` for discography).
    /// Falls back to the legacy InnerTube walker if anything is unavailable.
    pub async fn fetch_artist_page_data(
        client: &Client,
        artist_query: &str,
    ) -> Option<ArtistPageData> {
        let clean_query = artist_query.trim();
        if clean_query.is_empty() {
            return None;
        }

        // Resolve once (instant for a `UC…` id) and share it with both paths.
        let browse_id = Self::resolve_artist_browse_id(client, clean_query).await;

        // Sonora-parity fast path: ONE browse (header + top tracks + Albums /
        // Singles carousels together, no Mutex), run alongside the crate's
        // browse for the full set of page carousels (Featured on, Playlists by
        // X, Fans might also like, ...). Falls through to the legacy 4-call
        // chain when the fork comes back empty.
        if let Some(id) = browse_id.as_deref() {
            let (fast, shelves) = tokio::join!(
                crate::ytm_fork::artist_page_fast(client, id),
                Self::artist_shelves(id)
            );
            if let Some(mut page) = fast {
                if !page.popular_tracks.is_empty() || !page.discography.all.is_empty() {
                    page.shelves = shelves;
                    return Some(page);
                }
            }
        }

        // Primary path: crate artist search + artist page + discography
        let guard = crate::ytm_client::client().await;
        let artist = if let Some(id) = browse_id.as_deref() {
            guard.get_artist(id).await.ok()
        } else {
            None
        };
        let albums_json = if let Some(id) = browse_id.as_deref() {
            guard
                .get_artist_albums(id, crate::ytm_client::ARTIST_ALBUMS_PARAMS, Some(30))
                .await
                .ok()
        } else {
            None
        };
        let singles_json = if let Some(id) = browse_id.as_deref() {
            guard
                .get_artist_albums(id, crate::ytm_client::ARTIST_SINGLES_PARAMS, Some(30))
                .await
                .ok()
        } else {
            None
        };
        drop(guard);

        if let Some(artist) = artist {
            let mut page = Self::artist_page_from_crate(&artist, clean_query);
            if page.id.is_none() {
                page.id = browse_id.clone();
            }
            page.shelves = Self::shelves_from_crate(&artist);

            let album_items: Vec<ArtistAlbumItem> = albums_json
                .unwrap_or_default()
                .iter()
                .filter_map(|a| crate::ytm_client::json_to_album_item(a, &page.name, "Album"))
                .collect();
            let single_items: Vec<ArtistAlbumItem> = singles_json
                .unwrap_or_default()
                .iter()
                .filter_map(|a| crate::ytm_client::json_to_album_item(a, &page.name, "Single"))
                .collect();

            let mut all_releases = Vec::new();
            all_releases.extend(album_items.clone());
            all_releases.extend(single_items.clone());

            page.discography.albums = album_items;
            page.discography.singles = single_items;
            page.discography.all = all_releases.clone();
            page.discography.popular = if !all_releases.is_empty() {
                all_releases.iter().take(6).cloned().collect()
            } else {
                Vec::new()
            };

            if !page.popular_tracks.is_empty() || !page.discography.all.is_empty() {
                return Some(page);
            }
        }

        // Fallback: legacy InnerTube walker
        Self::fetch_artist_page_data_legacy(client, clean_query).await
    }

    /// Every carousel of the artist page (crate `get_artist` → `carousels`).
    /// Empty on any failure: the page still renders from the fork data.
    pub(super) async fn artist_shelves(browse_id: &str) -> Vec<ArtistShelf> {
        let guard = crate::ytm_client::client().await;
        let artist = guard.get_artist(browse_id).await.ok();
        drop(guard);
        artist.map(|a| Self::shelves_from_crate(&a)).unwrap_or_default()
    }

    /// Maps the crate's generic `carousels` list into [`ArtistShelf`]s.
    pub(super) fn shelves_from_crate(
        artist: &serde_json::Map<String, serde_json::Value>,
    ) -> Vec<ArtistShelf> {
        let str_of = |v: &serde_json::Value, k: &str| -> Option<String> {
            v.get(k)
                .and_then(|x| x.as_str())
                .map(str::to_string)
                .filter(|x| !x.is_empty())
        };
        let Some(carousels) = artist.get("carousels").and_then(|c| c.as_array()) else {
            return Vec::new();
        };
        carousels
            .iter()
            .filter_map(|c| {
                let title = str_of(c, "title")?;
                let items: Vec<ArtistShelfItem> = c
                    .get("items")
                    .and_then(|i| i.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|it| {
                        let title = str_of(it, "title")?;
                        let cover_url = it
                            .get("thumbnails")
                            .and_then(|t| t.as_array())
                            .and_then(|arr| arr.last())
                            .and_then(|t| t.get("url"))
                            .and_then(|u| u.as_str())
                            .map(Self::upscale_thumbnail)
                            .unwrap_or_default();
                        Some(ArtistShelfItem {
                            kind: str_of(it, "kind").unwrap_or_else(|| "other".into()),
                            title,
                            subtitle: str_of(it, "subtitle").unwrap_or_default(),
                            browse_id: str_of(it, "browseId"),
                            video_id: str_of(it, "videoId"),
                            playlist_id: str_of(it, "playlistId"),
                            cover_url,
                            explicit: it.get("explicit").and_then(|e| e.as_bool()).unwrap_or(false),
                        })
                    })
                    .collect();
                (!items.is_empty()).then(|| ArtistShelf {
                    title,
                    more_id: str_of(c, "browseId"),
                    more_params: str_of(c, "params"),
                    items,
                })
            })
            .collect()
    }

    /// Build an [`ArtistPageData`] from the crate's `get_artist` JSON.
    pub(super) fn artist_page_from_crate(
        artist: &serde_json::Map<String, serde_json::Value>,
        clean_query: &str,
    ) -> ArtistPageData {
        let name = artist
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(clean_query)
            .to_string();

        let bio = artist
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let monthly_listeners = artist
            .get("monthlyListeners")
            .and_then(|v| v.as_str())
            .or_else(|| artist.get("subscribers").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();

        let playcount = artist
            .get("views")
            .and_then(|v| v.as_str())
            .unwrap_or("15,400,000")
            .to_string();

        let thumbnails = artist
            .get("thumbnails")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default();
        let header_image = thumbnails
            .last()
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(Self::upscale_thumbnail)
            .unwrap_or_default();
        let avatar_image = thumbnails
            .first()
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(Self::upscale_thumbnail)
            .unwrap_or_else(|| header_image.clone());

        let popular_tracks = artist
            .get("songs")
            .and_then(|s| s.get("results"))
            .and_then(|r| r.as_array())
            .unwrap_or(&vec![])
            .iter()
            .filter_map(|t| {
                crate::ytm_client::json_to_track(t, None).map(|mut tr| {
                    if tr.a.is_empty() {
                        tr.a = name.clone();
                    }
                    tr
                })
            })
            .collect::<Vec<Track>>();

        ArtistPageData {
            shelves: Vec::new(),
            id: artist
                .get("channelId")
                .or_else(|| artist.get("browseId"))
                .and_then(|v| v.as_str())
                .map(str::to_string),
            name,
            bio: if bio.is_empty() {
                format!(
                    "Explore the discography, top tracks, and albums of {}.",
                    clean_query
                )
            } else {
                bio
            },
            monthly_listeners,
            playcount,
            verified: true,
            header_image,
            avatar_image,
            tags: vec!["Music".to_string(), "Featured".to_string()],
            popular_tracks,
            discography: ArtistDiscography {
                all: Vec::new(),
                popular: Vec::new(),
                albums: Vec::new(),
                singles: Vec::new(),
            },
            artist_playlists: Vec::new(),
            similar_artists: Vec::new(),
            appears_on: Vec::new(),
            discovered_on: Vec::new(),
        }
    }

    /// Legacy artist page walker (direct InnerTube browse + shelf parsing).
    pub(super) async fn fetch_artist_page_data_legacy(
        client: &Client,
        clean_query: &str,
    ) -> Option<ArtistPageData> {
        let browse_id = Self::resolve_artist_browse_id(client, clean_query)
            .await
            .unwrap_or_else(|| clean_query.to_string());

        let browse_body = serde_json::json!({
            "context": Self::innertube_context(),
            "browseId": browse_id
        });

        let json = Self::innertube_post(client, "browse", &browse_body).await?;

        let header = json.get("header")?;
        let visual_header = header
            .get("musicVisualHeaderRenderer")
            .or_else(|| header.get("musicImmersiveHeaderRenderer"))
            .or_else(|| header.get("musicHeaderRenderer"));

        let artist_name = visual_header
            .and_then(|h| h.get("title"))
            .and_then(|t| Self::extract_text_from_val(t))
            .unwrap_or_else(|| clean_query.to_string());

        let bio = visual_header
            .and_then(|h| h.get("description"))
            .and_then(|d| Self::extract_text_from_val(d))
            .unwrap_or_default();

        let mut monthly_listeners = visual_header
            .and_then(|h| h.get("subscriptionButton"))
            .and_then(|b| b.get("subscribeButtonRenderer"))
            .and_then(|s| s.get("subscriberCountText"))
            .and_then(|t| Self::extract_text_from_val(t))
            .unwrap_or_default();

        if monthly_listeners.is_empty() {
            monthly_listeners = visual_header
                .and_then(|h| h.get("subscriberCountText"))
                .and_then(|t| Self::extract_text_from_val(t))
                .unwrap_or_default();
        }

        let header_image = visual_header
            .and_then(|h| h.get("thumbnail"))
            .and_then(|t| Self::extract_best_thumbnail(t))
            .unwrap_or_default();

        let avatar_image = visual_header
            .and_then(|h| h.get("foregroundThumbnail"))
            .and_then(|t| Self::extract_best_thumbnail(t))
            .unwrap_or_else(|| header_image.clone());

        let mut popular_tracks: Vec<Track> = Vec::new();
        let mut albums: Vec<ArtistAlbumItem> = Vec::new();
        let mut singles: Vec<ArtistAlbumItem> = Vec::new();
        let mut similar_artists: Vec<SimilarArtistItem> = Vec::new();

        let sections = json.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
            .and_then(|s| s.as_array());

        if let Some(section_arr) = sections {
            for sec in section_arr {
                let shelf = sec
                    .get("musicShelfRenderer")
                    .or_else(|| sec.get("musicCarouselShelfRenderer"));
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

                // 1. Top Songs / Songs
                if title_lower.contains("songs") || title_lower.contains("top songs") {
                    if let Some(items) = shelf
                        .and_then(|s| s.get("contents"))
                        .and_then(|c| c.as_array())
                    {
                        for item in items {
                            if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                                let video_id = row.pointer("/playlistItemData/videoId")
                                    .or_else(|| row.pointer("/doubleTapCommand/watchEndpoint/videoId"))
                                    .or_else(|| row.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId"))
                                    .and_then(|v| v.as_str());

                                let track_title = row.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_default();

                                let (mut track_artist, track_album, played_at) = row
                                    .pointer(
                                        "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer",
                                    )
                                    .map(|c| Self::extract_artist_and_album_runs(c))
                                    .unwrap_or_else(|| (artist_name.clone(), None, None));

                                if track_artist.is_empty() {
                                    track_artist = artist_name.clone();
                                }

                                let duration_str = row.pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_else(|| "3:30".to_string());
                                let duration_sec = Self::parse_duration_to_sec(&duration_str);

                                let cover = row
                                    .pointer("/thumbnail")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                                    .or_else(|| {
                                        video_id.map(|v| {
                                            format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", v)
                                        })
                                    });

                                if !track_title.is_empty() {
                                    let id_str = video_id
                                        .map(|v| format!("yt_{}", v))
                                        .unwrap_or_else(|| format!("yt_{}", track_title));
                                    popular_tracks.push(Self::with_row_ids(Track {
                                        id: Some(id_str),
                                        t: track_title,
                                        a: track_artist,
                                        d: duration_str,
                                        album: track_album,
                                        duration_sec: Some(duration_sec),
                                        cover_url: cover,
                                        audio_url: None,
                                        date_added: None,
                                        played_at,
                                        ..Default::default()
                                    }, row));
                                }
                            }
                        }
                    }
                }
                // 2. Albums
                else if title_lower == "albums" || title_lower.starts_with("album") {
                    if let Some(items) = shelf
                        .and_then(|s| s.get("contents"))
                        .and_then(|c| c.as_array())
                    {
                        for item in items {
                            if let Some(two_row) = item.get("musicTwoRowItemRenderer") {
                                let alb_id = two_row
                                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                                    .and_then(|b| b.as_str())
                                    .unwrap_or_default();

                                let alb_name = two_row
                                    .pointer("/title")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_default();

                                let alb_year = two_row
                                    .pointer("/subtitle")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .map(|s| s.split('•').last().unwrap_or(&s).trim().to_string());

                                let alb_cover = two_row
                                    .pointer("/thumbnailRenderer")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                                    .unwrap_or_default();

                                let alb_name_lc = alb_name.to_lowercase();
                                if alb_name_lc.contains("tribute to")
                                    || alb_name_lc.contains("rearranged")
                                    || alb_name_lc.contains("karaoke")
                                    || alb_name_lc.contains("instrumental version")
                                {
                                    continue;
                                }

                                if !alb_name.is_empty() {
                                    albums.push(ArtistAlbumItem {
                                        id: alb_id.to_string(),
                                        name: alb_name,
                                        artist: artist_name.clone(),
                                        cover_url: alb_cover,
                                        release_year: alb_year,
                                        release_type: Some("Album".to_string()),
                                        track_count: None,
                                        playcount: None,
                                    });
                                }
                            }
                        }
                    }
                }
                // 3. Singles & EPs
                else if title_lower.contains("single")
                    || title_lower.contains("singles")
                    || title_lower.contains("eps")
                {
                    if let Some(items) = shelf
                        .and_then(|s| s.get("contents"))
                        .and_then(|c| c.as_array())
                    {
                        for item in items {
                            if let Some(two_row) = item.get("musicTwoRowItemRenderer") {
                                let sgl_id = two_row
                                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                                    .and_then(|b| b.as_str())
                                    .unwrap_or_default();

                                let sgl_name = two_row
                                    .pointer("/title")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_default();

                                let sgl_year = two_row
                                    .pointer("/subtitle")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .map(|s| s.split('•').last().unwrap_or(&s).trim().to_string());

                                let sgl_cover = two_row
                                    .pointer("/thumbnailRenderer")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                                    .unwrap_or_default();

                                let sgl_name_lc = sgl_name.to_lowercase();
                                if sgl_name_lc.contains("tribute to")
                                    || sgl_name_lc.contains("rearranged")
                                    || sgl_name_lc.contains("karaoke")
                                    || sgl_name_lc.contains("instrumental version")
                                {
                                    continue;
                                }

                                if !sgl_name.is_empty() {
                                    singles.push(ArtistAlbumItem {
                                        id: sgl_id.to_string(),
                                        name: sgl_name,
                                        artist: artist_name.clone(),
                                        cover_url: sgl_cover,
                                        release_year: sgl_year,
                                        release_type: Some("Single".to_string()),
                                        track_count: None,
                                        playcount: None,
                                    });
                                }
                            }
                        }
                    }
                }
                // 4. Fans might also like / Similar Artists
                else if title_lower.contains("fans might also like")
                    || title_lower.contains("similar")
                    || title_lower.contains("related")
                {
                    if let Some(items) = shelf
                        .and_then(|s| s.get("contents"))
                        .and_then(|c| c.as_array())
                    {
                        for item in items {
                            if let Some(two_row) = item.get("musicTwoRowItemRenderer") {
                                let sim_id = two_row
                                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                                    .and_then(|b| b.as_str())
                                    .unwrap_or_default();

                                let sim_name = two_row
                                    .pointer("/title")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_default();

                                let sim_listeners = two_row
                                    .pointer("/subtitle")
                                    .and_then(|t| Self::extract_text_from_val(t));

                                let sim_img = two_row
                                    .pointer("/thumbnailRenderer")
                                    .and_then(|t| Self::extract_best_thumbnail(t))
                                    .unwrap_or_default();

                                if !sim_name.is_empty() {
                                    similar_artists.push(SimilarArtistItem {
                                        id: sim_id.to_string(),
                                        name: sim_name,
                                        image: sim_img,
                                        listeners: sim_listeners,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut all_releases = Vec::new();
        all_releases.extend(albums.clone());
        all_releases.extend(singles.clone());

        let popular_releases = if !albums.is_empty() {
            albums.iter().take(6).cloned().collect()
        } else {
            singles.iter().take(6).cloned().collect()
        };

        Some(ArtistPageData {
            shelves: Vec::new(),
            id: browse_id.starts_with("UC").then(|| browse_id.clone()),
            name: artist_name,
            bio: if bio.is_empty() {
                format!(
                    "Explore the discography, top tracks, and albums of {}.",
                    clean_query
                )
            } else {
                bio
            },
            monthly_listeners,
            playcount: "15,400,000".to_string(),
            verified: true,
            header_image,
            avatar_image,
            tags: vec!["Music".to_string(), "Featured".to_string()],
            popular_tracks,
            discography: ArtistDiscography {
                all: all_releases,
                popular: popular_releases,
                albums,
                singles,
            },
            artist_playlists: Vec::new(),
            similar_artists,
            appears_on: Vec::new(),
            discovered_on: Vec::new(),
        })
    }

    /// Quick artist profile resolution for UserContext enrichment: returns
    /// `{artistId, name, avatarUrl, subscribers, description}` (replaces the
    /// frontend npm `searchArtists` + `getArtist` flow).
    pub async fn resolve_artist_quick(
        client: &Client,
        artist_name: &str,
    ) -> Option<serde_json::Value> {
        let browse_id = Self::resolve_artist_browse_id(client, artist_name).await?;
        let guard = crate::ytm_client::client().await;
        let artist = guard.get_artist(&browse_id).await.ok();
        drop(guard);
        let artist = artist?;

        let name = artist
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(artist_name)
            .to_string();
        let avatar_url = artist
            .get("thumbnails")
            .and_then(|t| t.as_array())
            .and_then(|arr| arr.last())
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(Self::upscale_thumbnail);
        let subscribers = artist
            .get("monthlyListeners")
            .and_then(|v| v.as_str())
            .or_else(|| artist.get("subscribers").and_then(|v| v.as_str()))
            .map(str::to_string);
        let description = artist
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        Some(serde_json::json!({
            "artistId": browse_id,
            "name": name,
            "avatarUrl": avatar_url,
            "subscribers": subscribers,
            "description": description,
        }))
    }
}
