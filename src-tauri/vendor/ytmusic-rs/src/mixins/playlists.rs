//! Playlists mixin - mirrors `ytmusicapi/mixins/playlists.py`.

use crate::types::PointerExt;
use crate::types::AsJsonDict;
use crate::continuations::{
    get_continuation_contents, get_continuation_params, get_continuations,
    get_continuations_2025,
};
use crate::error::{Error, Result};
use crate::helpers::sum_total_duration;
use crate::navigation::*;
use crate::parsers::browsing::{parse_content_list};
use crate::parsers::playlists::{
    parse_audio_playlist, parse_playlist_header_meta, parse_playlist_items,
};
use crate::parsers::songs::parse_song_runs;
use crate::parsers::utils::{html_to_txt, nav, validate_playlist_id, validate_write_response};
use crate::types::{Json, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};

/// Sort order for playlist edits.
#[derive(Debug, Clone, Copy)]
pub enum PlaylistSortOrder {
    Manual,
    Recency,
    Reverse,
}

impl PlaylistSortOrder {
    fn as_str(&self) -> &'static str {
        match self {
            PlaylistSortOrder::Manual => "MANUAL",
            PlaylistSortOrder::Recency => "RECENCY",
            PlaylistSortOrder::Reverse => "REVERSE",
        }
    }
}

impl YTMusic {
    /// Returns a list of playlist items.
    ///
    /// :param playlist_id: Playlist id
    /// :param limit: how many songs to return; `None` retrieves them all
    /// :param related: whether to fetch 10 related playlists
    /// :param suggestions_limit: how many suggestions to return (7 per internal request)
    pub async fn get_playlist(
        &self,
        playlist_id: &str,
        limit: Option<usize>,
        related: bool,
        suggestions_limit: usize,
    ) -> Result<JsonDict> {
        let browse_id = if !playlist_id.starts_with("VL") {
            format!("VL{playlist_id}")
        } else {
            playlist_id.to_string()
        };
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let is_ola = playlist_id.starts_with("OLA") || playlist_id.starts_with("VLOLA");
        let has_playlist_header = nav_opt(
            &response,
            &[TWO_COLUMN_RENDERER, TAB_CONTENT, SECTION_LIST_ITEM].concat(),
        )
        .is_some();
        let request_body_for_cont = body.clone();
        if is_ola && !has_playlist_header {
            return Box::pin(parse_audio_playlist(&response.dict().clone(), limit, move |extra: JsonDict| {
                let mut b = request_body_for_cont.clone();
                b.extend(extra);
                async move { self.send_request(endpoint, b, "").await }
            }))
            .await;
        }

        let header_data_path: Vec<Seg> =
            [TWO_COLUMN_RENDERER, TAB_CONTENT, SECTION_LIST_ITEM].concat();
        let header_data = nav(&response, &header_data_path)?.dict();

        let _section_list_path: Vec<Seg> =
            [TWO_COLUMN_RENDERER, &[Seg::K("secondaryContents")], SECTION].concat();
        let section_list = response
            .pointer("/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer")
            .map(|v| v.dict().clone())
            .unwrap_or_default();

        let mut playlist: JsonDict = JsonDict::new();
        let owned = header_data.get(EDITABLE_PLAYLIST_DETAIL_HEADER).is_some();
        playlist.insert("owned".into(), json!(owned));
        let header_val: Value;
        if !owned {
            header_val = nav(header_data, RESPONSIVE_HEADER)?.clone();
            playlist.insert(
                "id".into(),
                header_val
                    .pointer("/buttons/1/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/playlistId")
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            playlist.insert("privacy".into(), json!("PUBLIC"));
        } else {
            playlist.insert(
                "id".into(),
                header_data
                    .pointer(&format!("/{}/playlistId", EDITABLE_PLAYLIST_DETAIL_HEADER))
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            header_val = header_data
                .pointer(&format!("/{}/header/musicResponsiveHeaderRenderer", EDITABLE_PLAYLIST_DETAIL_HEADER))
                .cloned()
                .unwrap_or(Value::Null);
            playlist.insert(
                "privacy".into(),
                header_data
                    .pointer(&format!(
                        "/{}/editHeader/musicPlaylistEditHeaderRenderer/privacy",
                        EDITABLE_PLAYLIST_DETAIL_HEADER
                    ))
                    .cloned()
                    .unwrap_or(json!("PUBLIC")),
            );
        }
        let header = header_val.dict().to_owned();

        let description_shelf = header_val
            .pointer("/description/musicDescriptionShelfRenderer")
            .cloned();
        playlist.insert(
            "description".into(),
            description_shelf
                .map(|ds| {
                    json!(ds
                        .pointer("/description/runs")
                        .and_then(|r| r.as_array())
                        .map(|runs| runs
                            .iter()
                            .filter_map(|r| r.get("text"))
                            .filter_map(|t| t.as_str())
                            .collect::<String>())
                        .unwrap_or_default())
                })
                .unwrap_or(Value::Null),
        );

        for (k, v) in parse_playlist_header_meta(&header) {
            playlist.insert(k, v);
        }

        // parse author/year etc. from subtitle runs
        let skip = 2 + usize::from(owned) * 2;
        if let Ok(subtitle_runs) = nav(&header, SUBTITLE_RUNS) {
            if let Some(runs) = subtitle_runs.as_array().and_then(|r| r.get(skip..)) {
                for (k, v) in parse_song_runs(runs, false) {
                    playlist.entry(k).or_insert(v);
                }
            }
        }

        // suggestions and related are missing e.g. on liked songs
        playlist.insert("related".into(), json!([]));

        let has_continuations = section_list.get("continuations").is_some();
        if has_continuations {
            let additional_params =
                get_continuation_params(&section_list, "")?;

            if owned && (suggestions_limit > 0 || related) {
                let suggested = self.send_request(endpoint, body.clone(), &additional_params).await?;
                let continuation = nav(&suggested, SECTION_LIST_CONTINUATION)?.dict().clone();
                let _additional_params2 = get_continuation_params(&continuation, "")?;
                let suggestions_shelf = continuation
                    .pointer("/contents/0/musicShelfRenderer")
                    .cloned()
                    .unwrap_or(Value::Null);
                let shelf_dict = suggestions_shelf.dict().to_owned();
                let mut suggestions = get_continuation_contents(
                    &Value::Object(shelf_dict.clone()),
                    &|contents: &JsonList| parse_playlist_items(contents, false, false),
                );

                // reloadable continuations for the suggestions shelf
                if shelf_dict.get("continuations").is_some() {
                    let reload_params =
                        crate::continuations::get_reloadable_continuation_params(&shelf_dict)?;
                    suggestions.extend(get_continuations(
                        &shelf_dict,
                        "musicShelfContinuation",
                        Some(suggestions_limit.saturating_sub(suggestions.len())),
                        "",
                        Some(reload_params),
                        |_p: String| {
                            let b = body.clone();
                            let ap = additional_params.clone();
                            async move { self.send_request(endpoint, b, &ap).await }
                        },
                        |contents| parse_playlist_items(contents, false, false),
                    ).await?);
                }

                playlist.insert("suggestions".into(), json!(suggestions));
            }

            if related {
                let resp = self.send_request(endpoint, body.clone(), &additional_params).await?;
                if let Ok(continuation_val) = nav(&resp, SECTION_LIST_CONTINUATION) {
                    let continuation = continuation_val.dict().clone();
                    let carousel = continuation.pointer("/contents/0/musicCarouselShelfRenderer").cloned();
                    if let Some(carousel) = carousel {
                        let related_list = get_continuation_contents(
                            &Value::Object(carousel.dict().clone()),
                            &|contents: &JsonList| parse_content_list(contents, MTRIR),
                        );
                        playlist.insert("related".into(), json!(related_list));
                    }
                }
            }
        }

        playlist.insert("tracks".into(), json!([]));
        let content_data = section_list
            .pointer("/contents/0/musicPlaylistShelfRenderer")
            .cloned()
            .unwrap_or(Value::Null);
        let is_collaborative = playlist.contains_key("collaborators");

        if content_data.get("contents").is_some() {
            let content_dict = content_data.dict().to_owned();
            let mut tracks = parse_playlist_items(
                content_dict.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]),
                false,
                is_collaborative,
            );

            tracks.extend(get_continuations_2025(
                &content_dict,
                limit,
                |extra: JsonDict| {
                    let mut b = body.clone();
                    b.extend(extra);
                    async move { self.send_request(endpoint, b, "").await }
                },
                |contents: &JsonList| parse_playlist_items(contents, false, is_collaborative),
            ).await?);

            playlist.insert("tracks".into(), json!(tracks));
        }

        playlist.insert(
            "duration_seconds".into(),
            json!(sum_total_duration(&Value::Object(playlist.clone()))),
        );

        Ok(playlist)
    }

    /// Gets playlist items for the 'Liked Songs' playlist. Requires authentication.
    ///
    /// :param limit: how many items to return
    pub async fn get_liked_songs(&self, limit: Option<usize>) -> Result<JsonDict> {
        self.check_auth()?;
        self.get_playlist("LM", limit, false, 0).await
    }

    /// Creates a new empty playlist and returns its id.
    ///
    /// :param title: playlist title (may not contain `<` or `>`)
    /// :param description: playlist description
    /// :param privacy_status: `PUBLIC`, `PRIVATE`, or `UNLISTED`
    /// :param video_ids: ids of songs to create the playlist with
    /// :param source_playlist: another playlist whose songs should be added
    pub async fn create_playlist(
        &self,
        title: &str,
        description: &str,
        privacy_status: &str,
        video_ids: Option<Vec<String>>,
        source_playlist: Option<&str>,
    ) -> Result<String> {
        self.check_auth()?;

        if title.contains('<') || title.contains('>') {
            return Err(Error::UserError(format!(
                "{title} contains invalid characters: <, >"
            )));
        }

        let mut body = json!({
            "title": title,
            "description": html_to_txt(description), // YT does not allow HTML tags
            "privacyStatus": privacy_status,
        })
        .as_object()
        .cloned()
        .unwrap();

        if let Some(ids) = video_ids {
            body.insert("videoIds".into(), json!(ids));
        }
        if let Some(source) = source_playlist {
            body.insert("sourcePlaylistId".into(), json!(source));
        }

        let response = self.send_request("playlist/create", body, "").await?;
        if let Some(id) = response.get("playlistId").and_then(|v| v.as_str()) {
            return Ok(id.to_string());
        }
        validate_write_response(&response)?;
        Err(Error::ServerError(format!(
            "Unexpected server response: {response}"
        )))
    }

    /// Given an invite token, join a collaborative playlist and add it to your
    /// library. Requires authentication.
    ///
    /// :param playlist_id: ID of the playlist to join. If you're already a
    ///   collaborator, an Unauthorized server error is raised.
    /// :param join_collaboration_token: see [`Self::edit_playlist`], or `jct` in
    ///   YTM's invite URL
    pub async fn join_collaborative_playlist(
        &self,
        playlist_id: &str,
        join_collaboration_token: &str,
    ) -> Result<Json> {
        self.check_auth()?;
        let body = json!({
            "playlistId": validate_playlist_id(playlist_id),
            "actions": [
                {"action": "ACTION_JOIN_COLLABORATION", "joinCollaborationToken": join_collaboration_token}
            ],
        })
        .as_object()
        .cloned()
        .unwrap();
        let response = self.send_request("browse/edit_playlist", body, "").await?;
        let result = response.get("status").cloned().unwrap_or(response);
        Ok(result)
    }

    /// Edit title, description or privacy status of a playlist. You may also move an
    /// item within a playlist or append another playlist to this playlist.
    ///
    /// :param playlist_id: playlist id
    /// :param move_item: `(setVideoId, successorSetVideoId)` - move one item before another
    /// :param add_playlist_id: id of another playlist to add to this playlist
    pub async fn edit_playlist(
        &self,
        playlist_id: &str,
        title: Option<&str>,
        description: Option<&str>,
        privacy_status: Option<&str>,
        collaboration: Option<bool>,
        move_item: Option<(String, Option<String>)>,
        add_playlist_id: Option<&str>,
        sort_order: Option<PlaylistSortOrder>,
        add_to_top: Option<bool>,
    ) -> Result<String> {
        self.check_auth()?;

        let mut body: JsonDict = json!({ "playlistId": validate_playlist_id(playlist_id) })
            .as_object()
            .cloned()
            .unwrap();
        let mut actions: JsonList = Vec::new();

        if let Some(title) = title {
            actions.push(json!({"action": "ACTION_SET_PLAYLIST_NAME", "playlistName": title}));
        }
        if let Some(description) = description {
            actions.push(json!({"action": "ACTION_SET_PLAYLIST_DESCRIPTION", "playlistDescription": description}));
        }
        if let Some(privacy) = privacy_status {
            actions.push(json!({"action": "ACTION_SET_PLAYLIST_PRIVACY", "playlistPrivacy": privacy}));
        }
        match collaboration {
            Some(true) => actions.push(json!({"action": "ACTION_CREATE_COLLABORATION_INVITE_LINK"})),
            Some(false) => actions.push(json!({"action": "ACTION_SET_CLOSED_TO_CONTRIBUTIONS", "closedToContributions": true})),
            None => {}
        }
        if let Some((set_video_id, successor)) = move_item {
            let mut action = json!({
                "action": "ACTION_MOVE_VIDEO_BEFORE",
                "setVideoId": set_video_id,
            })
            .as_object()
            .cloned()
            .unwrap();
            if let Some(successor) = successor {
                action.insert("movedSetVideoIdSuccessor".into(), json!(successor));
            }
            actions.push(json!(action));
        }
        if let Some(add) = add_playlist_id {
            actions.push(json!({"action": "ACTION_ADD_PLAYLIST", "addedFullListId": add}));
        }
        if let Some(order) = sort_order {
            actions.push(json!({"action": "ACTION_SET_PLAYLIST_VIDEO_ORDER", "playlistVideoOrder": order.as_str()}));
        }
        if let Some(top) = add_to_top {
            actions.push(json!({"action": "ACTION_SET_ADD_TO_TOP", "addToTop": top.to_string()}));
        }

        body.insert("actions".into(), json!(actions));

        let response = self.send_request("browse/edit_playlist", body, "").await?;
        validate_write_response(&response)?;

        if let Some(status) = response.get("status").and_then(|s| s.as_str()) {
            return Ok(status.to_string());
        }
        Err(Error::ServerError(format!(
            "Unexpected server response: {response}"
        )))
    }

    /// Delete a playlist.
    ///
    /// :param playlist_id: playlist id
    pub async fn delete_playlist(&self, playlist_id: &str) -> Result<String> {
        self.check_auth()?;
        let body = json!({ "playlistId": validate_playlist_id(playlist_id) })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("playlist/delete", body, "").await?;
        validate_write_response(&response)?;
        Ok(response
            .get("status")
            .and_then(|s| s.as_str())
            .unwrap_or("STATUS_SUCCEEDED")
            .to_string())
    }

    /// Add songs to an existing playlist.
    ///
    /// :param playlist_id: playlist id
    /// :param video_ids: list of video ids
    /// :param source_playlist: playlist whose songs should be added (no duplicate check)
    /// :param duplicates: if true, duplicates will be added; otherwise they are skipped
    pub async fn add_playlist_items(
        &self,
        playlist_id: &str,
        video_ids: Option<Vec<String>>,
        source_playlist: Option<&str>,
        duplicates: bool,
    ) -> Result<String> {
        self.check_auth()?;

        if video_ids.is_none() && source_playlist.is_none() {
            return Err(Error::UserError(
                "You must provide either videoIds or a source_playlist to add to the playlist"
                    .into(),
            ));
        }

        let mut body: JsonDict = json!({ "playlistId": validate_playlist_id(playlist_id), "actions": [] })
            .as_object()
            .cloned()
            .unwrap();

        if let Some(video_ids) = &video_ids {
            for video_id in video_ids {
                let mut action = json!({"action": "ACTION_ADD_VIDEO", "addedVideoId": video_id})
                    .as_object()
                    .cloned()
                    .unwrap();
                if duplicates {
                    action.insert("dedupeOption".into(), json!("DEDUPE_OPTION_SKIP"));
                }
                body.get_mut("actions")
                    .unwrap()
                    .as_array_mut()
                    .unwrap()
                    .push(json!(action));
            }
        }

        if let Some(source) = source_playlist {
            let actions = body.get_mut("actions").unwrap().as_array_mut().unwrap();
            actions.push(json!({"action": "ACTION_ADD_PLAYLIST", "addedFullListId": source}));
            // add an empty ACTION_ADD_VIDEO because otherwise YTM doesn't return the dict
            // that maps videoIds to their new setVideoIds
            if video_ids.is_none() {
                actions.push(json!({"action": "ACTION_ADD_VIDEO", "addedVideoId": null}));
            }
        }

        let response = self.send_request("browse/edit_playlist", body, "").await?;
        validate_write_response(&response)?;
        Ok(response
            .get("status")
            .and_then(|s| s.as_str())
            .unwrap_or("STATUS_SUCCEEDED")
            .to_string())
    }

    /// Remove songs from an existing playlist.
    ///
    /// :param videos: list of playlist items from [`Self::get_playlist`];
    ///   must contain `videoId` and `setVideoId`
    pub async fn remove_playlist_items(
        &self,
        playlist_id: &str,
        videos: &JsonList,
    ) -> Result<String> {
        self.check_auth()?;

        let valid_videos: Vec<&Json> = videos
            .iter()
            .filter(|video| {
                video.get("videoId").is_some() && video.get("setVideoId").is_some()
            })
            .collect();
        if valid_videos.is_empty() {
            return Err(Error::UserError(
                "Cannot remove songs, because setVideoId is missing. Do you own this playlist?"
                    .into(),
            ));
        }

        let mut body: JsonDict =
            json!({ "playlistId": validate_playlist_id(playlist_id), "actions": [] })
                .as_object()
                .cloned()
                .unwrap();
        let actions = body.get_mut("actions").unwrap().as_array_mut().unwrap();
        for video in valid_videos {
            actions.push(json!({
                "setVideoId": video.get("setVideoId"),
                "removedVideoId": video.get("videoId"),
                "action": "ACTION_REMOVE_VIDEO",
            }));
        }

        let response = self.send_request("browse/edit_playlist", body, "").await?;
        validate_write_response(&response)?;
        Ok(response
            .get("status")
            .and_then(|s| s.as_str())
            .unwrap_or("STATUS_SUCCEEDED")
            .to_string())
    }
}
