//! Search result parsing - mirrors `ytmusicapi/parsers/search.py`.

use crate::types::PointerExt;
use crate::types::AsJsonDict;
use crate::navigation::*;
use crate::parsers::utils::{
    get_flex_column_item, get_item_text, nav, parse_id_name, parse_menu_playlists,
};
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::artists::parse_artists_runs;
use super::songs::{parse_song_menu_data, parse_song_runs};

pub const ALL_RESULT_TYPES: [&str; 9] = [
    "album", "artist", "playlist", "song", "video", "station", "profile", "podcast", "episode",
];

fn get_search_result_type(result_type_local: &str, result_types_local: &[&str]) -> Option<String> {
    if result_type_local.is_empty() {
        return None;
    }
    let lower = result_type_local.to_lowercase();
    // default to album since it's labeled with multiple values ('Single', 'EP', etc.)
    // NOTE(sadda patch): the localized `search_result_types` list YouTube
    // returns varies by locale and can be LONGER than ALL_RESULT_TYPES, so a
    // direct index panics ("len is 9 but the index is 10"). Degrade to the
    // default instead of panicking and killing the whole search task.
    Some(match result_types_local.iter().position(|&t| t.to_lowercase() == lower) {
        Some(pos) => ALL_RESULT_TYPES.get(pos).copied().unwrap_or("album").to_string(),
        None => "album".to_string(),
    })
}

/// Parse the top result card of a search.
pub fn parse_top_result(data: &JsonDict, search_result_types: &[&str]) -> JsonDict {
    let subtitle = nav_opt(data, SUBTITLE)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let result_type = get_search_result_type(&subtitle, search_result_types);
    // header element is missing in some edge cases (#799)
    let category = nav_opt(data, CARD_SHELF_TITLE)
        .and_then(|v| v.as_str())
        .unwrap_or("Top result")
        .to_string();
    let mut search_result = JsonDict::new();
    search_result.insert("category".into(), json!(category));
    search_result.insert(
        "resultType".into(),
        result_type.clone().map(|t| json!(t)).unwrap_or(Null),
    );
    let rt = result_type.as_deref().unwrap_or("");

    if rt == "artist" {
        if let Some(subscribers) = nav_opt(data, SUBTITLE2).and_then(|v| v.as_str()) {
            search_result.insert(
                "subscribers".into(),
                json!(subscribers.split(' ').next().unwrap_or_default()),
            );
        }
        if let Ok(runs) = nav(data, &[Seg::K("title"), Seg::K("runs")]) {
            for (k, v) in parse_song_runs(&runs.as_array().cloned().unwrap_or_default(), false) {
                search_result.insert(k, v);
            }
        }
    }

    if ["song", "video", "album"].contains(&rt) {
        insert_nav(&mut search_result, data, &[Seg::K("onTap"), Seg::K("watchEndpoint"), Seg::K("videoId")], "videoId");
        insert_nav(
            &mut search_result,
            data,
            NAVIGATION_VIDEO_TYPE_PARENT,
            "videoType",
        );
        search_result.insert(
            "title".into(),
            nav(data, TITLE_TEXT).cloned().unwrap_or(Null),
        );
        if let Ok(subtitle) = nav(data, &[Seg::K("subtitle"), Seg::K("runs")]) {
            if let Some(runs) = subtitle.as_array().and_then(|r| r.get(2..)) {
                for (k, v) in parse_song_runs(runs, false) {
                    search_result.insert(k, v);
                }
            }
        }
    } else {
        // song/video only onTap handling above; keep parity with python which
        // also sets these keys for song/video/album
    }

    if rt == "album" {
        insert_nav(&mut search_result, data, &[Seg::K("title"), Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("browseEndpoint"), Seg::K("browseId")], "browseId");
        if let Ok(button_command) =
            nav(data, &[Seg::K("buttons"), Seg::I(0), Seg::K("buttonRenderer"), Seg::K("command")])
        {
            search_result.insert(
                "playlistId".into(),
                parse_album_playlistid_if_exists(button_command)
                    .map(|p| json!(p))
                    .unwrap_or(Null),
            );
        }
    }

    if rt == "playlist" {
        search_result.insert(
            "playlistId".into(),
            nav_opt(data, MENU_PLAYLIST_ID).cloned().unwrap_or(Null),
        );
        search_result.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
        if let Ok(subtitle_runs) = nav(data, &[Seg::K("subtitle"), Seg::K("runs")]) {
            if let Some(runs) = subtitle_runs.as_array().and_then(|r| r.get(2..)) {
                search_result.insert("author".into(), json!(parse_artists_runs(runs)));
            }
        }
    }

    if rt == "episode" {
        search_result.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
        insert_nav(
            &mut search_result,
            data,
            &[Seg::K("thumbnailOverlay"), Seg::K("musicItemThumbnailOverlayRenderer"), Seg::K("content"), Seg::K("musicPlayButtonRenderer"), Seg::K("playNavigationEndpoint"), Seg::K("watchEndpoint"), Seg::K("videoId")],
            "videoId",
        );
        insert_nav(
            &mut search_result,
            data,
            &[Seg::K("thumbnailOverlay"), Seg::K("musicItemThumbnailOverlayRenderer"), Seg::K("content"), Seg::K("musicPlayButtonRenderer"), Seg::K("playNavigationEndpoint"), Seg::K("watchEndpointMusicSupportedConfigs"), Seg::K("watchEndpointMusicConfig"), Seg::K("musicVideoType")],
            "videoType",
        );
        if let Ok(subtitle_runs) = nav(data, SUBTITLE_RUNS) {
            if let Some([date_run, _, podcast_run, ..]) =
                subtitle_runs.as_array().and_then(|r| r.get(2..))
            {
                search_result.insert(
                    "date".into(),
                    date_run.get("text").cloned().unwrap_or(Null),
                );
                search_result.insert(
                    "podcast".into(),
                    json!(parse_id_name(Some(podcast_run))),
                );
            }
        }
    }

    search_result.insert("thumbnails".into(), nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null));
    search_result
}

const NAVIGATION_VIDEO_TYPE_PARENT: &[Seg] = &[
    Seg::K("onTap"),
    Seg::K("watchEndpoint"),
    Seg::K("watchEndpointMusicSupportedConfigs"),
    Seg::K("watchEndpointMusicConfig"),
    Seg::K("musicVideoType"),
];

/// the content of the data changes based on whether the user is authenticated or not
pub fn parse_album_playlistid_if_exists(data: &Json) -> Option<String> {
    nav_opt(data, WATCH_PID)
        .or_else(|| nav_opt(data, WATCH_PLAYLIST_ID))
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn insert_nav<R: crate::navigation::NavRoot>(target: &mut JsonDict, root: &R, path: &[Seg], key: &str) {
    target.insert(key.into(), nav_opt(root, path).cloned().unwrap_or(Null));
}

/// Parse a single `musicResponsiveListItemRenderer` search result.
pub fn parse_search_result(data: &JsonDict, mut result_type: Option<&str>, category: Option<&str>) -> JsonDict {
    let default_offset = usize::from(result_type.is_none() || result_type == Some("album")) * 2;
    let mut search_result: JsonDict = JsonDict::new();
    search_result.insert(
        "category".into(),
        category.map(|c| json!(c)).unwrap_or(Null),
    );
    let video_type = nav_opt(
        data,
        &[
            Seg::K("overlay"),
            Seg::K("musicItemThumbnailOverlayRenderer"),
            Seg::K("content"),
            Seg::K("musicPlayButtonRenderer"),
            Seg::K("playNavigationEndpoint"),
            Seg::K("watchEndpointMusicSupportedConfigs"),
            Seg::K("watchEndpointMusicConfig"),
            Seg::K("musicVideoType"),
        ],
    )
    .and_then(|v| v.as_str())
    .map(str::to_string);

    // determine result type based on browseId if there was no category title
    if result_type.is_none() {
        if let Some(browse_id) = nav_opt(data, NAVIGATION_BROWSE_ID).and_then(|v| v.as_str()) {
            let mapping: [(&str, &str); 8] = [
                ("VM", "playlist"),
                ("RD", "playlist"),
                ("VL", "playlist"),
                ("MPLA", "artist"),
                ("MPRE", "album"),
                ("MPSP", "podcast"),
                ("MPED", "episode"),
                ("UC", "artist"),
            ];
            result_type = mapping
                .iter()
                .find(|(prefix, _)| browse_id.starts_with(prefix))
                .map(|(_, t)| *t);
        } else {
            result_type = match video_type.as_deref() {
                Some("MUSIC_VIDEO_TYPE_ATV") => Some("song"),
                Some("MUSIC_VIDEO_TYPE_PODCAST_EPISODE") => Some("episode"),
                _ => Some("video"),
            };
        }
    }

    search_result.insert(
        "resultType".into(),
        result_type.map(|r| json!(r)).unwrap_or(Null),
    );
    let rt = result_type.unwrap_or("");

    if rt != "artist" {
        search_result.insert(
            "title".into(),
            get_item_text(data, Some(0), 0, false).map(|t| json!(t)).unwrap_or(Null),
        );
    }

    match rt {
        "artist" => {
            search_result.insert(
                "artist".into(),
                get_item_text(data, Some(0), 0, false).map(|t| json!(t)).unwrap_or(Null),
            );
            parse_menu_playlists(data, &mut search_result);
        }
        "album" => {
            search_result.insert(
                "type".into(),
                get_item_text(data, Some(1), 0, false).map(|t| json!(t)).unwrap_or(Null),
            );
            let play_navigation = nav_opt(
                data,
                &[
                    Seg::K("overlay"),
                    Seg::K("musicItemThumbnailOverlayRenderer"),
                    Seg::K("content"),
                    Seg::K("musicPlayButtonRenderer"),
                    Seg::K("playNavigationEndpoint"),
                ],
            );
            search_result.insert(
                "playlistId".into(),
                play_navigation
                    .and_then(parse_album_playlistid_if_exists)
                    .map(|p| json!(p))
                    .unwrap_or(Null),
            );
        }
        "playlist" => {
            let flex_item = get_flex_column_item(data, 1);
            let flex_len = flex_item
                .as_ref()
                .and_then(|f| f.pointer("/text/runs").and_then(|r| r.as_array()))
                .map(|r| r.len());
            let has_author = flex_len == Some(default_offset + 3);
            let item_info_text = get_item_text(data, Some(1), default_offset * 2, true)
                .unwrap_or_default()
                .split(' ')
                .map(str::to_string)
                .collect::<Vec<_>>();

            let mut item_count: Json = Null;
            if item_info_text.len() >= 2 && item_info_text[1] == "songs" {
                item_count = json!(item_info_text[0]);
                if item_count.as_str().map(|s| s.chars().all(|c| c.is_ascii_digit())).unwrap_or(false) {
                    item_count = json!(crate::helpers::to_int(item_count.as_str().unwrap()).unwrap_or(0));
                }
            }
            search_result.insert("itemCount".into(), item_count);
            search_result.insert(
                "author".into(),
                if !has_author {
                    Null
                } else {
                    get_item_text(data, Some(1), default_offset, false)
                        .map(|t| json!(t))
                        .unwrap_or(Null)
                },
            );
        }
        "station" => {
            insert_nav(&mut search_result, data, NAVIGATION_VIDEO_ID, "videoId");
            insert_nav(&mut search_result, data, NAVIGATION_PLAYLIST_ID, "playlistId");
        }
        "profile" => {
            search_result.insert(
                "name".into(),
                get_item_text(data, Some(1), 2, true).map(|t| json!(t)).unwrap_or(Null),
            );
        }
        "song" => {
            search_result.insert("album".into(), Null);
            for (k, v) in parse_song_menu_data(data) {
                search_result.insert(k, v);
            }
        }
        "upload" => {
            let browse_id = nav_opt(data, NAVIGATION_BROWSE_ID)
                .and_then(|v| v.as_str())
                .map(str::to_string);
            if browse_id.is_none() {
                // song result
                for i in 0..2 {
                    if let Some(flex) = get_flex_column_item(data, i) {
                        if let Some(runs) = flex.pointer("/text/runs").and_then(|r| r.as_array()) {
                            if i == 0 && !runs.is_empty() {
                                insert_nav(&mut search_result, &runs[0], NAVIGATION_VIDEO_ID, "videoId");
                                insert_nav(&mut search_result, &runs[0], NAVIGATION_PLAYLIST_ID, "playlistId");
                            } else if i == 1 {
                                for (k, v) in parse_song_runs(runs, false) {
                                    search_result.insert(k, v);
                                }
                            }
                        }
                    }
                }
                search_result.insert("resultType".into(), json!("song"));
            } else {
                let browse_id = browse_id.unwrap();
                search_result.insert("browseId".into(), json!(browse_id));
                if browse_id.contains("artist") {
                    search_result.insert("resultType".into(), json!("artist"));
                } else {
                    if let Some(flex_item2) = get_flex_column_item(data, 1) {
                        let runs: Vec<&str> = flex_item2
                            .pointer("/text/runs")
                            .and_then(|r| r.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .enumerate()
                                    .filter(|(i, _)| i % 2 == 0)
                                    .filter_map(|(_, run)| run.get("text").and_then(|t| t.as_str()))
                                    .collect()
                            })
                            .unwrap_or_default();
                        if runs.len() > 1 {
                            search_result.insert("artist".into(), json!(runs[1]));
                        }
                        if runs.len() > 2 {
                            // date may be missing
                            search_result.insert("releaseDate".into(), json!(runs[2]));
                        }
                    }
                    search_result.insert("resultType".into(), json!("album"));
                }
            }
        }
        _ => {}
    }

    if ["song", "video", "episode"].contains(&rt) {
        insert_nav(
            &mut search_result,
            data,
            &[
                Seg::K("overlay"),
                Seg::K("musicItemThumbnailOverlayRenderer"),
                Seg::K("content"),
                Seg::K("musicPlayButtonRenderer"),
                Seg::K("playNavigationEndpoint"),
                Seg::K("watchEndpoint"),
                Seg::K("videoId"),
            ],
            "videoId",
        );
        search_result.insert(
            "videoType".into(),
            video_type.map(|v| json!(v)).unwrap_or(Null),
        );
    }

    if ["song", "video", "album"].contains(&rt) {
        search_result.insert("duration".into(), Null);
        search_result.insert("year".into(), Null);
        let flex_item = get_flex_column_item(data, 1).ok_or(()).ok();
        let mut runs: JsonList = flex_item
            .as_ref()
            .and_then(|f| f.pointer("/text/runs"))
            .and_then(|r| r.as_array())
            .cloned()
            .unwrap_or_default();
        if let Ok(flex_item2) = get_flex_column_item(data, 2).ok_or(()) {
            if let Some(extra) = flex_item2.pointer("/text/runs").and_then(|r| r.as_array()) {
                // first item is a dummy separator
                let mut extended = vec![json!({"text": ""})];
                extended.extend(extra.clone());
                runs.extend(extended);
            }
        }
        for (k, v) in parse_song_runs(&runs, true) {
            search_result.insert(k, v);
        }
    }

    if ["artist", "album", "playlist", "profile", "podcast"].contains(&rt) {
        insert_nav(&mut search_result, data, NAVIGATION_BROWSE_ID, "browseId");
    }

    if ["song", "album"].contains(&rt) {
        search_result.insert(
            "isExplicit".into(),
            json!(nav_opt(data, BADGE_LABEL).is_some()),
        );
    }

    if rt == "episode" {
        let flex_item = get_flex_column_item(data, 1);
        let runs: JsonList = flex_item
            .as_ref()
            .and_then(|f| f.pointer("/text/runs"))
            .and_then(|r| r.as_array())
            .map(|r| r.get(default_offset..).unwrap_or_default().to_vec())
            .unwrap_or_default();
        let has_date = usize::from(runs.len() > 1);
        search_result.insert(
            "live".into(),
            json!(
                nav_opt(data, &[Seg::K("badges"), Seg::I(0), Seg::K("liveBadgeRenderer")]).is_some()
            ),
        );
        if has_date > 0 {
            if let Some(date) = runs.first().and_then(|r| r.get("text")) {
                search_result.insert("date".into(), date.clone());
            }
        }
        search_result.insert(
            "podcast".into(),
            json!(parse_id_name(runs.get(has_date * 2))),
        );
    }

    search_result.insert("thumbnails".into(), nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null));

    search_result
}

/// Parse a list of `musicResponsiveListItemRenderer` search results.
pub fn parse_search_results(results: &JsonList, result_type: Option<&str>, category: Option<&str>) -> JsonList {
    results
        .iter()
        .filter_map(|result| result.get(MRLIR))
        .map(|data| Value::Object(parse_search_result(data.dict(), result_type, category)))
        .collect()
}

/// Get search params for the query string based on filter/scope/ignore_spelling.
pub fn get_search_params(filter: Option<&str>, scope: Option<&str>, ignore_spelling: bool) -> Option<String> {
    const FILTERED_PARAM1: &str = "EgWKAQ";
    let mut params: Option<String> = None;
    let mut param123: Option<String> = None;

    if filter.is_none() && scope.is_none() && !ignore_spelling {
        return None;
    }

    if scope == Some("uploads") {
        params = Some("agIYAw%3D%3D".to_string());
    }

    if scope == Some("library") {
        if let Some(f) = filter {
            let param1 = FILTERED_PARAM1;
            let param2 = get_param2(f)?;
            let param3 = "AWoKEAUQCRADEAoYBA%3D%3D";
            param123 = Some(format!("{param1}{param2}{param3}"));
        } else {
            params = Some("agIYBA%3D%3D".to_string());
        }
    }

    if scope.is_none() {
        if let Some(f) = filter {
            match f {
                "playlists" => {
                    let base = "Eg-KAQwIABAAGAAgACgB";
                    if !ignore_spelling {
                        params = Some(format!("{base}MABqChAEEAMQCRAFEAo%3D"));
                    } else {
                        params = Some(format!("{base}MABCAggBagoQBBADEAkQBRAK"));
                    }
                }
                "featured_playlists" | "community_playlists" => {
                    let param1 = "EgeKAQQoA";
                    let param2 = if f == "featured_playlists" { "Dg" } else { "EA" };
                    let param3 = if !ignore_spelling {
                        "BagwQDhAKEAMQBBAJEAU%3D"
                    } else {
                        "BQgIIAWoMEA4QChADEAQQCRAF"
                    };
                    param123 = Some(format!("{param1}{param2}{param3}"));
                }
                _ => {
                    let param1 = FILTERED_PARAM1;
                    let param2 = get_param2(f)?;
                    let param3 = if !ignore_spelling {
                        "AWoMEA4QChADEAQQCRAF"
                    } else {
                        "AUICCAFqDBAOEAoQAxAEEAkQBQ%3D%3D"
                    };
                    param123 = Some(format!("{param1}{param2}{param3}"));
                }
            }
        } else if ignore_spelling {
            params = Some("EhGKAQ4IARABGAEgASgAOAFAAUICCAE%3D".to_string());
        }
    }

    params.or(param123)
}

fn get_param2(filter: &str) -> Option<&'static str> {
    Some(match filter {
        "songs" => "II",
        "videos" => "IQ",
        "albums" => "IY",
        "artists" => "Ig",
        "playlists" => "Io",
        "profiles" => "JY",
        "podcasts" => "JQ",
        "episodes" => "JI",
        _ => return None,
    })
}

/// Parse search suggestions - mirrors `parse_search_suggestions`.
pub fn parse_search_suggestions(results: &JsonDict, detailed_runs: bool) -> JsonList {
    let raw_suggestions = results
        .get("contents")
        .and_then(|c| c.as_array())
        .and_then(|c| c.first())
        .and_then(|c| c.get("searchSuggestionsSectionRenderer"))
        .and_then(|s| s.get("contents"))
        .and_then(|c| c.as_array());

    let Some(raw_suggestions) = raw_suggestions else {
        return Vec::new();
    };

    let mut suggestions = Vec::new();

    for raw in raw_suggestions {
        let suggestion_content;
        let mut feedback_token: Option<String> = None;
        if let Some(history) = raw.get("historySuggestionRenderer") {
            suggestion_content = history.clone();
            feedback_token = nav_opt(
                history,
                &[Seg::K("serviceEndpoint"), Seg::K("feedbackEndpoint"), Seg::K("feedbackToken")],
            )
            .and_then(|v| v.as_str())
            .map(str::to_string);
        } else if let Some(s) = raw.get("searchSuggestionRenderer") {
            suggestion_content = s.clone();
        } else {
            continue;
        }

        let text = suggestion_content
            .pointer("/navigationEndpoint/searchEndpoint/query")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let runs = suggestion_content
            .pointer("/suggestion/runs")
            .cloned()
            .unwrap_or(Value::Array(vec![]));

        if detailed_runs {
            suggestions.push(json!({
                "text": text,
                "runs": runs,
                "fromHistory": feedback_token.is_some(),
                "feedbackToken": feedback_token.map(|t| json!(t)).unwrap_or(Null),
            }));
        } else {
            suggestions.push(json!(text));
        }
    }

    suggestions
}
