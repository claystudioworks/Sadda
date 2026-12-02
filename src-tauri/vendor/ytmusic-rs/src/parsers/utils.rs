//! Shared parsing utilities - mirrors `ytmusicapi/parsers/_utils.py`.

use crate::error::Result;
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};

/// Extract shuffle/radio watch ids from the context menu of an item.
pub fn parse_menu_playlists(data: &JsonDict, result: &mut JsonDict) {
    let Some(menu_items) = nav_opt(Value::Object(data.clone()).get("menu").unwrap_or(&Value::Null), MENU_ITEMS)
        .map(|v| v.to_owned())
    else {
        return;
    };
    let menu_items = menu_items.as_array().cloned().unwrap_or_default();
    let watch_menu = find_objects_by_key(&menu_items, MNIR, None);
    for item in &watch_menu {
        let renderer = &item[MNIR];
        let icon = nav_opt(renderer, ICON_TYPE).and_then(|v| v.as_str());
        let watch_key = match icon {
            Some("MUSIC_SHUFFLE") => "shuffleId",
            Some("MIX") => "radioId",
            _ => continue,
        };

        let mut watch_id = nav_opt(
            renderer,
            &[Seg::K("navigationEndpoint"), Seg::K("watchPlaylistEndpoint"), Seg::K("playlistId")],
        )
        .and_then(|v| v.as_str())
        .map(str::to_string);
        if watch_id.is_none() {
            watch_id = nav_opt(
                renderer,
                &[Seg::K("navigationEndpoint"), Seg::K("watchEndpoint"), Seg::K("playlistId")],
            )
            .and_then(|v| v.as_str())
            .map(str::to_string);
        }
        if let Some(id) = watch_id {
            result.insert(watch_key.into(), json!(id));
        }
    }
}

/// Get the inner `musicResponsiveListItemFlexColumnRenderer` at `index`, or `None`.
pub fn get_flex_column_item(item: &JsonDict, index: usize) -> Option<JsonDict> {
    let columns = item.get("flexColumns")?.as_array()?;
    let col = columns.get(index)?;
    let renderer = col.get("musicResponsiveListItemFlexColumnRenderer")?;
    renderer.get("text")?;
    renderer.get("text")?.get("runs")?;
    Some(renderer.as_object().cloned().unwrap())
}

/// Get the inner `musicResponsiveListItemFixedColumnRenderer` at `index`, or `None`.
pub fn get_fixed_column_item(item: &JsonDict, index: usize) -> Option<JsonDict> {
    let columns = item.get("fixedColumns")?.as_array()?;
    let renderer = columns.get(index)?.get("musicResponsiveListItemFixedColumnRenderer")?;
    renderer.get("text")?.get("runs")?;
    Some(renderer.as_object().cloned().unwrap())
}

/// Text of the `run_index`-th run in flex column `index`.
pub fn get_item_text(
    item: &JsonDict,
    index: Option<usize>,
    run_index: usize,
    none_if_absent: bool,
) -> Option<String> {
    let column = get_flex_column_item(item, index?)?;
    let runs = column.get("text")?.get("runs")?.as_array()?;
    if none_if_absent && runs.len() < run_index + 1 {
        return None;
    }
    runs.get(run_index)?.get("text").and_then(|t| t.as_str()).map(str::to_string)
}

/// Index of the dot separator run (` • `) in a run list.
pub fn get_dot_separator_index(runs: &JsonList) -> usize {
    let sep = json!({"text": " • "});
    runs.iter()
        .position(|r| r == &sep)
        .unwrap_or(runs.len())
}

/// Parse a duration string like `"4:19"` / `"1:02:03"` into seconds.
pub fn parse_duration(duration: Option<&str>) -> Option<u64> {
    let duration = duration?;
    if duration.trim().is_empty() {
        return None;
    }
    let parts: Vec<&str> = duration.trim().split(':').collect();
    for p in &parts {
        // reject non-digit parts (e.g. "2,343")
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    let multipliers = [1u64, 60, 3600];
    let mut seconds = 0u64;
    for (mult, part) in multipliers.iter().zip(parts.iter().rev()) {
        seconds += mult * part.parse::<u64>().ok()?;
    }
    Some(seconds)
}

/// `{id, name}` from a sub-run carrying a browse id.
pub fn parse_id_name(sub_run: Option<&Json>) -> JsonDict {
    let mut out = JsonDict::new();
    out.insert(
        "id".into(),
        nav_opt(sub_run.unwrap_or(&Value::Null), NAVIGATION_BROWSE_ID)
            .cloned()
            .unwrap_or(Value::Null),
    );
    out.insert(
        "name".into(),
        nav_opt(sub_run.unwrap_or(&Value::Null), &[Seg::K("text")])
            .cloned()
            .unwrap_or(Value::Null),
    );
    out
}

/// Validate a playlist id by stripping a leading `VL`.
pub fn validate_playlist_id(playlist_id: &str) -> String {
    playlist_id
        .strip_prefix("VL")
        .map(str::to_string)
        .unwrap_or_else(|| playlist_id.to_string())
}

/// Strip HTML tags from a description (YT does not allow HTML).
pub fn html_to_txt(html_text: &str) -> String {
    let mut text = html_text.to_string();
    // simple tag stripper mirroring the regex `<[^>]+>`
    while let Some(start) = text.find('<') {
        match text[start..].find('>') {
            Some(rel_end) => {
                let end = start + rel_end + 1;
                text.replace_range(start..end, "");
            }
            None => break,
        }
    }
    text
}

/// Check a write response for a gating dialog - mirrors `validate_write_response`.
pub fn validate_write_response(response: &Json) -> Result<()> {
    let panel = nav_opt(
        response,
        &[Seg::K("actions"), Seg::I(0), Seg::K("showEngagementPanelEndpoint")],
    );
    let Some(panel) = panel else { return Ok(()) };
    let tag = nav_opt(panel, &[Seg::K("identifier"), Seg::K("tag")])
        .and_then(|v| v.as_str())
        .unwrap_or("");
    Err(crate::error::Error::GatedError(tag.to_string()))
}

// re-export commonly used navigation helpers so parser modules can glob-import
pub use crate::navigation::{
    find_object_by_key, idx, key, nav, nav_opt, BADGE_LABEL, DESCRIPTION, DESCRIPTION_SHELF, FEEDBACK_TOKEN,
    HEADER_DETAIL, ICON_TYPE, MENU_ITEMS, MENU_LIKE_STATUS, MENU_SERVICE, MNIR, MRLIR, MTRIR,
    NAVIGATION_BROWSE_ID, NAVIGATION_PLAYLIST_ID, NAVIGATION_VIDEO_ID, NAVIGATION_VIDEO_TYPE,
    PAGE_TYPE, PLAY_BUTTON, RUN_TEXT, SUBTITLE, SUBTITLE2, SUBTITLE_BADGE_LABEL, SUBTITLE_RUNS,
    TEXT_RUN, TEXT_RUN_TEXT, TEXT_RUNS, THUMBNAIL, THUMBNAIL_CROPPED, THUMBNAIL_RENDERER,
    THUMBNAILS, TITLE, TITLE_TEXT, TOGGLE_MENU, WATCH_PID, WATCH_PLAYLIST_ID,
};
