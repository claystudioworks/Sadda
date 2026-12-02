//! Browsing mixin - mirrors `ytmusicapi/mixins/browsing.py` (get_home, get_artist,
//! get_artist_albums, get_album, get_album_browse_id, get_song).

use crate::types::PointerExt;
use crate::types::AsJsonDict;
use crate::continuations::{get_continuation_params, get_continuations};
use crate::error::{Error, Result};
use crate::constants::YTM_DOMAIN;
use crate::helpers::{parse_description_runs, sum_total_duration};
use crate::navigation::*;
use crate::parsers::albums::parse_album_header_2024;
use crate::parsers::browsing::{
    parse_artist_carousels, parse_channel_contents, parse_content_list, parse_mixed_content, parse_playlist_mtrir, parse_video,
};
use crate::parsers::library::parse_albums;
use crate::parsers::playlists::parse_playlist_items;
use crate::types::{JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};

impl YTMusic {
    /// Get the home page. The home page is structured as titled rows, returning 3
    /// rows of music suggestions at a time.
    ///
    /// :param limit: number of rows on the home page to return
    pub async fn get_home(&self, limit: usize) -> Result<JsonList> {
        let endpoint = "browse";
        let body = json!({ "browseId": "FEmusic_home" }).as_object().cloned().unwrap();
        let response = self.send_request(endpoint, body.clone(), "").await?;
        let mut home: JsonList = parse_mixed_content(
            nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
                .as_array()
                .unwrap_or(&vec![]),
        );

        let section_list = nav(
            &response,
            &[
                Seg::K("contents"),
                Seg::K("singleColumnBrowseResultsRenderer"),
                Seg::K("tabs"),
                Seg::I(0),
                Seg::K("tabRenderer"),
                Seg::K("content"),
                Seg::K("sectionListRenderer"),
            ],
        )?
        .dict()
        .clone();

        if section_list.get("continuations").is_some() {
            home.extend(
                get_continuations(
                    &section_list,
                    "sectionListContinuation",
                    Some(limit.saturating_sub(home.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_mixed_content(contents),
                ).await?,
            );
        }

        Ok(home)
    }

    /// Get information about an artist and their top releases (songs, albums,
    /// singles, videos, and related artists).
    ///
    /// :param channel_id: channel id of the artist
    pub async fn get_artist(&self, channel_id: &str) -> Result<JsonDict> {
        let channel_id = channel_id.strip_prefix("MPLA").unwrap_or(channel_id);
        let body = json!({ "browseId": channel_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body, "").await?;

        // some artist pages use twoColumnBrowseResultsRenderer instead of singleColumn (#929)
        let results = match nav_opt(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat()) {
            Some(r) => r.as_array().cloned().unwrap_or_default(),
            None => nav(
                &response,
                &[TWO_COLUMN_RENDERER, TAB_CONTENT, SECTION_LIST].concat(),
            )?
            .as_array()
            .cloned()
            .unwrap_or_default(),
        };

        let header_val = response.pointer("/header/musicImmersiveHeaderRenderer").cloned().unwrap_or(Value::Null);
        let header = header_val.dict();

        let mut artist = JsonDict::new();
        artist.insert("description".into(), Value::Null);
        artist.insert("descriptionRuns".into(), json!([]));
        artist.insert("views".into(), Value::Null);

        artist.insert(
            "name".into(),
            nav(header, TITLE_TEXT).cloned().unwrap_or(Value::Null),
        );

        if let Some(description_shelf) =
            find_object_by_key(&results, DESCRIPTION_SHELF_KEY, None, true)
        {
            let runs = nav_opt(&description_shelf, DESCRIPTION_RUN_LIST).cloned();
            let (description, description_runs) = parse_description_runs(runs.as_ref());
            artist.insert("description".into(), json!(description));
            artist.insert("descriptionRuns".into(), json!(description_runs));
            artist.insert(
                "views".into(),
                description_shelf
                    .pointer("/subheader/runs/0/text")
                    .cloned()
                    .unwrap_or(Value::Null),
            );
        }

        let subscription_button = header_val.pointer("/subscriptionButton/subscribeButtonRenderer").cloned().unwrap_or(Value::Null);
        artist.insert(
            "channelId".into(),
            subscription_button.get("channelId").cloned().unwrap_or(Value::Null),
        );
        artist.insert(
            "shuffleId".into(),
            header_val
                .pointer("/playButton/buttonRenderer/navigationEndpoint/watchEndpoint/playlistId")
                .cloned()
                .unwrap_or(Value::Null),
        );
        artist.insert(
            "radioId".into(),
            header_val
                .pointer("/startRadioButton/buttonRenderer/navigationEndpoint/watchEndpoint/playlistId")
                .cloned()
                .unwrap_or(Value::Null),
        );
        artist.insert(
            "subscribers".into(),
            subscription_button
                .pointer("/subscriberCountText/runs/0/text")
                .cloned()
                .unwrap_or(Value::Null),
        );
        let monthly_listeners = header_val
            .pointer("/monthlyListenerCount/runs/0/text")
            .and_then(|v| v.as_str())
            .map(|s| s.replace(" monthly audience", ""));
        artist.insert(
            "monthlyListeners".into(),
            monthly_listeners.map(|m| json!(m)).unwrap_or(Value::Null),
        );
        artist.insert(
            "subscribed".into(),
            subscription_button.get("subscribed").cloned().unwrap_or(json!(false)),
        );
        artist.insert(
            "thumbnails".into(),
            nav_opt(header, THUMBNAILS).cloned().unwrap_or(Value::Null),
        );
        artist.insert("songs".into(), json!({"browseId": null}));

        if let Some(first) = results.first() {
            if first.get("musicShelfRenderer").is_some() {
                // API sometimes does not return songs
                let music_shelf = first.get("musicShelfRenderer").unwrap().dict().clone();
                let mut songs_obj = JsonDict::new();
                songs_obj.insert(
                    "browseId".into(),
                    music_shelf
                        .pointer("/title/runs/0/navigationEndpoint/browseEndpoint/browseId")
                        .cloned()
                        .unwrap_or(Value::Null),
                );
                songs_obj.insert(
                    "results".into(),
                    json!(parse_playlist_items(
                        music_shelf
                            .get("contents")
                            .and_then(|c| c.as_array())
                            .unwrap_or(&vec![]),
                        false,
                        false
                    )),
                );
                artist.insert("songs".into(), json!(songs_obj));
            }
        }

        artist.insert("carousels".into(), json!(parse_artist_carousels(&results)));

        Ok(artist)
    }

    /// Get the full list of an artist's albums, singles or shows.
    ///
    /// :param channel_id: browseId of the artist as returned by [`Self::get_artist`]
    /// :param params: params obtained by [`Self::get_artist`]
    /// :param limit: number of albums to return; `None` retrieves them all
    pub async fn get_artist_albums(
        &self,
        channel_id: &str,
        params: &str,
        limit: Option<usize>,
    ) -> Result<JsonList> {
        let body = json!({ "browseId": channel_id, "params": params })
            .as_object()
            .cloned()
            .unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let path: Vec<Seg> = [SECTION_LIST_ITEM, GRID_ITEMS].concat();
        let mut albums = parse_albums(
            &nav_opt(&response, &path)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default(),
        );
        if albums.is_empty() {
            let carousel_path: Vec<Seg> = [SECTION_LIST_ITEM, CAROUSEL_CONTENTS].concat();
            if let Some(carousel_contents) =
                nav_opt(&response, &carousel_path).and_then(|v| v.as_array())
            {
                albums = parse_albums(carousel_contents);
            }
        }

        let grid_path: Vec<Seg> = [SECTION_LIST_ITEM, GRID].concat();
        if let Some(grid) = nav_opt(&response, &grid_path) {
            let grid = grid.dict().clone();
            if grid.get("continuations").is_some() {
                albums.extend(
                    get_continuations(
                        &grid,
                        "gridContinuation",
                        limit.map(|l| l.saturating_sub(albums.len())),
                        "",
                        None,
                        |_params: String| {
                        let b = body.clone();
                        async move { self.send_request(endpoint, b, "").await }
                    },
                        |contents: &JsonList| parse_albums(contents),
                    ).await?,
                );
            }
        }

        Ok(albums)
    }

    /// Retrieve a user's page. A user may own videos or playlists.
    ///
    /// Use [`Self::get_user_playlists`] to retrieve all playlists::
    ///
    /// ```text
    /// result = get_channel(channel_id)
    /// get_user_playlists(channel_id, result["playlists"]["params"])
    /// ```
    ///
    /// Similarly, use [`Self::get_user_videos`] to retrieve all videos via
    /// `result["videos"]["params"]`.
    ///
    /// :param channel_id: channelId of the user
    pub async fn get_channel(&self, channel_id: &str) -> Result<JsonDict> {
        let body = json!({ "browseId": channel_id }).as_object().cloned().unwrap();
        let response = self.send_request("browse", body, "").await?;

        let mut channel = JsonDict::new();
        channel.insert(
            "title".into(),
            nav(&response, &[HEADER_MUSIC_VISUAL, TITLE_TEXT].concat())
                .cloned()
                .unwrap_or(Value::Null),
        );
        channel.insert(
            "thumbnails".into(),
            nav_opt(&response, &[HEADER_MUSIC_VISUAL, THUMBNAILS].concat())
                .cloned()
                .unwrap_or(Value::Null),
        );

        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())
            .map(|v| v.as_array().cloned().unwrap_or_default())
            .unwrap_or_default();
        for (key, value) in parse_channel_contents(&results) {
            channel.insert(key, value);
        }
        Ok(channel)
    }

    /// Alias for [`Self::get_channel`] (the Python library renamed
    /// `get_user` to `get_channel`, keeping `get_user` as a deprecated alias).
    pub async fn get_user(&self, channel_id: &str) -> Result<JsonDict> {
        self.get_channel(channel_id).await
    }

    /// Retrieve a list of playlists for a given user. Call this function again
    /// with the returned `params` to get the full list.
    ///
    /// :param channel_id: channelId of the user
    /// :param params: params obtained by [`Self::get_channel`]
    pub async fn get_user_playlists(&self, channel_id: &str, params: &str) -> Result<JsonList> {
        let body = json!({ "browseId": channel_id, "params": params })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let results = nav_opt(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, GRID_ITEMS].concat())
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut playlists = Vec::new();
        for result in results {
            if let Some(data) = result.get(MTRIR) {
                playlists.push(json!(parse_playlist_mtrir(data)));
            }
        }
        Ok(playlists)
    }

    /// Retrieve a list of videos for a given user. Call this function again
    /// with the returned `params` to get the full list.
    ///
    /// :param channel_id: channelId of the user
    /// :param params: params obtained by [`Self::get_channel`]
    pub async fn get_user_videos(&self, channel_id: &str, params: &str) -> Result<JsonList> {
        let body = json!({ "browseId": channel_id, "params": params })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let results = nav_opt(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, GRID_ITEMS].concat())
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut videos = Vec::new();
        for result in results {
            if let Some(data) = result.get(MTRIR) {
                videos.push(json!(parse_video(data)));
            }
        }
        Ok(videos)
    }
    ///
    /// :param audio_playlist_id: id of the audio playlist (starting with `OLAK5uy_`)
    /// :returns: browseId (starting with `MPREb_`)
    pub async fn get_album_browse_id(&self, audio_playlist_id: &str) -> Result<Option<String>> {
        let url = format!("{YTM_DOMAIN}/playlist");
        let text = self
            .send_get_request(&url, &[("list", audio_playlist_id)])
            .await?;

        // mirror the python unicode_escape decode + regex lookup
        let decoded: String = text
            .chars()
            .map(|c| c)
            .collect::<String>()
            .replace("\\u003d", "=")
            .replace("\\u0026", "&");
        let re = regex::Regex::new(r#""(MPRE.+?)""#).unwrap();
        Ok(re
            .captures(&decoded)
            .and_then(|caps| caps.get(1))
            .map(|m| m.as_str().to_string()))
    }

    /// Get information and tracks of an album.
    ///
    /// :param browse_id: browseId of the album, for example returned by [`Self::search`]
    pub async fn get_album(&self, browse_id: &str) -> Result<JsonDict> {
        if browse_id.is_empty() || !browse_id.starts_with("MPRE") {
            return Err(Error::UserError(
                "Invalid album browseId provided, must start with MPRE.".into(),
            ));
        }

        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body, "").await?;
        let mut album = parse_album_header_2024(response.dict());

        let shelf_path: Vec<Seg> = [
            TWO_COLUMN_RENDERER,
            &[Seg::K("secondaryContents")],
            SECTION_LIST_ITEM,
            MUSIC_SHELF,
        ]
        .concat();
        let results = nav(&response, &shelf_path)?.dict().clone();
        album.insert(
            "tracks".into(),
            json!(parse_playlist_items(
                results.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]),
                true,
                false
            )),
        );

        let secondary_path: Vec<Seg> = [
            TWO_COLUMN_RENDERER,
            &[Seg::K("secondaryContents")],
            SECTION_LIST,
        ]
        .concat();
        let secondary_carousels = nav_opt(&response, &secondary_path)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for section in secondary_carousels.iter().skip(1) {
            let Some(carousel) = section.pointer("/musicCarouselShelfRenderer") else {
                continue;
            };
            let carousel = carousel.dict().clone();
            let key = match carousel.get("itemSize").and_then(|v: &serde_json::Value| v.as_str()) {
                Some("COLLECTION_STYLE_ITEM_SIZE_SMALL") => "related_recommendations",
                Some("COLLECTION_STYLE_ITEM_SIZE_MEDIUM") => "other_versions",
                _ => continue,
            };
            album.insert(
                key.into(),
                json!(parse_content_list(
                    carousel.get("contents").and_then(|c: &serde_json::Value| c.as_array()).unwrap_or(&Vec::new()),
                    MTRIR
                )),
            );
        }

        let duration_seconds = sum_total_duration(&Value::Object(album.clone()));
        album.insert("duration_seconds".into(), json!(duration_seconds));

        // fill in album name and artists for each track
        let album_title = album.get("title").cloned().unwrap_or(Value::Null);
        let album_artists = album.get("artists").cloned().unwrap_or(Value::Null);
        if let Some(tracks) = album.get_mut("tracks").and_then(|t| t.as_array_mut()) {
            for track in tracks {
                if let Some(obj) = track.as_object_mut() {
                    obj.entry("album".to_string())
                        .or_insert_with(|| album_title.clone());
                    obj.insert("album".into(), album_title.clone());
                    let has_no_artists = obj
                        .get("artists")
                        .map(|a| a.is_null() || a.as_array().map(|x| x.is_empty()).unwrap_or(true))
                        .unwrap_or(true);
                    if has_no_artists {
                        obj.insert("artists".into(), album_artists.clone());
                    }
                }
            }
        }

        Ok(album)
    }

    /// Get credits for a song. Top-level entries are limited to `performed_by`,
    /// `written_by`, `produced_by` and `music_metadata_provided_by`. If YouTube
    /// returns additional data, it will be returned in `other_sections`.
    ///
    /// :param browse_id: browseId for the credits of a song, for example returned
    ///   as `creditsBrowseId` in the tracks of [`Self::get_album`]
    pub async fn get_song_credits(&self, browse_id: &str) -> Result<JsonDict> {
        if browse_id.is_empty() || !browse_id.starts_with("MPTC") {
            return Err(Error::UserError(
                "Invalid song credits browseId provided, must start with MPTC.".into(),
            ));
        }

        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let response = self.send_request("browse", body, "").await?;

        const CREDITS_SECTIONS: &[Seg] = &[
            Seg::K("onResponseReceivedActions"),
            Seg::I(0),
            Seg::K("openPopupAction"),
            Seg::K("popup"),
            Seg::K("dismissableDialogRenderer"),
            Seg::K("sections"),
        ];
        // English localized section titles -> output keys (see `parsers/i18n.py`)
        const SECTION_MAP: &[(&str, &str)] = &[
            ("Performed by", "performed_by"),
            ("Written by", "written_by"),
            ("Produced by", "produced_by"),
            ("Music metadata provided by", "music_metadata_provided_by"),
        ];

        let mut credits = JsonDict::new();
        credits.insert("other_sections".into(), json!([]));
        let sections = nav(&response, CREDITS_SECTIONS)?.as_array().cloned().unwrap_or_default();
        for section in sections {
            let Some(section_content) = section.get("dismissableDialogContentSectionRenderer") else {
                continue;
            };
            let Some(section_local_name) =
                nav_opt(section_content, TITLE_TEXT).and_then(|v| v.as_str())
            else {
                continue;
            };
            let section_snake_case_name = SECTION_MAP
                .iter()
                .find(|(local, _)| *local == section_local_name)
                .map(|(_, snake)| *snake);

            let mut section_data = JsonDict::new();
            section_data.insert("localized_title".into(), json!(section_local_name));
            let data: Vec<Value> = section_content
                .pointer("/subtitle/runs")
                .and_then(|v| v.as_array())
                .map(|runs| {
                    runs.iter()
                        .step_by(2)
                        .filter_map(|item| item.get("text").cloned())
                        .collect()
                })
                .unwrap_or_default();
            section_data.insert("data".into(), json!(data));

            match section_snake_case_name {
                Some(key) => {
                    credits.insert(key.to_string(), json!(section_data));
                }
                None => {
                    credits
                        .get_mut("other_sections")
                        .and_then(|v| v.as_array_mut())
                        .unwrap()
                        .push(json!(section_data));
                }
            }
        }
        Ok(credits)
    }

    /// Returns metadata and streaming information about a song or video.
    ///
    /// :param video_id: video id
    /// :param signature_timestamp: current YouTube signatureTimestamp; if not provided a
    ///   default value will be used, which might result in invalid streaming URLs
    pub async fn get_song(
        &self,
        video_id: &str,
        signature_timestamp: Option<i64>,
    ) -> Result<serde_json::Value> {
        let endpoint = "player";
        let signature_timestamp = signature_timestamp.unwrap_or_else(|| crate::helpers::get_datestamp() - 1);

        let body = json!({
            "playbackContext": {"contentPlaybackContext": {"signatureTimestamp": signature_timestamp}},
            "video_id": video_id,
        })
        .as_object()
        .cloned()
        .unwrap();
        let mut response = self.send_request(endpoint, body, "").await?;

        let keys = ["videoDetails", "playabilityStatus", "streamingData", "microformat", "playbackTracking"];
        if let Some(obj) = response.as_object_mut() {
            let all_keys: Vec<String> = obj.keys().cloned().collect();
            for k in all_keys {
                if !keys.contains(&k.as_str()) {
                    obj.remove(&k);
                }
            }
        }
        Ok(response)
    }

    /// Gets related content for a song - equivalent to the content shown in the
    /// "Related" tab of the watch panel.
    ///
    /// :param browse_id: the `related` key in the [`Self::get_watch_playlist`] response.
    pub async fn get_song_related(&self, browse_id: &str) -> Result<JsonList> {
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let response = self.send_request("browse", body, "").await?;

        // related content lives in singleColumnBrowseResults -> tabs[0] -> sectionList
        let sections = nav(
            &response,
            &[
                Seg::K("contents"),
                Seg::K("singleColumnBrowseResultsRenderer"),
                Seg::K("tabs"),
                Seg::I(0),
                Seg::K("tabRenderer"),
                Seg::K("content"),
                Seg::K("sectionListRenderer"),
                Seg::K("contents"),
            ],
        )?
        .as_array()
        .cloned()
        .unwrap_or_default();

        let mut results = Vec::new();
        for section in sections {
            if let Some(shelf) = section.pointer("/musicCarouselShelfRenderer") {
                let title = shelf
                    .pointer("/header/musicCarouselShelfBasicHeaderRenderer/title/runs/0/text")
                    .cloned()
                    .unwrap_or(Value::Null);
                let contents = parse_content_list(
                    shelf.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]),
                    MTRIR,
                );
                results.push(json!({"title": title, "contents": contents}));
            } else if let Some(shelf) = section.pointer("/musicPlaylistShelfRenderer") {
                let contents = parse_content_list(
                    shelf.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]),
                    MTRIR,
                );
                results.push(json!({"title": null, "contents": contents}));
            }
        }
        Ok(results)
    }

    /// Returns lyrics of a song or video. When `timestamps` is set, lyrics are
    /// returned with timestamps if available.
    ///
    /// :param browse_id: lyrics browseId obtained from [`Self::get_watch_playlist`]
    ///   (starts with `MPLYt...`)
    /// :param timestamps: whether to request lyrics with timestamps (mobile client)
    ///   if available; `hasTimestamps` in the result tells which format was returned
    pub async fn get_lyrics(&mut self, browse_id: &str, timestamps: bool) -> Result<Option<JsonDict>> {
        if browse_id.is_empty() {
            return Err(Error::UserError(
                "Invalid browseId provided. This song might not have lyrics.".into(),
            ));
        }

        const TIMED_LYRICS: &[Seg] = &[
            Seg::K("contents"),
            Seg::K("elementRenderer"),
            Seg::K("newElement"),
            Seg::K("type"),
            Seg::K("componentType"),
            Seg::K("model"),
            Seg::K("timedLyricsModel"),
            Seg::K("lyricsData"),
        ];

        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();

        // timed lyrics are only served to the Android mobile client - temporarily
        // switch the client context and restore it afterwards (mirrors `as_mobile`)
        let original_client = self.context.get("context").and_then(|c| c.get("client")).cloned();
        if timestamps {
            if let Some(client) = self.context.pointer_mut("/context/client") {
                client["clientName"] = json!("ANDROID_MUSIC");
                client["clientVersion"] = json!("7.21.50");
            }
        }
        let sent = self.send_request("browse", body, "").await;
        if let Some(original) = original_client {
            if let Some(client) = self.context.pointer_mut("/context/client") {
                *client = original;
            }
        }
        let response = sent?;

        // timed lyrics (mobile response)
        if timestamps {
            if let Some(data) = nav_opt(&response, TIMED_LYRICS) {
                let Some(timed_data) = data.get("timedLyricsData") else {
                    return Ok(None);
                };
                let mut timed_lyrics = Vec::new();
                for raw in timed_data.as_array().cloned().unwrap_or_default() {
                    let cue_range = raw.get("cueRange").cloned().unwrap_or(Value::Null);
                    timed_lyrics.push(json!({
                        "text": raw.get("lyricLine").cloned().unwrap_or(Value::Null),
                        "start_time": raw_int(cue_range.pointer("/startTimeMilliseconds")),
                        "end_time": raw_int(cue_range.pointer("/endTimeMilliseconds")),
                        "id": raw_int(cue_range.pointer("/metadata/id")),
                    }));
                }
                let mut result = JsonDict::new();
                result.insert("lyrics".into(), json!(timed_lyrics));
                result.insert(
                    "source".into(),
                    data.get("sourceMessage").cloned().unwrap_or(Value::Null),
                );
                result.insert("hasTimestamps".into(), json!(true));
                return Ok(Some(result));
            }
        }

        // plain lyrics (web response)
        let lyrics_path: Vec<Seg> = [
            &[Seg::K("contents")][..],
            SECTION_LIST_ITEM,
            DESCRIPTION_SHELF,
            DESCRIPTION,
        ]
        .concat();
        let Some(lyrics_str) = nav_opt(&response, &lyrics_path).and_then(|v| v.as_str()) else {
            return Ok(None);
        };
        let source_path: Vec<Seg> = [
            &[Seg::K("contents")][..],
            SECTION_LIST_ITEM,
            DESCRIPTION_SHELF,
            RUN_TEXT,
        ]
        .concat();
        let mut result = JsonDict::new();
        result.insert("lyrics".into(), json!(lyrics_str));
        result.insert(
            "source".into(),
            nav_opt(&response, &source_path).cloned().unwrap_or(Value::Null),
        );
        result.insert("hasTimestamps".into(), json!(false));
        Ok(Some(result))
    }
}

// silence unused import when features change
#[allow(unused)]
fn _unused_get_continuation_params(_: &JsonDict) -> Result<String> {
    get_continuation_params(&serde_json::Map::new(), "")
}

/// `int()` conversion for API timestamp values that may arrive as numbers or
/// numeric strings (mirrors Python's `int(...)` in `LyricLine.from_raw`).
fn raw_int(value: Option<&Value>) -> i64 {
    value
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_u64().map(|u| u as i64))
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        })
        .unwrap_or(0)
}
