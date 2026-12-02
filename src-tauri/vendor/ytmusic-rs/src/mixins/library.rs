//! Library mixin - mirrors `ytmusicapi/mixins/library.py`.

use crate::types::AsJsonDict;
use crate::continuations::{get_continuations, get_validated_continuations};
use crate::error::{Error, Result};
use crate::mixins::{prepare_like_endpoint, prepare_order_params, validate_order_parameter};
use crate::navigation::*;
use crate::parsers::library::{
    get_library_contents, parse_albums, parse_artists, pop_songs_random_mix,
};
use crate::parsers::playlists::parse_playlist_items;
use crate::types::{Json, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};

impl YTMusic {
    /// Retrieves the playlists in the user's library. Requires authentication.
    ///
    /// :param limit: number of playlists to retrieve; `None` retrieves them all
    pub async fn get_library_playlists(&self, limit: Option<usize>) -> Result<JsonList> {
        self.check_auth()?;
        let body = json!({ "browseId": "FEmusic_liked_playlists" })
            .as_object()
            .cloned()
            .unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let Some(results) = get_library_contents(response.dict(), GRID) else {
            return Ok(Vec::new());
        };

        let items = results
            .get("items")
            .and_then(|i| i.as_array())
            .cloned()
            .unwrap_or_default();
        // skip first entry ("New playlist" button)
        let mut playlists: JsonList = if items.len() > 1 {
            parse_two_row_playlists(&items[1..])
        } else {
            Vec::new()
        };

        if results.get("continuations").is_some() {
            playlists.extend(
                get_continuations(
                    &results,
                    "gridContinuation",
                    limit.map(|l| l.saturating_sub(playlists.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_two_row_playlists(contents),
                ).await?,
            );
        }

        Ok(playlists)
    }

    /// Gets the songs in the user's library (liked videos are not included).
    /// Requires authentication.
    ///
    /// :param limit: number of songs to retrieve
    /// :param validate_responses: retry responses when songs appear to be missing
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_songs(
        &self,
        limit: Option<usize>,
        validate_responses: bool,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_liked_videos" })
            .as_object()
            .cloned()
            .unwrap();
        validate_order_parameter(order)?;
        if let Some(order) = order {
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let per_page = 25usize;

        if validate_responses && limit.is_none() {
            return Err(Error::UserError(
                "Validation is not supported without a limit parameter.".into(),
            ));
        }

        let response = self.send_request(endpoint, body.clone(), "").await?;

        let mut results = get_library_contents(response.dict(), MUSIC_SHELF);
        pop_songs_random_mix(results.as_mut());
        let Some(results) = results else {
            return Ok(Vec::new());
        };

        let mut songs: JsonList = parse_playlist_items(
            results
                .get("contents")
                .and_then(|c| c.as_array())
                .unwrap_or(&vec![]),
            false,
            false,
        );

        if results.get("continuations").is_some() && songs.len() < limit.unwrap_or(usize::MAX) {
            if validate_responses {
                songs.extend(get_validated_continuations(
                    &results,
                    "musicShelfContinuation",
                    limit.unwrap_or(0),
                    per_page,
                    "",
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents| parse_playlist_items(contents, false, false),
                ).await?);
            } else {
                songs.extend(
                    get_continuations(
                        &results,
                        "musicShelfContinuation",
                        limit.map(|l| l.saturating_sub(songs.len())),
                        "",
                        None,
                        |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                        |contents| parse_playlist_items(contents, false, false),
                    ).await?,
                );
            }
        }

        Ok(songs)
    }

    /// Gets the albums in the user's library. Requires authentication.
    ///
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_albums(&self, limit: usize, order: Option<&str>) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_albums" })
            .as_object()
            .cloned()
            .unwrap();
        if let Some(order) = order {
            validate_order_parameter(Some(order))?;
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;
        let Some(results) = get_library_contents(response.dict(), GRID) else {
            return Ok(Vec::new());
        };
        let mut albums = parse_albums(
            results
                .get("items")
                .and_then(|i| i.as_array())
                .unwrap_or(&vec![]),
        );
        if results.get("continuations").is_some() {
            albums.extend(
                get_continuations(
                    &results,
                    "gridContinuation",
                    Some(limit.saturating_sub(albums.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents| parse_albums(contents),
                ).await?,
            );
        }
        Ok(albums)
    }

    /// Gets the artists of the tracks in the user's library. Requires authentication.
    ///
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_artists(&self, limit: usize, order: Option<&str>) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_artists" })
            .as_object()
            .cloned()
            .unwrap();
        if let Some(order) = order {
            validate_order_parameter(Some(order))?;
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;
        shelf_continuations(self, &response, endpoint, body, limit, |contents| {
            parse_artists(contents, false)
        })
        .await
    }

    /// Gets the artists the user has subscribed to. Requires authentication.
    ///
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_subscriptions(
        &self,
        limit: usize,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_corpus_track_artists" })
            .as_object()
            .cloned()
            .unwrap();
        if let Some(order) = order {
            validate_order_parameter(Some(order))?;
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;
        shelf_continuations(self, &response, endpoint, body, limit, |contents| {
            parse_artists(contents, false)
        })
        .await
    }

    /// Alias for [`get_library_subscriptions`](Self::get_library_subscriptions)
    /// matching the current Python API naming (`get_library_channels`).
    pub async fn get_library_channels(
        &self,
        limit: usize,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.get_library_subscriptions(limit, order).await
    }

    /// Gets your play history in reverse chronological order. Requires authentication.
    pub async fn get_history(&self) -> Result<JsonList> {
        self.check_auth()?;
        let body = json!({ "browseId": "FEmusic_history" })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;

        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
            .as_array()
            .cloned()
            .unwrap_or_default();

        let mut songs = Vec::new();
        for row in &results {
            if let Some(shelf) = row.get("musicShelfRenderer") {
                songs.extend(parse_playlist_items(
                    shelf
                        .get("contents")
                        .and_then(|c| c.as_array())
                        .unwrap_or(&vec![]),
                    false,
                    false,
                ));
            }
        }
        Ok(songs)
    }

    /// Add a song to your play history using its feedback token. Requires authentication.
    ///
    /// :param song: song dict containing a `feedbackToken` or `feedbackTokens.add`
    pub async fn add_history_item(&self, song: &Json) -> Result<bool> {
        self.check_auth()?;
        let feedback_token = song
            .pointer("/feedbackToken")
            .or_else(|| song.pointer("/feedbackTokens/add"))
            .cloned()
            .unwrap_or(Value::Null);
        if feedback_token.is_null() {
            return Err(Error::UserError(
                "The provided song does not have a feedbackToken".into(),
            ));
        }
        let body = json!({ "feedbackTokens": [feedback_token] })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("feedback", body, "").await?;
        Ok(nav_opt(
            &response,
            &[Seg::K("feedbackResponses"), Seg::I(0), Seg::K("isProcessed")],
        )
        .and_then(|v| v.as_bool())
        .unwrap_or(false))
    }

    /// Remove history items using the `feedbackToken` from [`Self::get_history`] items.
    pub async fn remove_history_items(&self, feedback_tokens: Vec<String>) -> Result<JsonDict> {
        self.check_auth()?;
        let body = json!({ "feedbackTokens": feedback_tokens })
            .as_object()
            .cloned()
            .unwrap();
        Ok(self.send_request("feedback", body, "").await?.dict().to_owned())
    }

    /// Rates a song (`LIKE`/`DISLIKE`/`INDIFFERENT`). Requires authentication.
    pub async fn rate_song(&self, video_id: &str, rating: &str) -> Result<JsonDict> {
        self.check_auth()?;
        let endpoint = prepare_like_endpoint(rating)?;
        let body = json!({ "target": {"videoId": video_id} })
            .as_object()
            .cloned()
            .unwrap();
        Ok(self.send_request(endpoint, body, "").await?.dict().to_owned())
    }

    /// Updates the "in library"/"pin to listen again" status of a song using its
    /// feedback tokens from search/watch results. Requires authentication.
    pub async fn edit_song_library_status(
        &self,
        feedback_tokens: Option<Vec<String>>,
    ) -> Result<JsonDict> {
        self.check_auth()?;
        let tokens = feedback_tokens.unwrap_or_default();
        let body = json!({ "feedbackTokens": tokens }).as_object().cloned().unwrap();
        Ok(self.send_request("feedback", body, "").await?.dict().to_owned())
    }

    /// Rates a playlist (`LIKE`/`DISLIKE`/`INDIFFERENT`). Requires authentication.
    pub async fn rate_playlist(&self, playlist_id: &str, rating: &str) -> Result<JsonDict> {
        self.check_auth()?;
        let endpoint = prepare_like_endpoint(rating)?;
        let body = json!({ "target": {"playlistId": playlist_id} })
            .as_object()
            .cloned()
            .unwrap();
        Ok(self.send_request(endpoint, body, "").await?.dict().to_owned())
    }

    /// Subscribe to artists. Requires authentication.
    ///
    /// :param channel_ids: artist channel ids
    pub async fn subscribe_artists(&self, channel_ids: Vec<String>) -> Result<JsonDict> {
        self.check_auth()?;
        let actions: Vec<Json> = channel_ids
            .iter()
            .map(|channel_id| json!({"action": "ACTION_SUBSCRIBE", "channelId": channel_id}))
            .collect();
        let body = json!({ "actions": actions }).as_object().cloned().unwrap();
        Ok(self
            .send_request("subscription/subscribe", body, "")
            .await?
            .dict()
            .to_owned())
    }

    /// Subscribe to a single artist. Convenience wrapper around
    /// [`subscribe_artists`](Self::subscribe_artists). Requires authentication.
    pub async fn subscribe_artist(&self, channel_id: &str) -> Result<JsonDict> {
        self.subscribe_artists(vec![channel_id.to_string()]).await
    }

    /// Unsubscribe from artists. Requires authentication.
    pub async fn unsubscribe_artists(&self, channel_ids: Vec<String>) -> Result<JsonDict> {
        self.check_auth()?;
        let actions: Vec<Json> = channel_ids
            .iter()
            .map(|channel_id| json!({"action": "ACTION_UNSUBSCRIBE", "channelId": channel_id}))
            .collect();
        let body = json!({ "actions": actions }).as_object().cloned().unwrap();
        Ok(self
            .send_request("subscription/unsubscribe", body, "")
            .await?
            .dict()
            .to_owned())
    }

    /// Returns account information (account name and channel id). Requires authentication.
    pub async fn get_account_info(&self) -> Result<JsonDict> {
        self.check_auth()?;
        let response = self
            .send_request("account/accounts_list", serde_json::Map::new(), "")
            .await?;

        let header_path: Vec<Seg> = vec![
            Seg::K("actions"),
            Seg::I(0),
            Seg::K("getMultiPageMenuAction"),
            Seg::K("menu"),
            Seg::K("multiPageMenuRenderer"),
            Seg::K("header"),
            Seg::K("activeAccountHeaderRenderer"),
        ];

        let header = nav(response.dict(), &header_path)?;
        let name = nav(header, &[Seg::K("accountName"), Seg::K("simpleText")])
            .ok()
            .cloned()
            .unwrap_or(Value::Null);
        let channel_id = nav(
            header,
            &[Seg::K("accountPhoto"), Seg::K("thumbnails"), Seg::I(0)],
        )
        .ok()
        .cloned()
        .unwrap_or(Value::Null);

        let mut out = JsonDict::new();
        out.insert("accountName".into(), name);
        out.insert("channelId".into(), channel_id);
        Ok(out)
    }

    /// Fetches suggested artists from the taste profile
    /// (music.youtube.com/tasteprofile). Must be authenticated.
    ///
    /// The taste profile lets users pick artists to update their
    /// recommendations. Only the list of suggested artists is returned, not the
    /// actual list of selected entries.
    ///
    /// Returns a dict keyed by artist name with `selectionValue` and
    /// `impressionValue` for each entry.
    pub async fn get_tasteprofile(&self) -> Result<JsonDict> {
        self.check_auth()?;
        let body = json!({ "browseId": "FEmusic_tastebuilder" })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let profiles = nav(&response, TASTE_PROFILE_ITEMS)?;

        let mut taste_profiles = JsonDict::new();
        for item_list in profiles.as_array().cloned().unwrap_or_default() {
            let Some(contents) = item_list
                .pointer("/tastebuilderItemListRenderer/contents")
                .and_then(|c| c.as_array())
            else {
                continue;
            };
            for item in contents {
                let Some(renderer) = item.get("tastebuilderItemRenderer") else {
                    continue;
                };
                let Some(artist) = nav_opt(renderer, TASTE_PROFILE_ARTIST)
                    .and_then(|runs| runs.get(0))
                    .and_then(|run| run.get("text"))
                    .and_then(|t| t.as_str())
                else {
                    continue;
                };
                let mut entry = JsonDict::new();
                entry.insert(
                    "selectionValue".into(),
                    renderer.get("selectionFormValue").cloned().unwrap_or(Value::Null),
                );
                entry.insert(
                    "impressionValue".into(),
                    renderer.get("impressionFormValue").cloned().unwrap_or(Value::Null),
                );
                taste_profiles.insert(artist.to_string(), json!(entry));
            }
        }
        Ok(taste_profiles)
    }

    /// Favorites artists to see more recommendations from the artist.
    /// Use [`Self::get_tasteprofile`] to see which artists are available.
    ///
    /// :param artists: names of artists, must be contained in the taste profile
    /// :param taste_profile: taste profile result from [`Self::get_tasteprofile`];
    ///   pass this if you call [`Self::get_tasteprofile`] anyway to save an extra request
    pub async fn set_tasteprofile(&self, artists: &[&str], taste_profile: Option<JsonDict>) -> Result<()> {
        let taste_profile = match taste_profile {
            Some(profile) => profile,
            None => self.get_tasteprofile().await?,
        };

        let mut form_data = JsonDict::new();
        let impression_values: Vec<Value> = taste_profile
            .values()
            .filter_map(|profile| profile.get("impressionValue").cloned())
            .collect();
        form_data.insert("impressionValues".into(), json!(impression_values));
        form_data.insert("selectedValues".into(), json!([]));

        for artist in artists {
            let Some(profile) = taste_profile.get(*artist) else {
                return Err(Error::UserError(format!(
                    "The artist {artist} was not present in taste!"
                )));
            };
            form_data
                .get_mut("selectedValues")
                .and_then(|v| v.as_array_mut())
                .unwrap()
                .push(profile.get("selectionValue").cloned().unwrap_or(Value::Null));
        }

        let body = json!({ "browseId": "FEmusic_home", "formData": form_data })
            .as_object()
            .cloned()
            .unwrap();
        self.send_request("browse", body, "").await?;
        Ok(())
    }
}

/// Shared helper for music-shelf based library listings.
async fn shelf_continuations(
    yt: &YTMusic,
    response: &Value,
    endpoint: &str,
    body: JsonDict,
    limit: usize,
    parse_func: impl Fn(&JsonList) -> JsonList + Copy,
) -> Result<JsonList> {
    let Some(results) = get_library_contents(response.dict(), MUSIC_SHELF) else {
        return Ok(Vec::new());
    };
    let mut parsed = parse_func(
        results
            .get("contents")
            .and_then(|c| c.as_array())
            .unwrap_or(&vec![]),
    );
    if results.get("continuations").is_some() {
        parsed.extend(
            get_continuations(
                &results,
                "musicShelfContinuation",
                Some(limit.saturating_sub(parsed.len())),
                "",
                None,
                |params: String| {
        let b = body.clone();
        let p = params;
        async move { yt.send_request(endpoint, b, &p).await }
    },
                parse_func,
            ).await?,
        );
    }
    Ok(parsed)
}

/// Parse library playlist grid items (two-row item renderers).
fn parse_two_row_playlists(items: &[Value]) -> JsonList {
    items
        .iter()
        .filter_map(|item| item.get(MTRIR))
        .filter_map(|data| {
            let browse_id = data
                .pointer("/title/runs/0/navigationEndpoint/browseEndpoint/browseId")
                .and_then(|v| v.as_str())?;
            let playlist_id = browse_id.strip_prefix("VL").unwrap_or(browse_id);
            let owned = data
                .pointer("/menu/menuRenderer/items")
                .and_then(|m| m.as_array())
                .map_or(false, |menu| {
                    menu.iter().any(|mi| {
                        mi.pointer("/toggleMenuServiceItemRenderer/defaultServiceEndpoint/saveToPlaylistEndpoint/savePlaylistParams")
                            .is_some()
                            || mi
                                .pointer("/menuNavigationItemRenderer/navigationEndpoint/watchPlaylistEndpoint/playlistId")
                                .is_some()
                    })
                });
            Some(json!({
                "playlistId": playlist_id,
                "title": data.pointer("/title/runs/0/text")?,
                "thumbnails": data.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails").cloned().unwrap_or(Value::Null),
                "count": data.pointer("/subtitle/runs/0/text").and_then(|t| t.as_str()).map(|s| s.split(' ').next().unwrap_or("").to_string()).unwrap_or_default(),
                "owned": owned,
            }))
        })
        .collect()
}
