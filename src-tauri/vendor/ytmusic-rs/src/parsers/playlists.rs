//! Playlist parsing - mirrors `ytmusicapi/parsers/playlists.py`.

use crate::types::PointerExt;
use crate::helpers::{sum_total_duration, to_int};
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::songs::{
    parse_song_album, parse_song_artists, parse_song_menu_data,
    parse_song_run,
};
use super::utils::{
    get_flex_column_item, get_fixed_column_item, get_item_text, nav, parse_duration,
};

/// Extract title/thumbnails/views/duration/trackCount/author from a playlist header.
pub fn parse_playlist_header_meta(header: &JsonDict) -> JsonDict {
    let title: String = header
        .pointer("/title/runs")
        .and_then(|r| r.as_array())
        .map(|runs| {
            runs.iter()
                .filter_map(|r| r.get("text"))
                .filter_map(|t| t.as_str())
                .collect()
        })
        .unwrap_or_default();

    let mut meta = JsonDict::new();
    meta.insert("views".into(), Null);
    meta.insert("duration".into(), Null);
    meta.insert("trackCount".into(), Null);
    meta.insert("title".into(), json!(title));
    meta.insert(
        "thumbnails".into(),
        nav_opt(header, THUMBNAILS).cloned().unwrap_or(Null),
    );

    if let Some(facepile) = header.get("facepile") {
        let avatar_renderer = facepile
            .pointer("/avatarStackViewModel/rendererContext")
            .cloned()
            .unwrap_or(Value::Null);
        let avatar_command = nav_opt(
            &avatar_renderer,
            &[Seg::K("commandContext"), Seg::K("onTap"), Seg::K("innertubeCommand")],
        )
        .cloned()
        .unwrap_or(Value::Null);

        if nav_opt(
            &avatar_command,
            &[Seg::K("showEngagementPanelEndpoint"), Seg::K("identifier"), Seg::K("tag")],
        )
        .and_then(|v| v.as_str())
            == Some("PAplaylist_collaborate")
        {
            let avatars = facepile
                .pointer("/avatarStackViewModel/avatars")
                .and_then(|a| a.as_array())
                .cloned()
                .unwrap_or_default();
            let sources: Vec<Json> = avatars
                .iter()
                .filter_map(|avatar| {
                    avatar
                        .pointer("/avatarViewModel/image/sources/0")
                        .cloned()
                })
                .collect();
            let mut collaborators = JsonDict::new();
            collaborators.insert(
                "text".into(),
                avatar_renderer
                    .pointer("/accessibilityContext/label")
                    .cloned()
                    .unwrap_or(Null),
            );
            collaborators.insert("avatars".into(), json!(sources));
            meta.insert("collaborators".into(), json!(collaborators));
        } else {
            let mut author = JsonDict::new();
            author.insert(
                "name".into(),
                facepile
                    .pointer("/avatarStackViewModel/text/content")
                    .cloned()
                    .unwrap_or(Null),
            );
            author.insert(
                "id".into(),
                avatar_command
                    .pointer("/browseEndpoint/browseId")
                    .cloned()
                    .unwrap_or(Null),
            );
            meta.insert("author".into(), json!(author));
        }
    }

    if let Some(second_subtitle) = header.get("secondSubtitle") {
        if let Some(runs) = second_subtitle.get("runs").and_then(|r| r.as_array()) {
            let has_views = usize::from(runs.len() > 3) * 2;
            if has_views > 0 {
                if let Some(text) = runs.first().and_then(|r| r.get("text")).and_then(|t| t.as_str()) {
                    meta.insert("views".into(), to_int(text).map(|v| json!(v)).unwrap_or(Null));
                }
            }
            let has_duration = usize::from(runs.len() > 1) * 2;
            if has_duration > 0 {
                if let Some(dur) = runs
                    .get(has_views + has_duration)
                    .and_then(|r| r.get("text"))
                {
                    meta.insert("duration".into(), dur.clone());
                }
            }
            if let Some(song_count_text) =
                runs.get(has_views).and_then(|r| r.get("text")).and_then(|t| t.as_str())
            {
                let digits: String = song_count_text.chars().filter(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    meta.insert(
                        "trackCount".into(),
                        to_int(&digits).map(|c| json!(c)).unwrap_or(Null),
                    );
                } else {
                    meta.insert("trackCount".into(), json!(0));
                }
            }
        }
    }

    meta
}

/// Parse an audio playlist (album without full browse page).
pub async fn parse_audio_playlist<R, Fut>(
    response: &JsonDict,
    limit: Option<usize>,
    mut request_func: R,
) -> crate::error::Result<JsonDict>
where
    R: FnMut(JsonDict) -> Fut,
    Fut: std::future::Future<Output = crate::error::Result<Value>>,
{
    let mut playlist: JsonDict = serde_json::from_value(json!({
        "owned": false,
        "privacy": "PUBLIC",
        "description": null,
        "views": null,
        "duration": null,
        "tracks": [],
        "thumbnails": [],
        "related": []
    }))
    .unwrap();

    let section_list_path: Vec<Seg> = [
        TWO_COLUMN_RENDERER,
        &[Seg::K("secondaryContents")],
        SECTION,
    ]
    .concat();
    let content_data = response
        .get("secondaryContents")
        .or_else(|| response.get("contents"))
        .map(|_| ())
        .and_then(|_| nav(response, &section_list_path).ok())
        .and_then(|sl| sl.pointer("/contents/0/musicPlaylistShelfRenderer").cloned());

    let content_data = content_data.unwrap_or_default();

    playlist.insert(
        "id".into(),
        content_data.get("targetId").cloned().unwrap_or(Null),
    );

    let mut tracks: JsonList = Vec::new();
    if let Some(contents) = content_data.get("contents").and_then(|c| c.as_array()) {
        tracks.extend(parse_playlist_items(contents, false, false));
        tracks.extend(
            crate::continuations::get_continuations_2025(
                content_data.as_object().unwrap(),
                limit,
                |extra: JsonDict| request_func(extra),
                |contents: &JsonList| parse_playlist_items(contents, false, false),
            )
            .await?,
        );
    }

    playlist.insert("trackCount".into(), json!(tracks.len()));
    playlist.insert("tracks".into(), json!(tracks));

    let title = tracks
        .first()
        .and_then(|t| t.pointer("/album/name"))
        .cloned()
        .unwrap_or(Null);
    playlist.insert("title".into(), title);
    playlist.insert("duration_seconds".into(), json!(sum_total_duration(&Value::Object(playlist.clone()))));

    Ok(playlist)
}

/// Parse a list of `musicResponsiveListItemRenderer` playlist items.
pub fn parse_playlist_items(results: &JsonList, is_album: bool, is_collaborative: bool) -> JsonList {
    let mut songs = Vec::new();
    for result in results {
        if let Some(data) = result.get(MRLIR).and_then(|d| d.as_object()) {
            if let Some(song) = parse_playlist_item(data, is_album, is_collaborative) {
                songs.push(Value::Object(song));
            }
        }
    }
    songs
}

/// Parse one `musicResponsiveListItemRenderer` into a track dict.
pub fn parse_playlist_item(data: &JsonDict, is_album: bool, is_collaborative: bool) -> Option<JsonDict> {
    let mut video_id: Option<String> = None;
    let mut set_video_id: Option<String> = None;
    let mut credits_browse_id: Option<String> = None;
    let mut like: Option<String> = None;

    // if the item has a menu, find its setVideoId
    if data.get("menu").is_some() {
        if let Ok(menu_items) = nav(data, MENU_ITEMS) {
            for item in menu_items.as_array().unwrap_or(&vec![]) {
                if item.get("menuServiceItemRenderer").is_some() {
                    if let Some(menu_service) = item
                        .pointer("/menuServiceItemRenderer/serviceEndpoint")
                    {
                        if menu_service.get("playlistEditEndpoint").is_some() {
                            set_video_id = menu_service
                                .pointer("/playlistEditEndpoint/actions/0/setVideoId")
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                            video_id = menu_service
                                .pointer("/playlistEditEndpoint/actions/0/removedVideoId")
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                        }
                    }
                } else if let Some(mnir) = item.get(MNIR) {
                    let maybe_credits = mnir
                        .pointer("/navigationEndpoint/browseEndpoint/browseId")
                        .and_then(|v| v.as_str());
                    if let Some(c) = maybe_credits {
                        if c.starts_with("MPTC") {
                            credits_browse_id = Some(c.to_string());
                        }
                    }
                }
            }
        }
    }

    let mut song_menu_data = JsonDict::new();
    song_menu_data.insert("inLibrary".into(), Null);
    song_menu_data.insert("pinnedToListenAgain".into(), Null);
    for (k, v) in parse_song_menu_data(data) {
        song_menu_data.insert(k, v);
    }

    // if item is not playable, the videoId was retrieved above
    if nav_opt(data, PLAY_BUTTON).is_some()
        && data
            .pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint")
            .is_some()
    {
        video_id = data
            .pointer(
                "/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId",
            )
            .and_then(|v| v.as_str())
            .map(str::to_string);

        if data.get("menu").is_some() {
            like = nav_opt(data, MENU_LIKE_STATUS)
                .and_then(|v| v.as_str())
                .map(str::to_string);
        }
    }

    let mut is_available = true;
    if let Some(policy) = data.get("musicItemRendererDisplayPolicy").and_then(|v| v.as_str()) {
        is_available = policy != "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT";
    }

    // For unavailable items and album track lists the column meaning is preset
    let use_preset_columns: Option<bool> = if !is_available || is_album { Some(true) } else { None };

    let mut title_index: Option<usize> = use_preset_columns.map(|_| 0);
    let mut artist_index: Option<usize> = use_preset_columns.map(|_| 1);
    let mut duration_index: Option<usize> = None;
    let mut album_index: Option<usize> = match (is_collaborative, use_preset_columns) {
        (true, _) => Some(3),
        (false, Some(_)) => Some(2),
        (false, None) => None,
    };
    let mut user_channel_indexes: Vec<usize> = Vec::new();
    let mut unrecognized_index: Option<usize> = None;

    let num_columns = data
        .get("flexColumns")
        .and_then(|c| c.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    for index in 0..num_columns {
        let flex_column_item = get_flex_column_item(data, index);
        let navigation_endpoint = flex_column_item
            .as_ref()
            .and_then(|f| f.pointer("/text/runs/0/navigationEndpoint"));

        let Some(navigation_endpoint) = navigation_endpoint else {
            let run = flex_column_item
                .as_ref()
                .and_then(|f| f.pointer("/text/runs/0"));
            if let Some(run) = run {
                if run.get("text").is_some() {
                    if matches!(parse_song_run(run), super::songs::SongRunKind::Duration) {
                        duration_index = Some(index);
                    } else {
                        unrecognized_index = unrecognized_index.or(Some(index));
                    }
                }
            }
            continue;
        };

        if navigation_endpoint.get("watchEndpoint").is_some() {
            title_index = Some(index);
        } else if navigation_endpoint.get("browseEndpoint").is_some() {
            let page_type = navigation_endpoint
                .pointer("/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(|v| v.as_str())
                .unwrap_or_default();

            // MUSIC_PAGE_TYPE_ARTIST for regular songs, MUSIC_PAGE_TYPE_UNKNOWN for uploads
            if page_type == "MUSIC_PAGE_TYPE_ARTIST" || page_type == "MUSIC_PAGE_TYPE_UNKNOWN" {
                artist_index = Some(index);
            } else if page_type == "MUSIC_PAGE_TYPE_ALBUM"
                || page_type == "MUSIC_PAGE_TYPE_AUDIOBOOK"
            {
                album_index = Some(index);
            } else if page_type == "MUSIC_PAGE_TYPE_USER_CHANNEL" {
                user_channel_indexes.push(index);
            } else if page_type == "MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE" {
                // Non music videos, for example: podcast episodes
                title_index = Some(index);
            }
        }
    }

    // Extra check for rare songs where artist is non-clickable and has no navigationEndpoint
    if artist_index.is_none() && unrecognized_index.is_some() {
        artist_index = unrecognized_index;
    }

    // Extra check for non-song videos, last channel is treated as artist
    if artist_index.is_none() && !user_channel_indexes.is_empty() {
        artist_index = user_channel_indexes.last().copied();
    }

    let title = get_item_text(data, title_index, 0, false);
    if title.as_deref() == Some("Song deleted") {
        return None;
    }

    let artists = artist_index.map(|i| parse_song_artists(data, Some(i)));
    let album = album_index.and_then(|i| parse_song_album(data, i));

    let views = if is_album {
        get_item_text(data, Some(2), 0, false)
    } else {
        None
    };

    let mut duration = duration_index.and_then(|i| get_item_text(data, Some(i), 0, false));
    if data.get("fixedColumns").is_some() {
        if let Some(fixed) = get_fixed_column_item(data, 0) {
            if fixed.pointer("/text/simpleText").is_some() {
                duration = fixed
                    .pointer("/text/simpleText")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            } else {
                duration = fixed
                    .pointer("/text/runs/0/text")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            }
        }
    }

    let thumbnails = nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null);
    let is_explicit = nav_opt(data, BADGE_LABEL).is_some();

    let video_type = nav_opt(
        data,
        &[
            Seg::K("menu"),
            Seg::K("menuRenderer"),
            Seg::K("items"),
            Seg::I(0),
            Seg::K(MNIR),
            Seg::K("navigationEndpoint"),
            Seg::K("watchEndpointMusicSupportedConfigs"),
            Seg::K("watchEndpointMusicConfig"),
            Seg::K("musicVideoType"),
        ],
    )
    .and_then(|v| v.as_str())
    .map(str::to_string);

    let voting_status = nav_opt(
        data,
        &[
            Seg::K("engagementBar"),
            Seg::K("engagementBarViewModel"),
            Seg::K("actions"),
            Seg::I(0),
            Seg::K("votingViewModel"),
            Seg::K("initialState"),
        ],
    );
    let community_vote_status = voting_status.map(|vs| {
        json!({
            "netVoteValue": vs.get("votes").cloned().unwrap_or(Null),
            "status": vs.get("status").cloned().unwrap_or(Null),
        })
    });

    let mut song = JsonDict::new();
    song.insert("videoId".into(), video_id.clone().map(|v| json!(v)).unwrap_or(Null));
    song.insert("title".into(), title.clone().map(|t| json!(t)).unwrap_or(Null));
    song.insert("artists".into(), artists.map(|a| json!(a)).unwrap_or(Null));
    song.insert("album".into(), album.map(|a| json!(a)).unwrap_or(Null));
    song.insert("likeStatus".into(), like.clone().map(|l| json!(l)).unwrap_or(Null));
    for (k, v) in song_menu_data {
        song.insert(k, v);
    }
    song.insert("thumbnails".into(), thumbnails);
    song.insert("isAvailable".into(), json!(is_available));
    song.insert("isExplicit".into(), json!(is_explicit));
    song.insert("videoType".into(), video_type.map(|v| json!(v)).unwrap_or(Null));
    song.insert("views".into(), views.clone().map(|v| json!(v)).unwrap_or(Null));
    song.insert(
        "communityVoteStatus".into(),
        community_vote_status.unwrap_or(Null),
    );

    if is_album {
        song.insert(
            "trackNumber".into(),
            if is_available {
                data.pointer("/index/runs/0/text")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<u64>().ok())
                    .map(|n| json!(n))
                    .unwrap_or(Null)
            } else {
                Null
            },
        );
    }

    if let Some(duration) = duration {
        song.insert("duration".into(), json!(duration));
        song.insert(
            "duration_seconds".into(),
            parse_duration(Some(&duration)).map(|s| json!(s)).unwrap_or(Null),
        );
    }
    if let Some(svid) = set_video_id {
        song.insert("setVideoId".into(), json!(svid));
    }
    if let Some(cb) = credits_browse_id {
        song.insert("creditsBrowseId".into(), json!(cb));
    }

    Some(song)
}
