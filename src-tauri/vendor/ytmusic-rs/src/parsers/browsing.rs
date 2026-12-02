//! Browsing content parsing - mirrors `ytmusicapi/parsers/browsing.py`.

use crate::types::PointerExt;
use crate::types::AsJsonDict;
use crate::navigation::*;
use crate::types::{Json, JsonDict, JsonList};
use serde_json::{json, Value};
use Value::Null;

use super::artists::parse_artists_runs;
use super::podcasts::{parse_episode, parse_podcast};
use super::search::parse_album_playlistid_if_exists;
use super::songs::parse_song_runs;
use super::utils::{
    get_flex_column_item, get_dot_separator_index, nav, parse_id_name,
};

/// Parse mixed home-page content rows.
pub fn parse_mixed_content(rows: &JsonList) -> JsonList {
    let mut items = Vec::new();
    for row in rows {
        if row.get(DESCRIPTION_SHELF_KEY).is_some() {
            let results = &row[DESCRIPTION_SHELF_KEY];
            let title = nav_opt(results, &[Seg::K("header"), Seg::K("runs"), Seg::I(0), Seg::K("text")])
                .cloned()
                .unwrap_or(Null);
            let contents = nav_opt(results, DESCRIPTION).cloned().unwrap_or(Null);
            items.push(json!({"title": title, "contents": contents}));
        } else {
            let Some(results) = row.as_object().and_then(|o| o.values().next()) else {
                continue;
            };
            if results.get("contents").is_none() {
                continue;
            }
            // some carousel headers only carry a strapline (e.g. "MORE FROM") instead of a title
            let title = nav_opt(results, CAROUSEL_TITLE)
                .or_else(|| nav_opt(results, CAROUSEL_STRAPLINE))
                .cloned()
                .unwrap_or(Null);

            let mut contents = Vec::new();
            for result in results
                .get("contents")
                .and_then(|c| c.as_array())
                .cloned()
                .unwrap_or_default()
            {
                let mut content: Option<Json> = None;
                if let Some(data) = nav_opt(&result, &[Seg::K(MTRIR)]) {
                    let page_type = nav_opt(
                        data,
                        &[
                            Seg::K("title"),
                            Seg::K("runs"),
                            Seg::I(0),
                            Seg::K("navigationEndpoint"),
                            Seg::K("browseEndpoint"),
                            Seg::K("pageType"),
                        ],
                    )
                    .and_then(|v| v.as_str())
                    .map(str::to_string);

                    match page_type.as_deref() {
                        None => {
                            // song or watch_playlist
                            if nav_opt(data, NAVIGATION_WATCH_PLAYLIST_ID).is_some() {
                                content = Some(parse_watch_playlist_browse(data));
                            } else {
                                content = Some(parse_song_mtrir(data));
                            }
                        }
                        Some("MUSIC_PAGE_TYPE_ALBUM") | Some("MUSIC_PAGE_TYPE_AUDIOBOOK") => {
                            content = Some(json!(parse_album_mtrir(data)));
                        }
                        Some("MUSIC_PAGE_TYPE_ARTIST") | Some("MUSIC_PAGE_TYPE_USER_CHANNEL") => {
                            content = Some(parse_related_artist(data));
                        }
                        Some("MUSIC_PAGE_TYPE_PLAYLIST") => {
                            content = Some(json!(parse_playlist_mtrir(data)));
                        }
                        _ => {}
                    }
                } else if let Some(data) = nav_opt(&result, &[Seg::K(MRLIR)]) {
                    content = Some(parse_song_flat(data.dict(), false));
                }
                if let Some(c) = content {
                    contents.push(c);
                }
            }

            items.push(json!({"title": title, "contents": contents}));
        }
    }
    items
}

/// Parse a list of two-row items with the given parser key (`parse_content_list`).
pub fn parse_content_list(results: &JsonList, key: &str) -> JsonList {
    let mut contents = Vec::new();
    for result in results {
        // carousels can mix renderer types - skip anything that isn't expected
        if let Some(data) = result.get(key) {
            match key {
                MTRIR => contents.extend(parse_two_row_item_dispatch(data)),
                _ => {}
            }
        }
    }
    contents
}

/// Dispatch a `musicTwoRowItemRenderer` to its most likely parser based on page type.
pub(crate) fn parse_two_row_item_dispatch(data: &Json) -> Option<Json> {
    let page_type = nav_opt(
        data,
        &[
            Seg::K("title"),
            Seg::K("runs"),
            Seg::I(0),
            Seg::K("navigationEndpoint"),
            Seg::K("browseEndpoint"),
            Seg::K("pageType"),
        ],
    )
    .and_then(|v| v.as_str())
    .map(str::to_string);

    match page_type.as_deref() {
        Some("MUSIC_PAGE_TYPE_ALBUM") | Some("MUSIC_PAGE_TYPE_AUDIOBOOK") => {
            Some(json!(parse_album_mtrir(data)))
        }
        Some("MUSIC_PAGE_TYPE_ARTIST") | Some("MUSIC_PAGE_TYPE_USER_CHANNEL") => {
            Some(parse_related_artist(data))
        }
        Some("MUSIC_PAGE_TYPE_PLAYLIST") => Some(json!(parse_playlist_mtrir(data))),
        _ => {
            if nav_opt(data, NAVIGATION_WATCH_PLAYLIST_ID).is_some() {
                Some(parse_watch_playlist_browse(data))
            } else {
                Some(parse_song_mtrir(data))
            }
        }
    }
}

fn _parse_album_single_subtitle(result: &Json, album: &mut JsonDict) {
    if let Some(type_or_year) = nav_opt(result, SUBTITLE).and_then(|v| v.as_str()) {
        if type_or_year.chars().all(|c| c.is_ascii_digit()) && !type_or_year.is_empty() {
            album.insert("year".into(), json!(type_or_year));
        } else {
            album.insert("type".into(), json!(type_or_year));
            if let Some(year) = nav_opt(result, SUBTITLE2).and_then(|v| v.as_str()) {
                if year.chars().all(|c| c.is_ascii_digit()) && !year.is_empty() {
                    album.insert("year".into(), json!(year));
                }
            }
        }
    }
}

/// Parse an album from a `musicTwoRowItemRenderer`.
pub fn parse_album_mtrir(result: &Json) -> JsonDict {
    let mut artists = Vec::new();
    if let Some(runs) = nav_opt(result, &[Seg::K("subtitle"), Seg::K("runs")]).and_then(|v| v.as_array())
    {
        for run in runs {
            if run.get("navigationEndpoint").is_some() {
                artists.push(json!(parse_id_name(Some(run))));
            }
        }
    }

    let mut album = JsonDict::new();
    album.insert("title".into(), nav(result, TITLE_TEXT).cloned().unwrap_or(Null));
    album.insert("artists".into(), json!(artists));
    album.insert(
        "browseId".into(),
        nav_opt(
            result,
            &[Seg::K("title"), Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("browseEndpoint"), Seg::K("browseId")],
        )
        .cloned()
        .unwrap_or(Null),
    );
    album.insert(
        "audioPlaylistId".into(),
        nav_opt(result, THUMBNAIL_OVERLAY_NAVIGATION)
            .and_then(parse_album_playlistid_if_exists)
            .map(|p| json!(p))
            .unwrap_or(Null),
    );
    album.insert(
        "thumbnails".into(),
        nav_opt(result, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    album.insert(
        "isExplicit".into(),
        json!(nav_opt(result, SUBTITLE_BADGE_LABEL).is_some()),
    );

    _parse_album_single_subtitle(result, &mut album);
    album
}

/// Parse a single/EP from a `musicTwoRowItemRenderer`.
pub fn parse_single(result: &Json) -> JsonDict {
    let mut single = JsonDict::new();
    single.insert("title".into(), nav(result, TITLE_TEXT).cloned().unwrap_or(Null));
    single.insert(
        "browseId".into(),
        nav_opt(
            result,
            &[Seg::K("title"), Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("browseEndpoint"), Seg::K("browseId")],
        )
        .cloned()
        .unwrap_or(Null),
    );
    single.insert(
        "thumbnails".into(),
        nav_opt(result, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    _parse_album_single_subtitle(result, &mut single);
    single
}

/// Parse a song from a `musicTwoRowItemRenderer`.
pub fn parse_song_mtrir(result: &Json) -> Json {
    let mut song = JsonDict::new();
    song.insert("title".into(), nav(result, TITLE_TEXT).cloned().unwrap_or(Null));
    song.insert(
        "videoId".into(),
        nav_opt(result, NAVIGATION_VIDEO_ID).cloned().unwrap_or(Null),
    );
    song.insert(
        "playlistId".into(),
        nav_opt(result, NAVIGATION_PLAYLIST_ID).cloned().unwrap_or(Null),
    );
    song.insert(
        "thumbnails".into(),
        nav_opt(result, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    if let Some(subtitle_runs) = nav_opt(result, SUBTITLE_RUNS) {
        let empty = Vec::new();
        for (k, v) in parse_song_runs(subtitle_runs.as_array().unwrap_or(&empty), true) {
            song.insert(k, v);
        }
    }
    json!(song)
}

/// Parse a flat song from a `musicResponsiveListItemRenderer`.
pub fn parse_song_flat(data: &JsonDict, with_playlist_id: bool) -> Json {
    let num_columns = data
        .get("flexColumns")
        .and_then(|c| c.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let columns: Vec<Option<JsonDict>> =
        (0..num_columns).map(|i| get_flex_column_item(data, i)).collect();

    let mut song = JsonDict::new();
    song.insert(
        "title".into(),
        columns
            .first()
            .and_then(|c| c.as_ref())
            .and_then(|c| nav_opt(c, TEXT_RUN_TEXT))
            .cloned()
            .unwrap_or(Null),
    );
    song.insert(
        "videoId".into(),
        columns
            .first()
            .and_then(|c| c.as_ref())
            .and_then(|c| nav_opt(c, &[Seg::K("text"), Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("watchEndpoint"), Seg::K("videoId")]))
            .cloned()
            .unwrap_or(Null),
    );
    song.insert(
        "videoType".into(),
        nav_opt(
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
        .cloned()
        .unwrap_or(Null),
    );
    song.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAILS).cloned().unwrap_or(Null),
    );
    song.insert(
        "isExplicit".into(),
        json!(nav_opt(data, BADGE_LABEL).is_some()),
    );

    if with_playlist_id {
        song.insert(
            "playlistId".into(),
            nav_opt(
                data,
                &[
                    Seg::K("overlay"),
                    Seg::K("musicItemThumbnailOverlayRenderer"),
                    Seg::K("content"),
                    Seg::K("musicPlayButtonRenderer"),
                    Seg::K("playNavigationEndpoint"),
                    Seg::K("watchEndpoint"),
                    Seg::K("playlistId"),
                ],
            )
            .cloned()
            .unwrap_or(Null),
        );
    }

    if let Some(Some(col1)) = columns.get(1) {
        if let Some(runs) = col1.pointer("/text/runs").and_then(|r| r.as_array()) {
            for (k, v) in parse_song_runs(runs, true) {
                song.insert(k, v);
            }
        }
    }

    if let Some(Some(col2)) = columns.get(2) {
        if col2.pointer("/text/runs/0/navigationEndpoint").is_some() {
            song.insert(
                "album".into(),
                json!({
                    "name": col2.pointer("/text/runs/0/text").cloned().unwrap_or(Null),
                    "id": col2.pointer("/text/runs/0/navigationEndpoint/browseEndpoint/browseId").cloned().unwrap_or(Null),
                }),
            );
        }
    }

    Value::Object(song)
}

/// Parse a video from a `musicTwoRowItemRenderer`.
pub fn parse_video(result: &Json) -> JsonDict {
    let Ok(runs_val) = nav(result, SUBTITLE_RUNS) else {
        return JsonDict::new();
    };
    let runs = runs_val.as_array().cloned().unwrap_or_default();
    let artists_len = get_dot_separator_index(&runs);
    let mut video_id = nav_opt(result, NAVIGATION_VIDEO_ID)
        .and_then(|v| v.as_str())
        .map(str::to_string);
    if video_id.is_none() {
        video_id = result
            .pointer("/menu/menuRenderer/items")
            .and_then(|i| i.as_array())
            .and_then(|items| {
                items.iter().find_map(|entry| {
                    entry
                        .pointer("/menuServiceItemRenderer/serviceEndpoint/queueAddEndpoint/queueTarget/videoId")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                })
            });
    }
    let views = runs
        .last()
        .and_then(|r| r.get("text"))
        .and_then(|t| t.as_str())
        .map(|t| t.split(' ').next().unwrap_or_default().to_string());

    let mut out = JsonDict::new();
    out.insert("title".into(), nav(result, TITLE_TEXT).cloned().unwrap_or(Null));
    out.insert("videoId".into(), video_id.map(|v| json!(v)).unwrap_or(Null));
    out.insert(
        "artists".into(),
        json!(parse_artists_runs(&runs[..artists_len.min(runs.len())])),
    );
    out.insert(
        "playlistId".into(),
        nav_opt(result, NAVIGATION_PLAYLIST_ID).cloned().unwrap_or(Null),
    );
    out.insert(
        "thumbnails".into(),
        nav_opt(result, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    out.insert("views".into(), views.map(|v| json!(v)).unwrap_or(Null));
    out
}

/// Parse a playlist from a `musicTwoRowItemRenderer`.
pub fn parse_playlist_mtrir(data: &Json) -> JsonDict {
    let browse_id = data
        .pointer("/title/runs/0/navigationEndpoint/browseEndpoint/browseId")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let playlist_id = browse_id.strip_prefix("VL").unwrap_or(&browse_id).to_string();

    let menu_items: JsonList = data
        .pointer("/menu/menuRenderer/items")
        .and_then(|m| m.as_array())
        .cloned()
        .unwrap_or_default();

    let owned = menu_items.iter().any(|item| {
        item.pointer("/menuNavigationItemRenderer/navigationEndpoint/playlistEditorEndpoint/playlistId")
            .and_then(|v| v.as_str())
            == Some(playlist_id.as_str())
    });

    let mut playlist = JsonDict::new();
    playlist.insert(
        "title".into(),
        nav_opt(data, TITLE_TEXT).cloned().unwrap_or(Null),
    );
    playlist.insert("playlistId".into(), json!(playlist_id));
    playlist.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    playlist.insert("owned".into(), json!(owned));

    if let Some(subtitle) = data.get("subtitle") {
        if let Some(runs) = subtitle.get("runs").and_then(|r| r.as_array()) {
            let description: String = runs
                .iter()
                .filter_map(|r| r.get("text"))
                .filter_map(|t| t.as_str())
                .collect();
            playlist.insert("description".into(), json!(description));
            if runs.len() == 3 {
                if let Some(count_text) =
                    nav_opt(data, SUBTITLE2).and_then(|v| v.as_str())
                {
                    if count_text.chars().any(|c| c.is_ascii_digit()) && count_text.contains(char::is_numeric) {
                        playlist.insert(
                            "count".into(),
                            json!(count_text.split(' ').next().unwrap_or_default()),
                        );
                        playlist.insert(
                            "author".into(),
                            json!(parse_artists_runs(&runs[..1])),
                        );
                    }
                }
            }
        }
    }

    playlist
}

/// Parse a related artist from a `musicTwoRowItemRenderer`.
pub fn parse_related_artist(data: &Json) -> Json {
    let subscribers = nav_opt(data, SUBTITLE)
        .and_then(|v| v.as_str())
        .map(|s| s.split(' ').next().unwrap_or_default().to_string());

    let mut out = JsonDict::new();
    out.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
    out.insert(
        "browseId".into(),
        nav_opt(
            data,
            &[Seg::K("title"), Seg::K("runs"), Seg::I(0), Seg::K("navigationEndpoint"), Seg::K("browseEndpoint"), Seg::K("browseId")],
        )
        .cloned()
        .unwrap_or(Null),
    );
    out.insert("subscribers".into(), subscribers.map(|s| json!(s)).unwrap_or(Null));
    out.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    Value::Object(out)
}

/// Parse a watch playlist suggestion from a `musicTwoRowItemRenderer`.
pub fn parse_watch_playlist_browse(data: &Json) -> Json {
    let mut out = JsonDict::new();
    out.insert("title".into(), nav(data, TITLE_TEXT).cloned().unwrap_or(Null));
    out.insert(
        "playlistId".into(),
        nav_opt(data, NAVIGATION_WATCH_PLAYLIST_ID).cloned().unwrap_or(Null),
    );
    out.insert(
        "thumbnails".into(),
        nav_opt(data, THUMBNAIL_RENDERER).cloned().unwrap_or(Null),
    );
    Value::Object(out)
}

/// The renderer types a channel-page carousel category is parsed with.
#[derive(Clone, Copy)]
enum ChannelCategory {
    Album,
    Single,
    Video,
    Playlist,
    Related,
    Episode,
    Podcast,
}

/// Parse the section-list contents of a user/channel page into content
/// categories - mirrors `Parser.parse_channel_contents` (English locale).
///
/// Returns a dict keyed by category (`albums`, `singles`, `shows`, `videos`,
/// `playlists`, `related`, `episodes`, `podcasts`); each entry has a `browseId`
/// (+ `params` if the carousel header links to a sub-feed) and a `results` list.
pub fn parse_channel_contents(results: &JsonList) -> JsonDict {
    // title run of a carousel shelf header (the crate's CAROUSEL_TITLE constant
    // includes a trailing `text` segment, so hand-build the run-level path here)
    const SHELF_TITLE_RUN: &[Seg] = &[
        Seg::K("header"),
        Seg::K("musicCarouselShelfBasicHeaderRenderer"),
        Seg::K("title"),
        Seg::K("runs"),
        Seg::I(0),
    ];
    const CATEGORIES: &[(&str, &str, &str, ChannelCategory)] = &[
        ("albums", "albums", MTRIR, ChannelCategory::Album),
        ("singles", "singles & eps", MTRIR, ChannelCategory::Single),
        ("shows", "shows", MTRIR, ChannelCategory::Album),
        ("videos", "videos", MTRIR, ChannelCategory::Video),
        ("playlists", "playlists", MTRIR, ChannelCategory::Playlist),
        ("related", "related", MTRIR, ChannelCategory::Related),
        ("episodes", "episodes", MMRIR, ChannelCategory::Episode),
        ("podcasts", "podcasts", MTRIR, ChannelCategory::Podcast),
    ];

    let mut channel = JsonDict::new();
    for (category, category_local, renderer_key, kind) in CATEGORIES {
        // collect carousel shelves whose header title matches the category
        let shelves: Vec<&Json> = results
            .iter()
            .filter_map(|r| r.get("musicCarouselShelfRenderer"))
            .filter(|carousel| {
                nav_opt(*carousel, SHELF_TITLE_RUN)
                    .and_then(|run| run.get("text"))
                    .and_then(|t| t.as_str())
                    .map(|t| t.to_lowercase())
                    .as_deref()
                    == Some(*category_local)
            })
            .collect();
        if shelves.is_empty() {
            continue;
        }

        let shelf = shelves[0];
        let mut entry = JsonDict::new();
        entry.insert("browseId".into(), Null);
        if let Some(run) = nav_opt(shelf, SHELF_TITLE_RUN) {
            if run.get("navigationEndpoint").is_some() {
                entry.insert(
                    "browseId".into(),
                    nav_opt(run, NAVIGATION_BROWSE_ID).cloned().unwrap_or(Null),
                );
                entry.insert(
                    "params".into(),
                    nav_opt(
                        run,
                        &[
                            Seg::K("navigationEndpoint"),
                            Seg::K("browseEndpoint"),
                            Seg::K("params"),
                        ],
                    )
                    .cloned()
                    .unwrap_or(Null),
                );
            }
        }

        let items = shelf
            .get("contents")
            .and_then(|c| c.as_array())
            .cloned()
            .unwrap_or_default();
        let mut results_list = Vec::new();
        for result in items {
            let Some(data) = result.get(*renderer_key) else {
                continue;
            };
            let parsed = match kind {
                ChannelCategory::Album => json!(parse_album_mtrir(data)),
                ChannelCategory::Single => json!(parse_single(data)),
                ChannelCategory::Video => json!(parse_video(data)),
                ChannelCategory::Playlist => json!(parse_playlist_mtrir(data)),
                ChannelCategory::Related => parse_related_artist(data),
                ChannelCategory::Episode => json!(parse_episode(data.dict())),
                ChannelCategory::Podcast => json!(parse_podcast(data.dict())),
            };
            results_list.push(parsed);
        }
        entry.insert("results".into(), json!(results_list));
        channel.insert((*category).to_string(), json!(entry));
    }
    channel
}


/// Every carousel shelf on an artist/channel page, in page order, keeping
/// YouTube Music's own section title ("Albums", "Singles and EPs",
/// "Featured on", "Playlists by X", "Fans might also like", ...).
///
/// Unlike [`parse_channel_contents`], shelves are not matched by an exact
/// English title (YT Music renamed several, so they were silently dropped);
/// each item says what it is through its browse `pageType` instead.
///
/// Item shape: `{ kind: "album"|"playlist"|"artist"|"video"|"other", title,
/// subtitle, browseId, videoId, playlistId, thumbnails, explicit }`.
pub fn parse_artist_carousels(results: &JsonList) -> Vec<Value> {
    let text_of = |v: Option<&Value>| -> String {
        v.and_then(|t| t.get("runs"))
            .and_then(|r| r.as_array())
            .map(|runs| {
                runs.iter()
                    .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
                    .collect::<String>()
            })
            .unwrap_or_default()
    };

    let mut shelves = Vec::new();
    for r in results {
        let Some(shelf) = r.get("musicCarouselShelfRenderer") else {
            continue;
        };
        let header = shelf.pointer("/header/musicCarouselShelfBasicHeaderRenderer");
        let title = text_of(header.and_then(|h| h.get("title")));
        if title.is_empty() {
            continue;
        }
        let more = header.and_then(|h| h.pointer("/title/runs/0/navigationEndpoint/browseEndpoint"));

        let mut items = Vec::new();
        for c in shelf.get("contents").and_then(|c| c.as_array()).into_iter().flatten() {
            let Some(d) = c.get("musicTwoRowItemRenderer") else {
                continue;
            };
            let browse = d.pointer("/navigationEndpoint/browseEndpoint");
            let page_type = browse
                .and_then(|b| b.pointer("/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType"))
                .and_then(|p| p.as_str())
                .unwrap_or("");
            let video_id = d.pointer("/navigationEndpoint/watchEndpoint/videoId").cloned().unwrap_or(Null);
            let kind = match page_type {
                "MUSIC_PAGE_TYPE_ALBUM" | "MUSIC_PAGE_TYPE_AUDIOBOOK" => "album",
                "MUSIC_PAGE_TYPE_PLAYLIST" => "playlist",
                "MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL" => "artist",
                _ if !video_id.is_null() => "video",
                _ => "other",
            };
            let explicit = d
                .get("subtitleBadges")
                .and_then(|b| b.as_array())
                .map(|badges| {
                    badges.iter().any(|b| {
                        b.pointer("/musicInlineBadgeRenderer/icon/iconType").and_then(|i| i.as_str())
                            == Some("MUSIC_EXPLICIT_BADGE")
                    })
                })
                .unwrap_or(false);
            let playlist_id = d
                .pointer("/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchPlaylistEndpoint/playlistId")
                .or_else(|| d.pointer("/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/playlistId"))
                .cloned()
                .unwrap_or(Null);
            items.push(json!({
                "kind": kind,
                "title": text_of(d.get("title")),
                "subtitle": text_of(d.get("subtitle")),
                "browseId": browse.and_then(|b| b.get("browseId")).cloned().unwrap_or(Null),
                "videoId": video_id,
                "playlistId": playlist_id,
                "thumbnails": d.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails").cloned().unwrap_or(json!([])),
                "explicit": explicit,
            }));
        }
        if items.is_empty() {
            continue;
        }
        shelves.push(json!({
            "title": title,
            "browseId": more.and_then(|m| m.get("browseId")).cloned().unwrap_or(Null),
            "params": more.and_then(|m| m.get("params")).cloned().unwrap_or(Null),
            "items": items,
        }));
    }
    shelves
}

#[cfg(test)]
mod carousel_tests {
    use super::parse_artist_carousels;
    use serde_json::json;

    fn item(title: &str, page_type: &str, id: &str, subtitle: &str) -> serde_json::Value {
        json!({ "musicTwoRowItemRenderer": {
            "title": { "runs": [{ "text": title }] },
            "subtitle": { "runs": [{ "text": subtitle }] },
            "navigationEndpoint": { "browseEndpoint": {
                "browseId": id,
                "browseEndpointContextSupportedConfigs": {
                    "browseEndpointContextMusicConfig": { "pageType": page_type }
                }
            }},
            "thumbnailRenderer": { "musicThumbnailRenderer": { "thumbnail": {
                "thumbnails": [{ "url": "https://lh3.googleusercontent.com/x=w120-h120" }]
            }}},
            "subtitleBadges": [{ "musicInlineBadgeRenderer": { "icon": { "iconType": "MUSIC_EXPLICIT_BADGE" } } }]
        }})
    }

    fn shelf(title: &str, items: Vec<serde_json::Value>) -> serde_json::Value {
        json!({ "musicCarouselShelfRenderer": {
            "header": { "musicCarouselShelfBasicHeaderRenderer": { "title": { "runs": [{ "text": title }] } } },
            "contents": items
        }})
    }

    #[test]
    fn renamed_shelves_are_kept_in_order_with_their_titles() {
        let results = vec![
            shelf("Albums", vec![item("White Pony", "MUSIC_PAGE_TYPE_ALBUM", "MPREb_wp", "2000")]),
            shelf("Featured on", vec![item("Metal Hits", "MUSIC_PAGE_TYPE_PLAYLIST", "VLPLx", "Playlist")]),
            shelf("Fans might also like", vec![item("Snot", "MUSIC_PAGE_TYPE_ARTIST", "UCsnot", "33.2k subscribers")]),
        ];
        let out = parse_artist_carousels(&results);
        let titles: Vec<&str> = out.iter().map(|s| s["title"].as_str().unwrap()).collect();
        assert_eq!(titles, ["Albums", "Featured on", "Fans might also like"]);
        assert_eq!(out[0]["items"][0]["kind"], "album");
        assert_eq!(out[0]["items"][0]["explicit"], true);
        assert_eq!(out[1]["items"][0]["kind"], "playlist");
        assert_eq!(out[2]["items"][0]["kind"], "artist");
        assert_eq!(out[2]["items"][0]["browseId"], "UCsnot");
    }
}
