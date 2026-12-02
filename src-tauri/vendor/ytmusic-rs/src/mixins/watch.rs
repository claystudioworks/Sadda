//! Watch mixin - mirrors `ytmusicapi/mixins/watch.py`.

use crate::types::AsJsonDict;
use crate::continuations::get_continuations;
use crate::error::{Error, Result};
use crate::navigation::*;
use crate::parsers::utils::validate_playlist_id;
use crate::parsers::watch::{get_tab_browse_ids, parse_watch_playlist};
use crate::types::JsonDict;
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};

impl YTMusic {
    /// Get a watch list of tracks. This watch playlist appears when you press play
    /// on a track in YouTube Music.
    ///
    /// Please note that the `INDIFFERENT` likeStatus of tracks returned by this
    /// endpoint may be either `INDIFFERENT` or `DISLIKE`, due to ambiguous data
    /// returned by YouTube Music.
    ///
    /// :param video_id: videoId of the played video
    /// :param playlist_id: playlistId of the played playlist or album
    /// :param limit: minimum number of watch playlist items to return
    /// :param radio: get a radio playlist (changes each time)
    /// :param shuffle: shuffle the input playlist (only with playlistId, ignored when radio=true)
    ///
    /// :returns: dict with keys `tracks`, `playlistId`, `lyrics` and `related`
    pub async fn get_watch_playlist(
        &self,
        video_id: Option<&str>,
        playlist_id: Option<&str>,
        limit: usize,
        radio: bool,
        shuffle: bool,
    ) -> Result<JsonDict> {
        let mut body: JsonDict = json!({
            "enablePersistentPlaylistPanel": true,
            "isAudioOnly": true,
            "tunerSettingValue": "AUTOMIX_SETTING_NORMAL",
        })
        .as_object()
        .cloned()
        .unwrap();

        if video_id.is_none() && playlist_id.is_none() {
            return Err(Error::UserError(
                "You must provide either a video id, a playlist id, or both".into(),
            ));
        }

        let mut playlist_id = playlist_id.map(str::to_string);
        if let Some(vid) = video_id {
            body.insert("videoId".into(), json!(vid));
            if playlist_id.is_none() {
                playlist_id = Some(format!("RDAMVM{vid}"));
            }
            if !radio && !shuffle {
                body.insert(
                    "watchEndpointMusicSupportedConfigs".into(),
                    json!({
                        "watchEndpointMusicConfig": {
                            "hasPersistentPlaylistPanel": true,
                            "musicVideoType": "MUSIC_VIDEO_TYPE_ATV",
                        }
                    }),
                );
            }
        }

        let mut is_playlist = false;
        if let Some(pid) = &playlist_id {
            let validated = validate_playlist_id(pid);
            is_playlist = validated.starts_with("PL") || validated.starts_with("OLA");
            body.insert("playlistId".into(), json!(validated));
        }

        if shuffle && playlist_id.is_some() {
            body.insert("params".into(), json!("wAEB8gECKAE%3D"));
        } else if radio {
            body.insert("params".into(), json!("wAEB"));
        }

        let endpoint = "next";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let watch_next_path: Vec<Seg> = vec![
            Seg::K("contents"),
            Seg::K("singleColumnMusicWatchNextResultsRenderer"),
            Seg::K("tabbedRenderer"),
            Seg::K("watchNextTabbedResultsRenderer"),
        ];
        let watch_next_renderer = nav(&response, &watch_next_path)?.dict().clone();

        let browse_ids = get_tab_browse_ids(&watch_next_renderer);
        let lyrics_browse_id = browse_ids.get("MUSIC_PAGE_TYPE_TRACK_LYRICS").cloned();
        let related_browse_id = browse_ids.get("MUSIC_PAGE_TYPE_TRACK_RELATED").cloned();

        let results_path: Vec<Seg> = [
            TAB_CONTENT,
            &[
                Seg::K("musicQueueRenderer"),
                Seg::K("content"),
                Seg::K("playlistPanelRenderer"),
            ],
        ]
        .concat();
        let results = match nav_opt(&watch_next_renderer, &results_path) {
            Some(r) => r.dict().to_owned(),
            None => {
                let mut msg =
                    "No content returned by the server.".to_string();
                if let Some(pid) = &playlist_id {
                    msg.push_str(&format!(
                        "\nEnsure you have access to {pid} - a private playlist may cause this."
                    ));
                }
                return Err(Error::ServerError(msg));
            }
        };

        // find the queue's playlist id
        let mut found_playlist: Option<String> = None;
        for x in results.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]) {
            if let Some(pid) = nav_opt(
                x,
                &[Seg::K("playlistPanelVideoRenderer"), Seg::K("navigationEndpoint"), Seg::K("watchEndpoint"), Seg::K("playlistId")],
            )
            .and_then(|v| v.as_str())
            {
                found_playlist = Some(pid.to_string());
                break;
            }
        }

        let mut tracks = parse_watch_playlist(
            results.get("contents").and_then(|c| c.as_array()).unwrap_or(&vec![]),
        );

        if results.get("continuations").is_some() && tracks.len() < limit {
            let ctoken_path = if is_playlist { "" } else { "Radio" };
            tracks.extend(get_continuations(
                &results,
                "playlistPanelContinuation",
                Some(limit.saturating_sub(tracks.len())),
                ctoken_path,
                None,
                |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                |contents| parse_watch_playlist(contents),
            ).await?);
        }

        let mut out = JsonDict::new();
        out.insert("tracks".into(), json!(tracks));
        out.insert(
            "playlistId".into(),
            found_playlist.map(|p| json!(p)).unwrap_or(Value::Null),
        );
        out.insert(
            "lyrics".into(),
            lyrics_browse_id.map(|b| json!(b)).unwrap_or(Value::Null),
        );
        out.insert(
            "related".into(),
            related_browse_id.map(|b| json!(b)).unwrap_or(Value::Null),
        );

        Ok(out)
    }
}
