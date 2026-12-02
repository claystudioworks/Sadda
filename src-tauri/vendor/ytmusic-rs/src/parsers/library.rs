//! Library parsing - mirrors `ytmusicapi/parsers/library.py`.

use crate::types::PointerExt;
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::utils::{get_item_text, parse_menu_playlists};
use crate::navigation::{nav_opt, NavRoot};

/// Parse artists from a library music shelf.
pub fn parse_artists(results: &JsonList, uploaded: bool) -> JsonList {
    let mut artists = Vec::new();
    for result in results {
        let Some(data) = result.get(MRLIR).and_then(|d| d.as_object()) else {
            continue;
        };
        let mut artist = JsonDict::new();
        artist.insert(
            "browseId".into(),
            nav_opt(data, NAVIGATION_BROWSE_ID).cloned().unwrap_or(Null),
        );
        artist.insert(
            "artist".into(),
            get_item_text(data, Some(0), 0, false).map(|t| json!(t)).unwrap_or(Null),
        );
        let page_type = nav_opt(
            data,
            &[
                Seg::K("navigationEndpoint"),
                Seg::K("browseEndpoint"),
                Seg::K("browseEndpointContextSupportedConfigs"),
                Seg::K("browseEndpointContextMusicConfig"),
                Seg::K("pageType"),
            ],
        )
        .and_then(|v| v.as_str());
        match page_type {
            Some("MUSIC_PAGE_TYPE_USER_CHANNEL") => artist.insert("type".into(), json!("channel")),
            Some("MUSIC_PAGE_TYPE_ARTIST") => artist.insert("type".into(), json!("artist")),
            _ => None,
        };
        parse_menu_playlists(data, &mut artist);

        if uploaded {
            let songs = get_item_text(data, Some(1), 0, false)
                .unwrap_or_default()
                .split(' ')
                .next()
                .unwrap_or_default()
                .to_string();
            artist.insert("songs".into(), json!(songs));
        } else if let Some(subtitle) = get_item_text(data, Some(1), 0, false) {
            artist.insert(
                "subscribers".into(),
                json!(subtitle.split(' ').next().unwrap_or_default()),
            );
        }
        artist.insert(
            "thumbnails".into(),
            nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null),
        );
        artists.push(json!(artist));
    }
    artists
}

/// Parse albums from a list of grid/two-row items.
pub fn parse_albums(results: &JsonList) -> JsonList {
    let mut albums = Vec::new();
    for result in results {
        let Some(data) = result.get(MTRIR).and_then(|d| d.as_object()) else {
            continue;
        };
        let mut album = JsonDict::new();
        album.insert(
            "browseId".into(),
            data.pointer("/title/runs/0/navigationEndpoint/browseEndpoint/browseId")
                .cloned()
                .unwrap_or(Null),
        );
        album.insert(
            "playlistId".into(),
            nav_opt(data, MENU_PLAYLIST_ID).cloned().unwrap_or(Null),
        );
        album.insert("title".into(), nav_opt(data, TITLE_TEXT).cloned().unwrap_or(Null));
        album.insert(
            "thumbnails".into(),
            nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
        );

        if let Some(runs) = data.pointer("/subtitle/runs").and_then(|r| r.as_array()) {
            if let Some(subtitle) = runs.first().and_then(|r| r.get("text")) {
                album.insert("type".into(), subtitle.clone());
            }
            if let Some(rest) = runs.get(2..) {
                for (k, v) in super::songs::parse_song_runs(rest, false) {
                    album.insert(k, v);
                }
            }
        }

        albums.push(json!(album));
    }
    albums
}

/// Find library contents (supports old and new response types).
///
/// :param renderer: [`GRID`] or [`MUSIC_SHELF`]
pub fn get_library_contents(response: &JsonDict, renderer: &[Seg]) -> Option<JsonDict> {
    let section = nav_opt(response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat());

    let contents_owned: Option<JsonDict> = if section.is_none() {
        // empty library or uploads; covers non-premium subscribers - no downloads tab
        let num_tabs = response
            .pointer("/contents/singleColumnBrowseResultsRenderer/tabs")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let library_tab: &[Seg] = if num_tabs < 3 { TAB_1_CONTENT } else { TAB_2_CONTENT };
        let path: Vec<Seg> = [SINGLE_COLUMN, library_tab, SECTION_LIST_ITEM, renderer].concat();
        nav_opt(response, &path).and_then(|c| c.as_object().cloned())
    } else {
        let section_list = section.unwrap().as_array().cloned().unwrap_or_default();
        match find_object_by_key_owned(section_list, "itemSectionRenderer") {
            None => {
                let path: Vec<Seg> = [SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, renderer].concat();
                nav_opt(response, &path).and_then(|c| c.as_object().cloned())
            }
            Some(results) => {
                // ITEM_SECTION already navigates into contents[0]
                let path: Vec<Seg> = [ITEM_SECTION, renderer].concat();
                results.navigate(&path).ok().and_then(|c| c.as_object().cloned())
            }
        }
    };

    contents_owned
}

/// Remove the random mix that conditionally appears at the start of library songs.
pub fn pop_songs_random_mix(results: Option<&mut JsonDict>) {
    if let Some(results) = results {
        if let Some(contents) = results
            .get_mut("contents")
            .and_then(|c| c.as_array_mut())
        {
            if contents.len() >= 2 {
                contents.remove(0);
            }
        }
    }
}


/// Owned variant of `find_object_by_key` returning the matching object.
fn find_object_by_key_owned(object_list: JsonList, key_name: &str) -> Option<Json> {
    object_list.into_iter().find(|item| item.get(key_name).is_some())
}
