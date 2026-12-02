//! Upload parsing - mirrors `ytmusicapi/parsers/uploads.py`.

use crate::navigation::*;
use crate::types::{JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::songs::{parse_song_album, parse_song_artists};
use super::utils::{get_fixed_column_item, get_item_text, parse_duration};

/// Parse uploaded items (songs) from a list of `musicResponsiveListItemRenderer`
/// results - mirrors `parse_uploaded_items`.
///
/// Each item has the following key structure (identical to the Python library):
///
/// ```json
/// {
///   "entityId": "...",
///   "videoId": "...",
///   "title": "...",
///   "duration": "4:15",
///   "duration_seconds": 255,
///   "artists": [{"name": "...", "id": "..."}],
///   "album": {"name": "...", "id": "..."},
///   "likeStatus": "LIKE",
///   "thumbnails": [...]
/// }
/// ```
pub fn parse_uploaded_items(results: &JsonList) -> JsonList {
    let mut songs = Vec::new();
    for result in results {
        let Some(data) = result.get(MRLIR).and_then(|d| d.as_object()) else {
            continue;
        };
        if !data.contains_key("menu") {
            continue;
        }

        let entity_id = nav_opt(data, MENU_ITEMS)
            .and_then(|items| items.as_array())
            .and_then(|items| items.last())
            .and_then(|last| {
                nav_opt(
                    last,
                    &[
                        Seg::K(MNIR),
                        Seg::K("navigationEndpoint"),
                        Seg::K("confirmDialogEndpoint"),
                        Seg::K("content"),
                        Seg::K("confirmDialogRenderer"),
                        Seg::K("confirmButton"),
                        Seg::K("buttonRenderer"),
                        Seg::K("command"),
                        Seg::K("musicDeletePrivatelyOwnedEntityCommand"),
                        Seg::K("entityId"),
                    ],
                )
            })
            .and_then(|v| v.as_str())
            .map(|s| json!(s))
            .unwrap_or(Null);

        let queue_path: Vec<Seg> = [
            MENU_ITEMS.to_vec(),
            vec![Seg::I(0)],
            MENU_SERVICE.to_vec(),
            QUEUE_VIDEO_ID.to_vec(),
        ]
        .concat();
        let video_id = nav_opt(data, &queue_path)
            .and_then(|v| v.as_str())
            .map(|s| json!(s))
            .unwrap_or(Null);

        let title = get_item_text(data, Some(0), 0, false)
            .map(|t| json!(t))
            .unwrap_or(Null);
        let like = nav_opt(data, MENU_LIKE_STATUS).cloned().unwrap_or(Null);
        let thumbnails = nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null);

        let duration = if data.contains_key("fixedColumns") {
            get_fixed_column_item(data, 0).and_then(|fixed| {
                nav_opt(&fixed, TEXT_RUN_TEXT)
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            })
        } else {
            None
        };

        let mut song = JsonDict::new();
        song.insert("entityId".into(), entity_id);
        song.insert("videoId".into(), video_id);
        song.insert("title".into(), title);
        song.insert(
            "duration".into(),
            duration.clone().map(|d| json!(d)).unwrap_or(Null),
        );
        song.insert(
            "duration_seconds".into(),
            parse_duration(duration.as_deref()).map(|s| json!(s)).unwrap_or(Null),
        );
        song.insert("artists".into(), json!(parse_song_artists(data, Some(1))));
        song.insert(
            "album".into(),
            parse_song_album(data, 2).map(|a| json!(a)).unwrap_or(Null),
        );
        song.insert("likeStatus".into(), like);
        song.insert("thumbnails".into(), thumbnails);
        songs.push(Value::Object(song));
    }
    songs
}