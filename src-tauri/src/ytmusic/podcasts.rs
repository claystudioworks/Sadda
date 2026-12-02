//! Podcast home and show details.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    /// Fetches YouTube Music Podcasts Explore/Home directory (Featured Shows, Top Episodes, Categories).
    /// NOTE: `FEmusic_podcasts` is region-gated by YouTube (404 in many locales / anonymous
    /// requests), so when the directory page fails we fall back to a search-based directory.
    pub async fn fetch_podcasts_home(client: &Client) -> Option<PodcastsHomeData> {
        let (hl, gl) = crate::region::current();
        // The browse directory can be unavailable or return globally popular
        // English shows even with an Arabic InnerTube context. Search with
        // localized terms first for these regions.
        if hl == "ar" || gl == "EG" {
            if let Some(data) = Self::fetch_podcasts_home_search_fallback(client).await {
                return Some(data);
            }
        }
        if let Some(data) = Self::fetch_podcasts_home_directory(client).await {
            if !data.featured_shows.is_empty()
                || !data.top_episodes.is_empty()
                || !data.categories.is_empty()
            {
                return Some(data);
            }
        }
        Self::fetch_podcasts_home_search_fallback(client).await
    }

    pub(super) async fn fetch_podcasts_home_directory(client: &Client) -> Option<PodcastsHomeData> {
        let body = serde_json::json!({
            "context": Self::innertube_context(),
            "browseId": "FEmusic_podcasts"
        });
        let json = Self::innertube_post(client, "browse", &body).await?;
        let mut featured_shows: Vec<PodcastShow> = Vec::new();
        let mut top_episodes: Vec<PodcastEpisode> = Vec::new();
        let mut categories: Vec<PodcastCategory> = Vec::new();

        let sections = json
            .pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
            .and_then(|s| s.as_array());

        if let Some(sec_arr) = sections {
            for sec in sec_arr {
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

                if let Some(items) = shelf
                    .and_then(|s| s.get("contents"))
                    .and_then(|c| c.as_array())
                {
                    if title_lower.contains("episode") || title_lower.contains("your") {
                        for item in items.iter().take(20) {
                            if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                                let vid = row
                                    .pointer("/playlistItemData/videoId")
                                    .or_else(|| {
                                        row.pointer("/doubleTapCommand/watchEndpoint/videoId")
                                    })
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let ep_title = row
                                    .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_default();
                                let (author, show_title, _) = row
                                    .pointer(
                                        "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer",
                                    )
                                    .map(|c| Self::extract_runs_positional(c))
                                    .unwrap_or_else(|| ("Podcast".to_string(), None, None));
                                let dur_str = row
                                    .pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text")
                                    .and_then(|t| Self::extract_text_from_val(t))
                                    .unwrap_or_else(|| "25:00".to_string());
                                let cover = row
                                    .pointer(
                                        "/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails",
                                    )
                                    .and_then(|t| t.as_array())
                                    .and_then(|arr| arr.last())
                                    .and_then(|t| t.get("url"))
                                    .and_then(|u| u.as_str())
                                    .map(Self::upscale_thumbnail);

                                if !ep_title.is_empty() && !vid.is_empty() {
                                    top_episodes.push(PodcastEpisode {
                                        id: format!("yt_{}", vid),
                                        title: ep_title,
                                        author,
                                        duration_sec: Some(
                                            crate::ytm_client::parse_duration_to_sec(&dur_str),
                                        ),
                                        duration_str: dur_str,
                                        cover_url: cover,
                                        show_title,
                                        ..Default::default()
                                    });
                                }
                            }
                        }
                    } else {
                        let mut current_shows: Vec<PodcastShow> = Vec::new();
                        for item in items.iter().take(20) {
                            if let Some(card) = item.get("musicTwoRowItemRenderer") {
                                let browse_id = card
                                    .pointer("/navigationEndpoint/browseEndpoint/browseId")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let show_title = card
                                    .pointer("/title/runs/0/text")
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("");
                                let author = card
                                    .pointer("/subtitle/runs/0/text")
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("Podcast Host");
                                let cover = card
                                    .pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails")
                                    .and_then(|t| t.as_array())
                                    .and_then(|arr| arr.last())
                                    .and_then(|t| t.get("url"))
                                    .and_then(|u| u.as_str())
                                    .map(Self::upscale_thumbnail)
                                    .unwrap_or_default();

                                if !browse_id.is_empty() && !show_title.is_empty() {
                                    current_shows.push(PodcastShow {
                                        id: browse_id.to_string(),
                                        title: show_title.to_string(),
                                        author: author.to_string(),
                                        description: None,
                                        cover_url: cover,
                                        episode_count: None,
                                        episodes: Vec::new(),
                                    });
                                }
                            }
                        }

                        if !current_shows.is_empty() {
                            if title_lower.contains("popular")
                                || title_lower.contains("top")
                                || featured_shows.is_empty()
                            {
                                featured_shows.extend(current_shows.clone());
                            }
                            categories.push(PodcastCategory {
                                id: format!("cat_{}", categories.len()),
                                title: if title.is_empty() {
                                    "Featured Shows".to_string()
                                } else {
                                    title.to_string()
                                },
                                shows: current_shows,
                            });
                        }
                    }
                }
            }
        }

        Some(PodcastsHomeData {
            featured_shows,
            top_episodes,
            categories,
        })
    }

    /// Search-query → category-title table used to build the podcast directory
    /// when the region-gated `FEmusic_podcasts` browse page is unavailable.
    pub(super) const PODCAST_FALLBACK_CATEGORIES: &[(&str, &str)] = &[
        ("News", "news podcast"),
        ("Comedy", "comedy podcast"),
        ("Technology", "technology podcast"),
        ("True Crime", "true crime podcast"),
        ("Music", "music podcast"),
        ("Culture & Society", "culture podcast"),
    ];

    pub(super) const PODCAST_AR_CATEGORIES: &[(&str, &str)] = &[
        ("أخبار", "بودكاست أخبار عربي"),
        ("كوميديا", "بودكاست كوميديا عربي"),
        ("تقنية", "بودكاست تقنية عربي"),
        ("قصص وجريمة", "بودكاست جرائم عربي"),
        ("موسيقى", "بودكاست موسيقى عربي"),
        ("ثقافة ومجتمع", "بودكاست ثقافة عربي"),
    ];

    pub(super) const PODCAST_EG_CATEGORIES: &[(&str, &str)] = &[
        ("أخبار", "بودكاست أخبار مصر"),
        ("كوميديا", "بودكاست مصري كوميديا"),
        ("تقنية", "بودكاست تقنية مصري"),
        ("قصص وجريمة", "بودكاست جرائم مصرية"),
        ("موسيقى", "بودكاست موسيقى مصري"),
        ("ثقافة ومجتمع", "بودكاست مصري ثقافة ومجتمع"),
    ];

    /// Fallback podcasts home built from InnerTube search: every result row whose
    /// browseId starts with `MPSP` (podcast show playlist) becomes a show card.
    pub(super) async fn fetch_podcasts_home_search_fallback(
        client: &Client,
    ) -> Option<PodcastsHomeData> {
        let mut categories: Vec<PodcastCategory> = Vec::new();
        let mut featured_shows: Vec<PodcastShow> = Vec::new();
        let mut seen_ids = std::collections::HashSet::new();

        let (hl, gl) = crate::region::current();
        let search_categories = if gl == "EG" {
            Self::PODCAST_EG_CATEGORIES
        } else if hl == "ar" {
            Self::PODCAST_AR_CATEGORIES
        } else {
            Self::PODCAST_FALLBACK_CATEGORIES
        };

        for (cat_title, query) in search_categories {
            let shows = Self::search_podcast_shows(client, query, 10).await;
            if shows.is_empty() {
                continue;
            }
            for show in &shows {
                if featured_shows.len() < 12 && seen_ids.insert(show.id.clone()) {
                    featured_shows.push(show.clone());
                }
            }
            categories.push(PodcastCategory {
                id: format!("cat_{}", categories.len()),
                title: cat_title.to_string(),
                shows,
            });
        }

        if categories.is_empty() {
            return None;
        }

        Some(PodcastsHomeData {
            featured_shows,
            top_episodes: Vec::new(),
            categories,
        })
    }

    /// Searches YouTube Music and returns up to `limit` podcast shows (MPSP rows).
    pub(super) async fn search_podcast_shows(
        client: &Client,
        query: &str,
        limit: usize,
    ) -> Vec<PodcastShow> {
        let body = serde_json::json!({
            "context": Self::innertube_context(),
            "query": query
        });
        let json = match Self::innertube_post(client, "search", &body).await {
            Some(j) => j,
            None => return Vec::new(),
        };

        let mut rows: Vec<&Value> = Vec::new();
        Self::collect_renderer_values(&json, "musicResponsiveListItemRenderer", &mut rows);

        let mut shows: Vec<PodcastShow> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            let browse_id = row
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !browse_id.starts_with("MPSP") || !seen.insert(browse_id.to_string()) {
                continue;
            }

            let title = row
                .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                .and_then(|t| Self::extract_text_from_val(t))
                .unwrap_or_default();
            if title.is_empty() {
                continue;
            }

            // flexColumns[1] looks like ["Podcast", " • ", "Host Name"]
            let author = row
                .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text")
                .and_then(|t| {
                    let (_, after_bullet, _) = Self::extract_runs_positional(t);
                    after_bullet
                })
                .unwrap_or_else(|| "Podcast Host".to_string());

            let cover_url = row
                .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                .and_then(|t| t.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .map(Self::upscale_thumbnail)
                .unwrap_or_default();

            shows.push(PodcastShow {
                id: browse_id.to_string(),
                title,
                author,
                description: None,
                cover_url,
                episode_count: None,
                episodes: Vec::new(),
            });
            if shows.len() >= limit {
                break;
            }
        }
        shows
    }

    /// Recursively collects every value stored under `key` (e.g. a renderer name)
    /// anywhere inside a nested InnerTube JSON tree.
    pub(super) fn collect_renderer_values<'a>(val: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
        match val {
            Value::Object(map) => {
                if let Some(v) = map.get(key) {
                    out.push(v);
                }
                for (_k, v) in map {
                    Self::collect_renderer_values(v, key, out);
                }
            }
            Value::Array(arr) => {
                for v in arr {
                    Self::collect_renderer_values(v, key, out);
                }
            }
            _ => {}
        }
    }

    /// Fetches details and episode list for a specific Podcast Show.
    pub async fn fetch_podcast_show_details(
        client: &Client,
        browse_id: &str,
    ) -> Option<PodcastShow> {
        let body = serde_json::json!({
            "context": Self::innertube_context(),
            "browseId": browse_id
        });
        let json = Self::innertube_post(client, "browse", &body).await?;
        // Header can live at the top level (older pages) or inside the first tab
        // of a two-column browse layout (current podcast show pages).
        let header = json
            .pointer("/header/musicDetailHeaderRenderer")
            .or_else(|| json.pointer("/header/musicResponsiveHeaderRenderer"))
            .or_else(|| json.pointer("/contents/twoColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer"))
            .or_else(|| json.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents/0/musicResponsiveHeaderRenderer"));

        // Fallback to microformat metadata when no structured header exists.
        let mf = json.pointer("/microformat/microformatDataRenderer");

        let title = header
            .and_then(|h| h.pointer("/title/runs/0/text"))
            .and_then(|t| t.as_str())
            .map(str::to_string)
            .or_else(|| {
                mf.and_then(|m| m.pointer("/title/simpleText").or_else(|| m.get("title")))
                    .and_then(|t| t.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "Podcast Show".to_string());
        let author = header
            .and_then(|h| h.pointer("/subtitle/runs/0/text"))
            .and_then(|t| t.as_str())
            .unwrap_or("Host")
            .to_string();
        let description = header
            .and_then(|h| {
                h.pointer("/description/runs/0/text")
                    .and_then(|t| t.as_str())
                    .map(str::to_string)
                    .or_else(|| {
                        h.get("description")
                            .and_then(|d| Self::extract_text_from_val(d))
                    })
            })
            .or_else(|| {
                mf.and_then(|m| m.get("description"))
                    .and_then(|d| d.get("simpleText").or_else(|| d.get("runs")))
                    .and_then(|d| Self::extract_text_from_val(d))
            });
        let cover_url = header
            .and_then(|h| {
                h.pointer("/thumbnail/croppedSquareThumbnailRenderer/thumbnail/thumbnails")
            })
            .or_else(|| {
                header.and_then(|h| {
                    h.pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                })
            })
            .and_then(|t| t.as_array())
            .and_then(|arr| arr.last())
            .and_then(|t| t.get("url"))
            .and_then(|u| u.as_str())
            .map(Self::upscale_thumbnail)
            .or_else(|| {
                // Microformat square thumbnail (current podcast show pages).
                mf.and_then(|m| m.pointer("/thumbnail/thumbnails"))
                    .and_then(|t| t.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|u| u.as_str())
                    .map(Self::upscale_thumbnail)
            })
            .unwrap_or_default();

        let mut episodes: Vec<PodcastEpisode> = Vec::new();
        // Gather every shelf under both the two-column (current) and
        // single-column (legacy) podcast show layouts.
        let mut episode_rows: Vec<Value> = Vec::new();
        if let Some(sections) = json
            .pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents")
            .or_else(|| json.pointer("/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents"))
            .and_then(|c| c.as_array())
        {
            for sec in sections {
                for shelf_key in ["musicShelfRenderer", "musicPlaylistShelfRenderer"] {
                    if let Some(items) = sec
                        .pointer(&format!("/{}/contents", shelf_key))
                        .and_then(|c| c.as_array())
                    {
                        episode_rows.extend(items.iter().cloned());
                    }
                }
            }
        }

        for item in &episode_rows {
            // Current layout: musicMultiRowListItemRenderer episode rows.
            if let Some(row) = item.get("musicMultiRowListItemRenderer") {
                let vid = row
                    .pointer("/onTap/watchEndpoint/videoId")
                    .or_else(|| row.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let ep_title = row
                    .pointer("/title")
                    .and_then(|t| Self::extract_text_from_val(t))
                    .unwrap_or_default();
                // e.g. runs " • " + "2 hr 54 min"
                let dur_raw = row
                    .pointer("/playbackProgress/musicPlaybackProgressRenderer/durationText")
                    .and_then(|t| Self::extract_text_from_val(t))
                    .unwrap_or_default();
                let dur_str = dur_raw
                    .trim_matches(|c: char| c == '•' || c.is_whitespace())
                    .to_string();
                // e.g. subtitle "820K views • 3d ago"
                let pub_date = row
                    .pointer("/subtitle")
                    .and_then(|t| Self::extract_text_from_val(t));
                let ep_cover = row
                    .pointer("/thumbnail")
                    .and_then(|t| Self::extract_best_thumbnail(t))
                    .or_else(|| {
                        if !cover_url.is_empty() {
                            Some(cover_url.clone())
                        } else {
                            None
                        }
                    });

                if !ep_title.is_empty() && !vid.is_empty() {
                    episodes.push(PodcastEpisode {
                        id: format!("yt_{}", vid),
                        title: ep_title,
                        author: author.clone(),
                        description: None,
                        duration_sec: Some(Self::parse_human_duration_to_sec(&dur_str)),
                        duration_str: if dur_str.is_empty() {
                            "30:00".to_string()
                        } else {
                            dur_str
                        },
                        cover_url: ep_cover,
                        audio_url: None,
                        published_date: pub_date,
                        show_title: Some(title.clone()),
                        show_id: Some(browse_id.to_string()),
                    });
                }
            } else if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                let vid = row
                    .pointer("/playlistItemData/videoId")
                    .or_else(|| row.pointer("/doubleTapCommand/watchEndpoint/videoId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let ep_title = row
                    .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                    .and_then(|t| Self::extract_text_from_val(t))
                    .unwrap_or_default();
                let pub_date = row
                    .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text")
                    .and_then(|t| Self::extract_text_from_val(t));
                let dur_str = row
                    .pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text")
                    .and_then(|t| Self::extract_text_from_val(t))
                    .unwrap_or_else(|| "30:00".to_string());
                let ep_cover = row
                    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                    .and_then(|t| t.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|u| u.as_str())
                    .map(Self::upscale_thumbnail)
                    .or_else(|| {
                        if !cover_url.is_empty() {
                            Some(cover_url.clone())
                        } else {
                            None
                        }
                    });

                if !ep_title.is_empty() && !vid.is_empty() {
                    episodes.push(PodcastEpisode {
                        id: format!("yt_{}", vid),
                        title: ep_title,
                        author: author.clone(),
                        description: None,
                        duration_sec: Some(crate::ytm_client::parse_duration_to_sec(&dur_str)),
                        duration_str: dur_str,
                        cover_url: ep_cover,
                        audio_url: None,
                        published_date: pub_date,
                        show_title: Some(title.clone()),
                        show_id: Some(browse_id.to_string()),
                    });
                }
            }
        }

        let ep_count = episodes.len() as u32;

        Some(PodcastShow {
            id: browse_id.to_string(),
            title,
            author,
            description,
            cover_url,
            episode_count: Some(ep_count),
            episodes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn collects_every_nested_value_under_a_renderer_key() {
        let tree = json!({ "a": { "musicShelfRenderer": 1, "b": [{ "musicShelfRenderer": 2 }] }, "musicShelfRenderer": 3 });
        let mut found = Vec::new();
        YtMusicEngine::collect_renderer_values(&tree, "musicShelfRenderer", &mut found);
        let mut nums: Vec<i64> = found.iter().filter_map(|v| v.as_i64()).collect();
        nums.sort();
        assert_eq!(nums, vec![1, 2, 3]);
    }
}
