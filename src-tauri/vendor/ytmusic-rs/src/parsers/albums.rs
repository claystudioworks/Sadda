//! Album header parsing - mirrors `ytmusicapi/parsers/albums.py`.

use crate::helpers::{parse_description_runs, to_int};
use crate::navigation::*;
use crate::types::JsonDict;
use serde_json::{json, Value};
use Value::Null;

use super::artists::parse_artists_runs;
use super::songs::{parse_like_status, parse_song_runs};
use super::utils::{find_object_by_key, nav};

/// Parse the album header from a browse response (2024 responsive header layout).
pub fn parse_album_header_2024(response: &JsonDict) -> JsonDict {
    let header_path: Vec<Seg> = [
        TWO_COLUMN_RENDERER,
        TAB_CONTENT,
        SECTION_LIST_ITEM,
        RESPONSIVE_HEADER,
    ]
    .concat();
    let header = match nav(response, &header_path) {
        Ok(h) => h.to_owned(),
        Err(_) => return JsonDict::new(),
    };
    let header = header.as_object().cloned().unwrap();

    let mut album = JsonDict::new();
    album.insert("title".into(), nav(&header, TITLE_TEXT).cloned().unwrap_or(Null));
    album.insert("type".into(), nav(&header, SUBTITLE).cloned().unwrap_or(Null));
    album.insert("thumbnails".into(), nav_opt(&header, THUMBNAILS).cloned().unwrap_or(Null));
    album.insert(
        "isExplicit".into(),
        json!(nav_opt(&header, SUBTITLE_BADGE_LABEL).is_some()),
    );

    let description = nav_opt(
        &header,
        &[Seg::K("description"), Seg::K("musicDescriptionShelfRenderer"), Seg::K("description"), Seg::K("runs")],
    );
    let (description, description_runs) = parse_description_runs(description);
    album.insert("description".into(), json!(description));
    album.insert("descriptionRuns".into(), json!(description_runs));

    if let Ok(subtitle_runs) = nav(&header, &[Seg::K("subtitle"), Seg::K("runs")]) {
        if let Some(runs) = subtitle_runs.as_array().and_then(|r| r.get(2..)) {
            for (k, v) in parse_song_runs(runs, false) {
                album.insert(k, v);
            }
        }
    }

    // artists come from strapline
    if let Some(strapline_runs) =
        nav_opt(&header, &[Seg::K("straplineTextOne"), Seg::K("runs")]).and_then(|v| v.as_array())
    {
        album.insert("artists".into(), json!(parse_artists_runs(strapline_runs)));
    } else {
        album.insert("artists".into(), Null);
    }

    if let Ok(second_subtitle_runs) = nav(&header, &[Seg::K("secondSubtitle"), Seg::K("runs")]) {
        if let Some(runs) = second_subtitle_runs.as_array() {
            if runs.len() > 1 {
                if let Some(first) = runs.first().and_then(|r| r.get("text")).and_then(|t| t.as_str()) {
                    album.insert("trackCount".into(), to_int(first).map(|c| json!(c)).unwrap_or(Null));
                }
                if let Some(third) = runs.get(2).and_then(|r| r.get("text")) {
                    album.insert("duration".into(), third.clone());
                }
            } else if let Some(first) = runs.first().and_then(|r| r.get("text")) {
                album.insert("duration".into(), first.clone());
            }
        }
    }

    // add to library/uploaded
    let buttons = header
        .get("buttons")
        .and_then(|b| b.as_array())
        .cloned()
        .unwrap_or_default();

    let audio_playlist_id = find_object_by_key(&buttons, "musicPlayButtonRenderer", None, false)
        .and_then(|b| {
            nav_opt(
                &b,
                &[
                    Seg::K("musicPlayButtonRenderer"),
                    Seg::K("playNavigationEndpoint"),
                    Seg::K("watchPlaylistEndpoint"),
                    Seg::K("playlistId"),
                ],
            )
            .or_else(|| {
                nav_opt(
                    &b,
                    &[
                        Seg::K("musicPlayButtonRenderer"),
                        Seg::K("playNavigationEndpoint"),
                        Seg::K("watchEndpoint"),
                        Seg::K("playlistId"),
                    ],
                )
            })
            .and_then(|v| v.as_str())
            .map(str::to_string)
        });
    album.insert(
        "audioPlaylistId".into(),
        audio_playlist_id.map(|p| json!(p)).unwrap_or(Null),
    );

    let mut like_status = "INDIFFERENT".to_string();
    if let Some(service) = find_object_by_key(&buttons, "toggleButtonRenderer", None, false)
        .and_then(|b| nav_opt(&b, &[Seg::K("toggleButtonRenderer"), Seg::K("defaultServiceEndpoint")]).cloned())
    {
        if let Some(obj) = service.as_object() {
            like_status = parse_like_status(obj);
        }
    }
    album.insert("likeStatus".into(), json!(like_status));

    album
}
