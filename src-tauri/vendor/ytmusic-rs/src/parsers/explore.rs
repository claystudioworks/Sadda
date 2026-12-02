//! Explore / charts parsing - mirrors `ytmusicapi/parsers/explore.py`.

use crate::navigation::*;
use crate::parsers::browsing::{parse_song_flat};
use crate::parsers::podcasts::{parse_episode, parse_episode_flat};
use crate::parsers::utils::{get_flex_column_item, parse_id_name, validate_playlist_id};
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

/// `ARROW_*` icon type → trend text (mirrors `TRENDS`).
const TRENDS: [(&str, &str); 3] = [
    ("ARROW_DROP_UP", "up"),
    ("ARROW_DROP_DOWN", "down"),
    ("ARROW_CHART_NEUTRAL", "neutral"),
];

/// `musicPlaybackProgressRenderer` (same path as `parsers/podcasts.rs`)
const PROGRESS_RENDERER: &[Seg] = &[Seg::K("musicPlaybackProgressRenderer")];
/// Progress renderer duration text (second run carries the actual duration)
const DURATION_TEXT: &[Seg] = &[
    Seg::K("durationText"),
    Seg::K("runs"),
    Seg::I(1),
    Seg::K("text"),
];

/// `customIndexColumn` renderer holding the charts rank/trend
const CUSTOM_INDEX_COLUMN: &[Seg] = &[
    Seg::K("customIndexColumn"),
    Seg::K("musicCustomIndexColumnRenderer"),
];

/// Parse a chart song from a `musicResponsiveListItemRenderer` - mirrors
/// `parse_chart_song`.
pub fn parse_chart_song(data: &JsonDict) -> Json {
    let mut parsed = parse_song_flat(data, true)
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (k, v) in parse_ranking(data) {
        parsed.insert(k, v);
    }
    json!(parsed)
}

/// Parse a trending chart item from a `musicResponsiveListItemRenderer` - mirrors
/// `parse_trending_item`. Podcast episodes get the episode shape, everything
/// else the song shape.
pub fn parse_trending_item(data: &JsonDict) -> Json {
    let video_type_path: Vec<Seg> =
        [PLAY_BUTTON, &[Seg::K("playNavigationEndpoint")][..], NAVIGATION_VIDEO_TYPE].concat();
    let is_podcast_episode = nav_opt(data, &video_type_path).and_then(|v| v.as_str())
        == Some("MUSIC_VIDEO_TYPE_PODCAST_EPISODE");
    if is_podcast_episode {
        return json!(parse_episode_flat(data));
    }
    parse_song_flat(data, true)
}

/// Parse a chart playlist from a `musicTwoRowItemRenderer` - mirrors
/// `parse_chart_playlist`.
pub fn parse_chart_playlist(data: &JsonDict) -> JsonDict {
    let mut playlist = JsonDict::new();
    playlist.insert(
        "title".into(),
        nav_opt(data, TITLE_TEXT).cloned().unwrap_or(Null),
    );
    playlist.insert(
        "playlistId".into(),
        json!(validate_playlist_id(
            nav_opt(data, &[TITLE, NAVIGATION_BROWSE_ID].concat())
                .and_then(|v| v.as_str())
                .unwrap_or_default()
        )),
    );
    playlist.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    playlist
}

/// Parse a chart episode from a `musicMultiRowListItemRenderer` - mirrors
/// `parse_chart_episode`: the regular episode parse plus a `podcast` entry and
/// the (non-progress) duration.
pub fn parse_chart_episode(data: &JsonDict) -> JsonDict {
    let mut episode = parse_episode(data);
    episode.remove("index");

    let podcast_run = nav_opt(data, &[Seg::K("secondTitle"), Seg::K("runs"), Seg::I(0)]).cloned();
    episode.insert("podcast".into(), json!(parse_id_name(podcast_run.as_ref())));

    let duration_path: Vec<Seg> =
        [&[Seg::K("playbackProgress")][..], PROGRESS_RENDERER, DURATION_TEXT].concat();
    episode.insert(
        "duration".into(),
        nav_opt(data, &duration_path).cloned().unwrap_or(Null),
    );
    episode
}

/// Parse a chart artist from a `musicResponsiveListItemRenderer` - mirrors
/// `parse_chart_artist`. `rank`/`trend` are `None` when unauthenticated.
pub fn parse_chart_artist(data: &JsonDict) -> JsonDict {
    // subscriber count is the first word of the second flex column, if present
    let subscribers = get_flex_column_item(data, 1)
        .and_then(|col| nav_opt(&col, TEXT_RUN_TEXT).and_then(|v| v.as_str()).map(str::to_string))
        .map(|s| s.split(' ').next().unwrap_or_default().to_string());

    let mut parsed = JsonDict::new();
    parsed.insert(
        "title".into(),
        get_flex_column_item(data, 0)
            .and_then(|col| nav_opt(&col, TEXT_RUN_TEXT).cloned())
            .unwrap_or(Null),
    );
    parsed.insert(
        "browseId".into(),
        nav_opt(data, NAVIGATION_BROWSE_ID).cloned().unwrap_or(Null),
    );
    parsed.insert(
        "subscribers".into(),
        subscribers.map(|s| json!(s)).unwrap_or(Null),
    );
    parsed.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null),
    );
    for (k, v) in parse_ranking(data) {
        parsed.insert(k, v);
    }
    parsed
}

/// Extract `{"rank", "trend"}` from the custom index column - mirrors
/// `parse_ranking`. The Python `none_if_absent` flag only decides whether a
/// missing column raises; `nav_opt` degrades both variants to `None`.
pub fn parse_ranking(data: &JsonDict) -> JsonDict {
    let mut ranking = JsonDict::new();
    ranking.insert(
        "rank".into(),
        nav_opt(data, &[CUSTOM_INDEX_COLUMN, TEXT_RUN_TEXT].concat())
            .cloned()
            .unwrap_or(Null),
    );
    ranking.insert(
        "trend".into(),
        nav_opt(data, &[CUSTOM_INDEX_COLUMN, ICON_TYPE].concat())
            .and_then(|v| v.as_str())
            .and_then(|icon| TRENDS.iter().find(|(k, _)| *k == icon).map(|(_, t)| *t))
            .map(|t| json!(t))
            .unwrap_or(Null),
    );
    ranking
}

/// Parse a list of renderers of type `key` with `parse_func` - mirrors
/// `parse_content_list(results, parse_func, key)`. Carousels can mix renderer
/// types, so anything that isn't the expected renderer is skipped.
pub fn parse_content_list(
    contents: &JsonList,
    key: &str,
    parse_func: impl Fn(&Json) -> Json,
) -> JsonList {
    let mut out = JsonList::new();
    for result in contents {
        if let Some(data) = result.get(key) {
            out.push(parse_func(data));
        }
    }
    out
}