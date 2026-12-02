//! Watch playlist parsing - mirrors `ytmusicapi/parsers/watch.py`.

use crate::types::PointerExt;
use crate::types::AsJsonDict;
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::songs::{parse_like_status, parse_song_menu_data, parse_song_runs};
use super::utils::nav;

const PPVWR: &str = "playlistPanelVideoWrapperRenderer";
const PPVR: &str = "playlistPanelVideoRenderer";

/// Parse watch playlist tracks from `playlistPanelRenderer.contents`.
pub fn parse_watch_playlist(results: &JsonList) -> JsonList {
    let mut tracks = Vec::new();
    for result in results {
        let mut counterpart: Option<&Json> = None;
        let mut result = result;
        if let Some(wrapper) = result.get(PPVWR) {
            counterpart = wrapper
                .pointer("/counterpart/0/counterpartRenderer")
                .filter(|c| c.get(PPVR).is_some());
            if let Some(primary) = wrapper.get("primaryRenderer") {
                result = primary;
            }
        }
        if result.get(PPVR).is_none() {
            continue;
        }
        let data = &result[PPVR];
        if data.get("unplayableText").is_some() {
            continue;
        }

        let mut track = parse_watch_track(data.dict());
        if let Some(counterpart) = counterpart.and_then(|c| c.get(PPVR)) {
            track.insert("counterpart".into(), json!(parse_watch_track(counterpart.dict())));
        }
        tracks.push(Value::Object(track));
    }
    tracks
}

fn parse_watch_track(data: &JsonDict) -> JsonDict {
    let mut like_status: Option<String> = None;
    if let Ok(menu_items) = nav(data, MENU_ITEMS) {
        for item in menu_items.as_array().unwrap_or(&vec![]) {
            if let Some(toggle) = item.get(TOGGLE_MENU) {
                if let Some(service) = toggle.get("defaultServiceEndpoint") {
                    if service.get("likeEndpoint").is_some() {
                        like_status = service
                            .as_object()
                            .map(parse_like_status);
                    }
                }
            }
        }
    }

    let mut track = JsonDict::new();
    track.insert(
        "videoId".into(),
        data.get("videoId").cloned().unwrap_or(Null),
    );
    track.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
    track.insert(
        "length".into(),
        nav_opt(
            data,
            &[Seg::K("lengthText"), Seg::K("runs"), Seg::I(0), Seg::K("text")],
        )
        .cloned()
        .unwrap_or(Null),
    );
    track.insert(
        "thumbnail".into(),
        nav_opt(data, THUMBNAIL).cloned().unwrap_or(Null),
    );
    track.insert(
        "likeStatus".into(),
        like_status.map(|l| json!(l)).unwrap_or(Null),
    );
    track.insert(
        "videoType".into(),
        nav_opt(data, NAVIGATION_VIDEO_TYPE).cloned().unwrap_or(Null),
    );

    track.insert("inLibrary".into(), Null);
    track.insert("feedbackTokens".into(), Null);
    track.insert("pinnedToListenAgain".into(), Null);
    track.insert("listenAgainFeedbackTokens".into(), Null);
    for (k, v) in parse_song_menu_data(data) {
        track.insert(k, v);
    }

    if let Some(long_byline) = data.get("longBylineText") {
        if let Ok(runs) = nav(long_byline, &[Seg::K("runs")]) {
            for (k, v) in parse_song_runs(runs.as_array().unwrap_or(&vec![]), false) {
                track.insert(k, v);
            }
        }
    }

    track
}

/// Extract `{pageType -> browseId}` from the tabs of the watch next renderer.
pub fn get_tab_browse_ids(watch_next_renderer: &JsonDict) -> std::collections::HashMap<String, String> {
    let mut browse_ids = std::collections::HashMap::new();
    if let Some(tabs) = watch_next_renderer.pointer("/tabs").and_then(|t| t.as_array()) {
        for tab in tabs {
            let tab_renderer = match tab.get("tabRenderer") {
                Some(t) => t,
                None => continue,
            };
            if tab_renderer.get("unselectable").is_some() {
                continue;
            }

            if let Some(browse_endpoint) =
                nav_opt(tab_renderer, &[Seg::K("endpoint"), Seg::K("browseEndpoint")])
            {
                let page_type = nav_opt(browse_endpoint, PAGE_TYPE)
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                if let Some(browse_id) = browse_endpoint.get("browseId").and_then(|v| v.as_str())
                {
                    browse_ids.insert(page_type, browse_id.to_string());
                }
            }
        }
    }
    browse_ids
}
