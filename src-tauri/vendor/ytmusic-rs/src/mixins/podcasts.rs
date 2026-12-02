//! Podcasts mixin - mirrors `ytmusicapi/mixins/podcasts.py`.

use crate::continuations::get_continuations;
use crate::error::Result;
use crate::mixins::{prepare_order_params, validate_order_parameter};
use crate::navigation::*;
use crate::parsers::library::get_library_contents;
use crate::parsers::playlists::parse_playlist_header_meta;
use crate::parsers::podcasts::{
    description_from_runs, parse_episode_header, parse_episode_list, parse_podcast_header,
    parse_podcasts_list,
};
use crate::types::{AsJsonDict, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};
use Value::Null;

impl YTMusic {
    /// Returns podcast metadata and episodes.
    ///
    /// :param playlist_id: playlist id of the podcast (may or may not start with `MPSP`)
    /// :param limit: how many episodes to return; `None` retrieves them all. Default: 100
    pub async fn get_podcast(&self, playlist_id: &str, limit: Option<usize>) -> Result<JsonDict> {
        let browse_id = if playlist_id.starts_with("MPSP") {
            playlist_id.to_string()
        } else {
            format!("MPSP{playlist_id}")
        };
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let two_columns = nav(&response, TWO_COLUMN_RENDERER)?.dict();
        let header_path: Vec<Seg> = [TAB_CONTENT, SECTION_LIST_ITEM, RESPONSIVE_HEADER].concat();
        let header = nav(two_columns, &header_path)?.dict();
        let mut podcast = parse_podcast_header(header);

        let results_path: Vec<Seg> = [
            &[Seg::K("secondaryContents")][..],
            SECTION_LIST_ITEM,
            MUSIC_SHELF,
        ]
        .concat();
        let results = nav(two_columns, &results_path)?.dict().clone();
        let mut episodes = parse_episode_list(
            results
                .get("contents")
                .and_then(|c| c.as_array())
                .unwrap_or(&vec![]),
        );

        if results.get("continuations").is_some() {
            episodes.extend(
                get_continuations(
                    &results,
                    "musicShelfContinuation",
                    limit.map(|l| l.saturating_sub(episodes.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_episode_list(contents),
                )
                .await?,
            );
        }

        podcast.insert("episodes".into(), json!(episodes));
        Ok(podcast)
    }

    /// Retrieve episode data for a single episode.
    ///
    /// The description is a list of `{text}` elements with optional `url` (links) or
    /// `seconds` (timestamps) keys.
    ///
    /// :param video_id: browseId (MPED..) or videoId for a single episode
    pub async fn get_episode(&self, video_id: &str) -> Result<JsonDict> {
        let browse_id = if video_id.starts_with("MPED") {
            video_id.to_string()
        } else {
            format!("MPED{video_id}")
        };
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let response = self.send_request("browse", body, "").await?;

        let two_columns = nav(&response, TWO_COLUMN_RENDERER)?.dict();
        let header_path: Vec<Seg> = [TAB_CONTENT, SECTION_LIST_ITEM, RESPONSIVE_HEADER].concat();
        let header = nav(two_columns, &header_path)?.dict();
        let mut episode = parse_episode_header(header);

        episode.insert("description".into(), Null);
        let description_path: Vec<Seg> = [
            &[Seg::K("secondaryContents")][..],
            SECTION_LIST_ITEM,
            DESCRIPTION_SHELF,
            &[Seg::K("description"), Seg::K("runs")][..],
        ]
        .concat();
        let description_runs = nav_opt(two_columns, &description_path)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if !description_runs.is_empty() {
            episode.insert(
                "description".into(),
                json!(description_from_runs(&description_runs)),
            );
        }

        Ok(episode)
    }

    /// Get all episodes in an episodes playlist. Currently the only known playlist
    /// is the "New Episodes" auto-generated playlist.
    ///
    /// :param playlist_id: playlist id, defaults to `RDPN` (the New Episodes playlist)
    pub async fn get_episodes_playlist(&self, playlist_id: &str) -> Result<JsonDict> {
        let browse_id = if playlist_id.starts_with("VL") {
            playlist_id.to_string()
        } else {
            format!("VL{playlist_id}")
        };
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let response = self.send_request("browse", body, "").await?;

        let mut playlist = parse_playlist_header(response.dict());

        let results_path: Vec<Seg> = [
            TWO_COLUMN_RENDERER,
            &[Seg::K("secondaryContents")][..],
            SECTION_LIST_ITEM,
            MUSIC_SHELF,
        ]
        .concat();
        let results = nav(&response, &results_path)?.dict().clone();
        playlist.insert(
            "episodes".into(),
            json!(parse_episode_list(
                results
                    .get("contents")
                    .and_then(|c| c.as_array())
                    .unwrap_or(&vec![])
            )),
        );

        Ok(playlist)
    }

    /// Gets playlist items for the "Saved episodes" (SE) playlist.
    ///
    /// :param limit: how many items to return. Default: 100
    pub async fn get_saved_episodes(&self, limit: Option<usize>) -> Result<JsonDict> {
        self.get_playlist("SE", limit, false, 0).await
    }

    /// Get all channel episodes. This endpoint is currently unlimited.
    ///
    /// :param channel_id: channelId of the user
    /// :param params: params obtained by the "episodes" entry of a podcast channel
    ///   page (see the `get_channel` documentation in the Python library)
    pub async fn get_channel_episodes(&self, channel_id: &str, params: &str) -> Result<JsonList> {
        let body = json!({ "browseId": channel_id, "params": params })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;

        let grid_path: Vec<Seg> = [SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, GRID_ITEMS].concat();
        let results = nav_opt(&response, &grid_path)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(parse_episode_list(&results))
    }

    /// Get podcasts the user has added to the library. Requires authentication.
    ///
    /// The "New Episodes" playlist is the first podcast returned, but only if
    /// subscribed to relevant podcasts.
    ///
    /// :param limit: number of podcasts to return; `None` retrieves them all.
    ///   Default: 25
    /// :param order: order of podcasts to return. Allowed values: `a_to_z`,
    ///   `z_to_a`, `recently_added`. Default: default order.
    pub async fn get_library_podcasts(
        &self,
        limit: Option<usize>,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_non_music_audio_list" })
            .as_object()
            .cloned()
            .unwrap();
        validate_order_parameter(order)?;
        if let Some(order) = order {
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let Some(results) = get_library_contents(response.dict(), GRID) else {
            return Ok(Vec::new());
        };

        // skip first entry "Add podcast"
        let items = results
            .get("items")
            .and_then(|i| i.as_array())
            .cloned()
            .unwrap_or_default();
        let mut podcasts = parse_podcasts_list(&items[1.min(items.len())..]);

        if results.get("continuations").is_some() {
            podcasts.extend(
                get_continuations(
                    &results,
                    "gridContinuation",
                    limit.map(|l| l.saturating_sub(podcasts.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_podcasts_list(contents),
                )
                .await?,
            );
        }

        Ok(podcasts)
    }
}

/// Parse a playlist browse response header - mirrors `parse_playlist_header`.
/// Reuses the crate's `parse_playlist_header_meta`.
fn parse_playlist_header(response: &JsonDict) -> JsonDict {
    let editable_header_path: Vec<Seg> =
        [HEADER, &[Seg::K(EDITABLE_PLAYLIST_DETAIL_HEADER)][..]].concat();
    let editable_header = nav_opt(response, &editable_header_path).cloned();

    let mut playlist = JsonDict::new();
    playlist.insert("owned".into(), json!(editable_header.is_some()));
    playlist.insert("privacy".into(), json!("PUBLIC"));

    let header: JsonDict = if let Some(editable_header) = editable_header {
        if let Some(privacy) = nav_opt(
            &editable_header,
            &[
                Seg::K("editHeader"),
                Seg::K("musicPlaylistEditHeaderRenderer"),
                Seg::K("privacy"),
            ],
        ) {
            playlist.insert("privacy".into(), privacy.clone());
        }
        nav(&editable_header, HEADER_DETAIL)
            .ok()
            .and_then(|h| h.as_object().cloned())
            .unwrap_or_default()
    } else {
        let fallback_path: Vec<Seg> = [
            TWO_COLUMN_RENDERER,
            TAB_CONTENT,
            SECTION_LIST_ITEM,
            RESPONSIVE_HEADER,
        ]
        .concat();
        nav_opt(response, HEADER_DETAIL)
            .cloned()
            .or_else(|| nav_opt(response, &fallback_path).cloned())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default()
    };

    for (k, v) in parse_playlist_header_meta(&header) {
        playlist.insert(k, v);
    }

    if playlist.get("thumbnails").map(|t| t.is_null()).unwrap_or(false) {
        playlist.insert(
            "thumbnails".into(),
            nav_opt(&header, THUMBNAIL_CROPPED).cloned().unwrap_or(Null),
        );
    }

    let description_path: Vec<Seg> =
        [&[Seg::K("description")][..], DESCRIPTION_SHELF, DESCRIPTION].concat();
    playlist.insert(
        "description".into(),
        nav_opt(&header, &description_path).cloned().unwrap_or(Null),
    );
    playlist.insert(
        "year".into(),
        nav_opt(&header, SUBTITLE2).cloned().unwrap_or(Null),
    );

    playlist
}