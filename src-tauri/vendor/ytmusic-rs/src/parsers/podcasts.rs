//! Podcast / episode parsing - mirrors `ytmusicapi/parsers/podcasts.py`.

use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::utils::{get_flex_column_item, parse_id_name};

/// `musicPlaybackProgressRenderer`
const PROGRESS_RENDERER: &[Seg] = &[Seg::K("musicPlaybackProgressRenderer")];
/// Progress renderer duration text (second run carries the actual duration)
const DURATION_TEXT: &[Seg] = &[
    Seg::K("durationText"),
    Seg::K("runs"),
    Seg::I(1),
    Seg::K("text"),
];

/// Parse the description runs of an episode page into a list of elements.
///
/// Mirrors `Description.from_runs`. Each run becomes an object with a `text`, plus
/// a `url` for links and `seconds` for timestamps, mirroring the upstream
/// `DescriptionElement` / `Link` / `Timestamp` dataclasses.
pub fn description_from_runs(description_runs: &JsonList) -> JsonList {
    let mut elements = JsonList::new();
    for run in description_runs {
        let mut element = JsonDict::new();
        element.insert("text".into(), run.get("text").cloned().unwrap_or(Null));

        if let Some(endpoint) = nav_opt(run, &[Seg::K("navigationEndpoint")]) {
            if endpoint.get("urlEndpoint").is_some() {
                element.insert(
                    "url".into(),
                    nav_opt(endpoint, &[Seg::K("urlEndpoint"), Seg::K("url")])
                        .cloned()
                        .unwrap_or(Null),
                );
            } else if endpoint.get("watchEndpoint").is_some() {
                element.insert(
                    "seconds".into(),
                    nav_opt(endpoint, &[Seg::K("watchEndpoint"), Seg::K("startTimeSeconds")])
                        .cloned()
                        .unwrap_or(Null),
                );
            }
        }

        elements.push(json!(element));
    }
    elements
}

/// Parse common left-hand side (header) items of an episode or podcast page -
/// mirrors `parse_base_header`.
fn parse_base_header(header: &JsonDict) -> JsonDict {
    let strapline = nav_opt(header, &[Seg::K("straplineTextOne")]).cloned().unwrap_or(Null);

    let name = nav_opt(&strapline, RUN_TEXT).cloned().unwrap_or(Null);
    let has_name = name.as_str().map(|s| !s.is_empty()).unwrap_or(false);

    let id_path: Vec<Seg> = [&[Seg::K("runs"), Seg::I(0)][..], NAVIGATION_BROWSE_ID].concat();
    let mut author = JsonDict::new();
    author.insert(
        "id".into(),
        nav_opt(&strapline, &id_path).cloned().unwrap_or(Null),
    );

    let mut metadata = JsonDict::new();
    metadata.insert(
        "author".into(),
        if has_name {
            author.insert("name".into(), name);
            json!(author)
        } else {
            Null
        },
    );
    metadata.insert(
        "title".into(),
        nav(header, TITLE_TEXT).cloned().unwrap_or(Null),
    );
    metadata.insert(
        "thumbnails".into(),
        nav_opt(header, THUMBNAILS).cloned().unwrap_or(Null),
    );
    metadata
}

/// Parse the header of a podcast page - mirrors `parse_podcast_header`.
pub fn parse_podcast_header(header: &JsonDict) -> JsonDict {
    let mut metadata = parse_base_header(header);

    let description_path: Vec<Seg> =
        [&[Seg::K("description")][..], DESCRIPTION_SHELF, DESCRIPTION].concat();
    metadata.insert(
        "description".into(),
        nav_opt(header, &description_path).cloned().unwrap_or(Null),
    );

    let saved_path: Vec<Seg> = [&[Seg::K("buttons"), Seg::I(1)][..], TOGGLED_BUTTON].concat();
    metadata.insert(
        "saved".into(),
        nav_opt(header, &saved_path).cloned().unwrap_or(Null),
    );

    metadata
}

/// Parse the header of an episode page - mirrors `parse_episode_header`.
pub fn parse_episode_header(header: &JsonDict) -> JsonDict {
    let mut metadata = parse_base_header(header);

    metadata.insert("date".into(), nav(header, SUBTITLE).cloned().unwrap_or(Null));

    let progress_path: Vec<Seg> = [&[Seg::K("progress")][..], PROGRESS_RENDERER].concat();
    let progress_renderer = nav_opt(header, &progress_path).cloned().unwrap_or(Null);
    metadata.insert(
        "duration".into(),
        nav_opt(&progress_renderer, DURATION_TEXT).cloned().unwrap_or(Null),
    );
    metadata.insert(
        "progressPercentage".into(),
        nav_opt(&progress_renderer, &[Seg::K("playbackProgressPercentage")])
            .cloned()
            .unwrap_or(Null),
    );

    let saved_path: Vec<Seg> = [&[Seg::K("buttons"), Seg::I(0)][..], TOGGLED_BUTTON].concat();
    metadata.insert(
        "saved".into(),
        json!(nav_opt(header, &saved_path)
            .and_then(|v| v.as_bool())
            .unwrap_or(false)),
    );

    metadata.insert("playlistId".into(), Null);
    // the last button's menu carries a "BROADCAST" entry with the playlist id
    if let Some(buttons) = nav_opt(header, &[Seg::K("buttons")]).and_then(|v| v.as_array()) {
        if let Some(last_button) = buttons.last() {
            if let Some(menu_button) =
                nav_opt(last_button, &[Seg::K("menuRenderer"), Seg::K("items")])
                    .and_then(|v| v.as_array())
            {
                for button in menu_button {
                    let icon_path: Vec<Seg> =
                        [&[Seg::K(MNIR)][..], ICON_TYPE].concat();
                    if nav_opt(button, &icon_path).and_then(|v| v.as_str())
                        == Some("BROADCAST")
                    {
                        let browse_path: Vec<Seg> =
                            [&[Seg::K(MNIR)][..], NAVIGATION_BROWSE_ID].concat();
                        if let Some(playlist_id) =
                            nav_opt(button, &browse_path).and_then(|v| v.as_str())
                        {
                            metadata.insert("playlistId".into(), json!(playlist_id));
                        }
                    }
                }
            }
        }
    }

    metadata
}

/// Parse a single episode under "Episodes" on a channel page or on a podcast
/// page - mirrors `parse_episode`.
pub fn parse_episode(data: &JsonDict) -> JsonDict {
    let mut episode = JsonDict::new();

    episode.insert(
        "index".into(),
        nav_opt(data, &[Seg::K("onTap"), Seg::K("watchEndpoint"), Seg::K("index")])
            .cloned()
            .unwrap_or(Null),
    );
    episode.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
    episode.insert(
        "description".into(),
        nav_opt(data, DESCRIPTION).cloned().unwrap_or(Null),
    );

    let duration_path: Vec<Seg> =
        [&[Seg::K("playbackProgress")][..], PROGRESS_RENDERER, DURATION_TEXT].concat();
    episode.insert(
        "duration".into(),
        nav_opt(data, &duration_path).cloned().unwrap_or(Null),
    );

    let video_id_path: Vec<Seg> = [&[Seg::K("onTap")][..], WATCH_VIDEO_ID].concat();
    episode.insert(
        "videoId".into(),
        nav_opt(data, &video_id_path).cloned().unwrap_or(Null),
    );

    let browse_id_path: Vec<Seg> = [TITLE, NAVIGATION_BROWSE_ID].concat();
    episode.insert(
        "browseId".into(),
        nav_opt(data, &browse_id_path).cloned().unwrap_or(Null),
    );

    let video_type_path: Vec<Seg> = [&[Seg::K("onTap")][..], NAVIGATION_VIDEO_TYPE].concat();
    episode.insert(
        "videoType".into(),
        nav_opt(data, &video_type_path).cloned().unwrap_or(Null),
    );

    episode.insert(
        "date".into(),
        nav_opt(data, SUBTITLE).cloned().unwrap_or(Null),
    );
    episode.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null),
    );

    episode
}

/// Parse a list of `musicMultiRowListItemRenderer` episodes - mirrors
/// `parse_content_list(contents, parse_episode, MMRIR)`.
pub fn parse_episode_list(contents: &[Json]) -> JsonList {
    let mut episodes = JsonList::new();
    for result in contents {
        if let Some(data) = result.get(MMRIR).and_then(|d| d.as_object()) {
            episodes.push(json!(parse_episode(data)));
        }
    }
    episodes
}

/// Parse a flat episode from a `musicResponsiveListItemRenderer` - mirrors
/// `parse_episode_flat`.
pub fn parse_episode_flat(data: &JsonDict) -> JsonDict {
    let column0 = get_flex_column_item(data, 0);
    let column1 = get_flex_column_item(data, 1);
    let column2 = get_flex_column_item(data, 2);

    let mut episode = JsonDict::new();

    episode.insert(
        "title".into(),
        column0
            .as_ref()
            .and_then(|c| nav_opt(c, TEXT_RUN_TEXT))
            .cloned()
            .unwrap_or(Null),
    );

    let podcast_run = column1.as_ref().and_then(|c| nav_opt(c, TEXT_RUN)).cloned();
    episode.insert("podcast".into(), json!(parse_id_name(podcast_run.as_ref())));

    episode.insert(
        "videoId".into(),
        nav_opt(data, &[Seg::K("playlistItemData"), Seg::K("videoId")])
            .cloned()
            .unwrap_or(Null),
    );

    let browse_id_path: Vec<Seg> = [TEXT_RUN, NAVIGATION_BROWSE_ID].concat();
    episode.insert(
        "browseId".into(),
        column0
            .as_ref()
            .and_then(|c| nav_opt(c, &browse_id_path))
            .cloned()
            .unwrap_or(Null),
    );

    let play_navigation_path: &[Seg] = &[Seg::K("playNavigationEndpoint")];
    let playlist_id_path: Vec<Seg> =
        [PLAY_BUTTON, play_navigation_path, WATCH_PLAYLIST_ID].concat();
    episode.insert(
        "playlistId".into(),
        nav_opt(data, &playlist_id_path).cloned().unwrap_or(Null),
    );

    let video_type_path: Vec<Seg> =
        [PLAY_BUTTON, play_navigation_path, NAVIGATION_VIDEO_TYPE].concat();
    episode.insert(
        "videoType".into(),
        nav_opt(data, &video_type_path).cloned().unwrap_or(Null),
    );

    episode.insert(
        "date".into(),
        column2
            .as_ref()
            .and_then(|c| nav_opt(c, TEXT_RUN_TEXT))
            .cloned()
            .unwrap_or(Null),
    );
    episode.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null),
    );

    episode
}

/// Parse a single podcast under "Podcasts" on a channel page - mirrors
/// `parse_podcast`.
pub fn parse_podcast(data: &JsonDict) -> JsonDict {
    let mut podcast = JsonDict::new();

    podcast.insert(
        "title".into(),
        nav(data, TITLE_TEXT).cloned().unwrap_or(Null),
    );

    let channel_run = nav_opt(data, &[SUBTITLE_RUNS, &[Seg::I(0)][..]].concat()).cloned();
    podcast.insert("channel".into(), json!(parse_id_name(channel_run.as_ref())));

    let browse_id_path: Vec<Seg> = [TITLE, NAVIGATION_BROWSE_ID].concat();
    podcast.insert(
        "browseId".into(),
        nav_opt(data, &browse_id_path).cloned().unwrap_or(Null),
    );

    let podcast_id_path: Vec<Seg> = [THUMBNAIL_OVERLAY_NAVIGATION, WATCH_PID].concat();
    podcast.insert(
        "podcastId".into(),
        nav_opt(data, &podcast_id_path).cloned().unwrap_or(Null),
    );

    podcast.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );

    podcast
}

/// Parse a list of `musicTwoRowItemRenderer` podcasts - mirrors
/// `parse_content_list(contents, parse_podcast)`.
pub fn parse_podcasts_list(contents: &[Json]) -> JsonList {
    let mut podcasts = JsonList::new();
    for result in contents {
        if let Some(data) = result.get(MTRIR).and_then(|d| d.as_object()) {
            podcasts.push(json!(parse_podcast(data)));
        }
    }
    podcasts
}