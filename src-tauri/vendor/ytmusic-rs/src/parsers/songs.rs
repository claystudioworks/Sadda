//! Song parsing - mirrors `ytmusicapi/parsers/songs.py`.

use crate::types::PointerExt;
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::artists::parse_artists_runs;
use super::utils::{
    get_flex_column_item, get_item_text, parse_duration,
};

/// Parse the artists from a flex column at `index`.
pub fn parse_song_artists(data: &JsonDict, index: Option<usize>) -> JsonList {
    let Some(idx) = index else {
        return Vec::new();
    };
    let Some(flex_item) = get_flex_column_item(data, idx) else {
        return Vec::new();
    };
    let runs = flex_item
        .get("text")
        .and_then(|t| t.get("runs"))
        .and_then(|r| r.as_array())
        .cloned()
        .unwrap_or_default();
    parse_artists_runs(&runs)
}

/// Leading views word ("조회수 17억회", "播放次數：4505") or bidi mark (ur), up to the
/// first digit - mirrors the `^\D*?[\s:\uff1a\u200e-\u200f\u202a-\u202e]` regex.
const VIEWS_SEPARATORS: &[char] = &[
    ' ',
    ':',
    '\u{ff1a}',
    '\u{200e}',
    '\u{200f}',
    '\u{202a}',
    '\u{202b}',
    '\u{202c}',
    '\u{202d}',
    '\u{202e}',
];

/// Parse a view-count text like "386M views" into "386M" (locale-dependent input).
pub fn parse_views(text: &str) -> Option<String> {
    let mut s = text;
    let stripped;
    let mut prefixed = false;

    // only for non-latin scripts: "Maroon 5" is indistinguishable from a prefixed count
    if !text.chars().any(|c| c.is_ascii_alphabetic()) {
        // emulate r"^\D*?[sep]": shortest run of non-digits terminated by a separator
        let chars: Vec<char> = s.chars().collect();
        let mut strip_at = None;
        let mut i = 0;
        while i < chars.len() && !chars[i].is_ascii_digit() {
            if VIEWS_SEPARATORS.contains(&chars[i]) {
                strip_at = Some(i + 1);
                break;
            }
            i += 1;
        }
        if let Some(at) = strip_at {
            stripped = chars[at..].iter().collect::<String>();
            s = &stripped;
            prefixed = true;
        }
    }

    if !s.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }

    // a bare ASCII token like "2Pac" is an artist, not a view count with a stripped word
    if !prefixed && s.is_ascii() && !s.contains(' ') {
        return None;
    }

    // note: \xa0 glues number and magnitude ("1,7\xa0Mrd. Aufrufe"); CJK has no separator
    let head: Vec<&str> = s.split(' ').next().unwrap_or("").split('\u{a0}').collect();
    Some(head.iter().take(2).copied().collect::<Vec<_>>().join("\u{a0}"))
}

#[allow(dead_code)]
enum SongRunType {
    Album(JsonDict),
    Artist(JsonDict),
    Duration(String),
    Year(String),
    Views(String),
}

/// The kind of a single song metadata run.
pub enum SongRunKind {
    Album,
    Artist,
    Duration,
    Year,
    Views,
}

/// Classify a single run without its payload - used for column detection.
pub fn parse_song_run(run: &Json) -> SongRunKind {
    match classify_run(run) {
        Some(SongRunType::Album(_)) => SongRunKind::Album,
        Some(SongRunType::Artist(_)) => SongRunKind::Artist,
        Some(SongRunType::Duration(_)) => SongRunKind::Duration,
        Some(SongRunType::Year(_)) => SongRunKind::Year,
        Some(SongRunType::Views(_)) => SongRunKind::Views,
        None => SongRunKind::Artist,
    }
}

fn classify_run(run: &Json) -> Option<SongRunType> {
    let text = run.get("text").and_then(|t| t.as_str())?;

    if run.get("navigationEndpoint").is_some() {
        // artist or album
        let id = nav_opt(run, NAVIGATION_BROWSE_ID)
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let mut item = JsonDict::new();
        item.insert("name".into(), json!(text));
        item.insert(
            "id".into(),
            id.as_deref().map(|v| json!(v)).unwrap_or(Null),
        );

        let is_album = id
            .as_deref()
            .map(|v| v.starts_with("MPRE") || v.contains("release_detail"))
            .unwrap_or(false);
        return if is_album {
            Some(SongRunType::Album(item))
        } else {
            Some(SongRunType::Artist(item))
        };
    }

    // duration like "1:23" or "1:02:03"
    let is_duration = {
        let parts: Vec<&str> = text.split(':').collect();
        parts.len() >= 2
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    };
    if is_duration {
        return Some(SongRunType::Duration(text.to_string()));
    }

    if text.len() == 4 && text.chars().all(|c| c.is_ascii_digit()) {
        return Some(SongRunType::Year(text.to_string()));
    }

    if let Some(views) = parse_views(text) {
        return Some(SongRunType::Views(views));
    }

    // artist without id
    let mut item = JsonDict::new();
    item.insert("name".into(), json!(text));
    item.insert("id".into(), Null);
    Some(SongRunType::Artist(item))
}

/// Parse song metadata runs into `{album?, artists?, views?, duration?,
/// duration_seconds?, year?}` - mirrors `parse_song_runs`.
///
/// `skip_type_spec`: skip the type specifier ("Song", "Single", ...) that may appear
/// before artists ("Song • Eminem").
pub fn parse_song_runs(runs: &[Value], skip_type_spec: bool) -> JsonDict {
    let mut parsed = JsonDict::new();
    let mut runs: Vec<Value> = runs.to_vec();

    // prevent type specifier from being parsed as an artist
    // (the unlinked first run, e.g. "Song • Eminem") — a LINKED first run is a
    // real artist and must never be skipped
    if skip_type_spec && runs.len() > 2 {
        let first_is_type_spec = runs[0].get("navigationEndpoint").is_none()
            && matches!(classify_run(&runs[0]), Some(SongRunType::Artist(_)));
        let is_dot_sep = runs[1] == super::dot_separator_run();
        let third_ok = matches!(
            classify_run(&runs[2]),
            Some(SongRunType::Artist(_))
                | Some(SongRunType::Duration(_))
                | Some(SongRunType::Views(_))
                | Some(SongRunType::Year(_))
        );
        if first_is_type_spec && is_dot_sep && third_ok {
            runs = runs[2..].to_vec();
        }
    }

    for (i, run) in runs.iter().enumerate() {
        if i % 2 == 1 {
            continue; // uneven items are always separators
        }
        match classify_run(run) {
            Some(SongRunType::Album(data)) => {
                parsed.insert("album".into(), json!(data));
            }
            Some(SongRunType::Artist(data)) => {
                let entry = parsed.entry("artists".to_string()).or_insert_with(|| json!([]));
                entry.as_array_mut().unwrap().push(json!(data));
            }
            Some(SongRunType::Views(data)) => {
                parsed.insert("views".into(), json!(data));
            }
            Some(SongRunType::Duration(data)) => {
                parsed.insert("duration".into(), json!(data));
                parsed.insert(
                    "duration_seconds".into(),
                    parse_duration(Some(&data)).map(|s| json!(s)).unwrap_or(Null),
                );
            }
            Some(SongRunType::Year(data)) => {
                parsed.insert("year".into(), json!(data));
            }
            None => {}
        }
    }

    parsed
}

/// Parse the album reference in flex column `index` -> `{name, id?}`.
pub fn parse_song_album(data: &JsonDict, index: usize) -> Option<JsonDict> {
    let flex_item = get_flex_column_item(data, index)?;
    let browse_id = nav_opt(
        flex_item.get("text")?,
        &[Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("browseEndpoint"), Seg::K("browseId")],
    )
    .and_then(|v| v.as_str())
    .map(str::to_string);
    let mut out = JsonDict::new();
    out.insert(
        "name".into(),
        get_item_text(data, Some(index), 0, false)
            .map(|t| json!(t))
            .unwrap_or(Null),
    );
    out.insert("id".into(), browse_id.map(|b| json!(b)).unwrap_or(Null));
    Some(out)
}

/// Data from a song's context menu (inLibrary / pinnedToListenAgain + feedback tokens).
pub fn parse_song_menu_data(data: &JsonDict) -> JsonDict {
    let mut song_data = JsonDict::new();

    let Some(menu_items_val) = data.pointer("/menu/menuRenderer/items") else {
        return song_data;
    };
    for item in menu_items_val.as_array().cloned().unwrap_or_default() {
        let menu_item = item
            .get(TOGGLE_MENU)
            .or_else(|| item.get("menuServiceItemRenderer"))
            .cloned();
        let Some(menu_item) = menu_item else { continue };

        song_data.entry("inLibrary".to_string()).or_insert_with(|| json!(false));
        song_data.entry("pinnedToListenAgain".to_string()).or_insert_with(|| json!(false));

        let current_icon_type = menu_item
            .get("defaultIcon")
            .and_then(|d| d.get("iconType"))
            .or_else(|| menu_item.pointer("/icon/iconType"))
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let is_toggled = menu_item.get("isToggled").and_then(|v| v.as_bool()).unwrap_or(false);

        // YTM signals the current state with isToggled instead of swapping the icons
        match current_icon_type.as_deref() {
            Some("KEEP") => {
                // pin to listen again
                song_data.insert("pinnedToListenAgain".into(), json!(is_toggled));
                insert_token_pair(&mut song_data, &menu_item, "defaultServiceEndpoint", "toggledServiceEndpoint", "listenAgainFeedbackTokens");
            }
            Some("KEEP_OFF") => {
                // unpin from listen again
                song_data.insert("pinnedToListenAgain".into(), json!(true));
                insert_token_pair(&mut song_data, &menu_item, "toggledServiceEndpoint", "defaultServiceEndpoint", "listenAgainFeedbackTokens");
            }
            Some("BOOKMARK_BORDER") => {
                // add to library
                song_data.insert("inLibrary".into(), json!(is_toggled));
                insert_token_pair(&mut song_data, &menu_item, "defaultServiceEndpoint", "toggledServiceEndpoint", "feedbackTokens");
            }
            Some("BOOKMARK") => {
                // remove from library
                song_data.insert("inLibrary".into(), json!(true));
                insert_token_pair(&mut song_data, &menu_item, "toggledServiceEndpoint", "defaultServiceEndpoint", "feedbackTokens");
            }
            Some("REMOVE_FROM_HISTORY") => {
                if let Some(token) = nav_opt(
                    &menu_item,
                    &[Seg::K("serviceEndpoint"), Seg::K("feedbackEndpoint"), Seg::K("feedbackToken")],
                )
                .and_then(|v| v.as_str())
                {
                    song_data.insert("feedbackToken".into(), json!(token));
                }
            }
            _ => {}
        }
    }

    song_data
}

fn feedback_token(menu_item: &Json, endpoint_type: &str) -> Option<String> {
    menu_item
        .get(endpoint_type)?
        .pointer("/feedbackEndpoint/feedbackToken")
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn insert_token_pair(song_data: &mut JsonDict, menu_item: &Json, pin_ep: &str, unpin_ep: &str, key: &str) {
    let mut tokens = JsonDict::new();
    tokens.insert(
        "pin".into(),
        feedback_token(menu_item, pin_ep).map(|t| json!(t)).unwrap_or(Null),
    );
    tokens.insert(
        "unpin".into(),
        feedback_token(menu_item, unpin_ep).map(|t| json!(t)).unwrap_or(Null),
    );
    song_data.insert(key.into(), json!(tokens));
}

/// `"LIKE"` or `"INDIFFERENT"` from a like endpoint service dict.
pub fn parse_like_status(service: &JsonDict) -> String {
    const STATUS: [&str; 2] = ["LIKE", "INDIFFERENT"];
    let status = service
        .pointer("/likeEndpoint/status")
        .and_then(|v| v.as_str())
        .unwrap_or("INDIFFERENT");
    STATUS
        .iter()
        .find(|&&s| s == status)
        .map(|s| s.to_string())
        .unwrap_or_else(|| "INDIFFERENT".to_string())
}
