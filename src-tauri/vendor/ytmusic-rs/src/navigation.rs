//! Commonly used navigation paths and the [`nav`] helper for accessing nested JSON.
//!
//! Mirrors `ytmusicapi/navigation.py`.

use crate::error::{Error, Result};
use crate::types::{JsonDict, JsonList};
use serde_json::Value;

/// A single step in a navigation path: a dict key or a list index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seg {
    K(&'static str),
    I(usize),
}

/// Shorthand constructor for key segments
pub const fn key(key: &'static str) -> Seg {
    Seg::K(key)
}

/// Shorthand constructor for index segments
pub const fn idx(index: usize) -> Seg {
    Seg::I(index)
}


/// Types that can be navigated into (`serde_json::Value` and object maps).
pub trait NavRoot {
    fn navigate<'a>(&'a self, items: &[Seg]) -> Result<&'a Value>;
}

fn step_opt<'a>(cur: &'a Value, seg: &Seg) -> Option<&'a Value> {
    match seg {
        Seg::K(k) => cur.get(*k),
        Seg::I(idx) => cur.get(*idx),
    }
}

impl NavRoot for Value {
    fn navigate<'a>(&'a self, items: &[Seg]) -> Result<&'a Value> {
        let mut cur = self;
        for seg in items {
            cur = step_opt(cur, seg).ok_or_else(|| {
                Error::Navigation(format!("unable to find segment {seg:?} using path {items:?}"))
            })?;
        }
        Ok(cur)
    }
}

impl NavRoot for JsonDict {
    fn navigate<'a>(&'a self, items: &[Seg]) -> Result<&'a Value> {
        let (first, rest) = items.split_first().ok_or_else(|| {
            Error::Navigation("empty navigation path".into())
        })?;
        let mut cur: &Value = match first {
            Seg::K(k) => self.get(*k),
            Seg::I(idx) => self.get(&idx.to_string()),
        }
        .ok_or_else(|| {
            Error::Navigation(format!("unable to find segment {first:?} using path {items:?}"))
        })?;
        for seg in rest {
            cur = step_opt(cur, seg).ok_or_else(|| {
                Error::Navigation(format!("unable to find segment {seg:?} using path {items:?}"))
            })?;
        }
        Ok(cur)
    }
}

/// Access a nested object in root by item sequence. Errors if any segment is missing.
/// Accepts both `&Value` and `&JsonDict` roots.
pub fn nav<'a, R: NavRoot>(root: &'a R, items: &[Seg]) -> Result<&'a Value> {
    root.navigate(items)
}

/// Like [`nav`], but returns `None` instead of erroring when the path is absent
/// (equivalent to `nav(root, items, none_if_absent=True)`).
pub fn nav_opt<'a, R: NavRoot>(root: &'a R, items: &[Seg]) -> Option<&'a Value> {
    root.navigate(items).ok()
}

// ---------------------------------------------------------------------------
// commonly used navigation paths
// ---------------------------------------------------------------------------

macro_rules! path {
    [] => { &[] as &[Seg] };
    [ $($seg:expr),+ $(,)? ] => { &[$($seg),+] as &[Seg] };
}

pub const CONTENT: &[Seg] = path![key("contents"), idx(0)];
pub const RUN_TEXT: &[Seg] = path![key("runs"), idx(0), key("text")];
pub const TAB_CONTENT: &[Seg] = path![key("tabs"), idx(0), key("tabRenderer"), key("content")];
pub const TAB_1_CONTENT: &[Seg] = path![key("tabs"), idx(1), key("tabRenderer"), key("content")];
pub const TAB_2_CONTENT: &[Seg] = path![key("tabs"), idx(2), key("tabRenderer"), key("content")];
pub const TWO_COLUMN_RENDERER: &[Seg] = path![key("contents"), key("twoColumnBrowseResultsRenderer")];
pub const SINGLE_COLUMN: &[Seg] = path![key("contents"), key("singleColumnBrowseResultsRenderer")];
pub const SINGLE_COLUMN_TAB: &[Seg] =
    path![key("contents"), key("singleColumnBrowseResultsRenderer"), key("tabs"), idx(0), key("tabRenderer"), key("content")];
pub const SECTION: &[Seg] = path![key("sectionListRenderer")];
pub const SECTION_LIST: &[Seg] = path![key("sectionListRenderer"), key("contents")];
pub const SECTION_LIST_ITEM: &[Seg] = path![key("sectionListRenderer"), key("contents"), idx(0)];
pub const RESPONSIVE_HEADER: &[Seg] = path![key("musicResponsiveHeaderRenderer")];
pub const ITEM_SECTION: &[Seg] = path![key("itemSectionRenderer"), key("contents"), idx(0)];
pub const MUSIC_SHELF: &[Seg] = path![key("musicShelfRenderer")];
pub const GRID: &[Seg] = path![key("gridRenderer")];
pub const GRID_ITEMS: &[Seg] = path![key("gridRenderer"), key("items")];
pub const MENU: &[Seg] = path![key("menu"), key("menuRenderer")];
pub const MENU_ITEMS: &[Seg] = path![key("menu"), key("menuRenderer"), key("items")];
pub const MENU_LIKE_STATUS: &[Seg] = path![
    key("menu"),
    key("menuRenderer"),
    key("topLevelButtons"),
    idx(0),
    key("likeButtonRenderer"),
    key("likeStatus")
];
pub const MENU_SERVICE: &[Seg] = path![key("menuServiceItemRenderer"), key("serviceEndpoint")];
pub const TOGGLE_MENU: &str = "toggleMenuServiceItemRenderer";
pub const OVERLAY_RENDERER: &[Seg] = path![
    key("musicItemThumbnailOverlayRenderer"),
    key("content"),
    key("musicPlayButtonRenderer")
];
pub const PLAY_BUTTON: &[Seg] = path![
    key("overlay"),
    key("musicItemThumbnailOverlayRenderer"),
    key("content"),
    key("musicPlayButtonRenderer")
];
pub const NAVIGATION_BROWSE: &[Seg] = path![key("navigationEndpoint"), key("browseEndpoint")];
pub const NAVIGATION_BROWSE_ID: &[Seg] = path![key("navigationEndpoint"), key("browseEndpoint"), key("browseId")];
pub const PAGE_TYPE: &[Seg] = path![
    key("browseEndpointContextSupportedConfigs"),
    key("browseEndpointContextMusicConfig"),
    key("pageType")
];
pub const WATCH_VIDEO_ID: &[Seg] = path![key("watchEndpoint"), key("videoId")];
pub const PLAYLIST_ID_SEG: &[Seg] = path![key("playlistId")];
pub const WATCH_PLAYLIST_ID: &[Seg] = path![key("watchEndpoint"), key("playlistId")];
pub const NAVIGATION_VIDEO_ID: &[Seg] = path![key("navigationEndpoint"), key("watchEndpoint"), key("videoId")];
pub const QUEUE_VIDEO_ID: &[Seg] = path![key("queueAddEndpoint"), key("queueTarget"), key("videoId")];
pub const NAVIGATION_PLAYLIST_ID: &[Seg] =
    path![key("navigationEndpoint"), key("watchEndpoint"), key("playlistId")];
pub const WATCH_PID: &[Seg] = path![key("watchPlaylistEndpoint"), key("playlistId")];
pub const NAVIGATION_WATCH_PLAYLIST_ID: &[Seg] =
    path![key("navigationEndpoint"), key("watchPlaylistEndpoint"), key("playlistId")];
pub const NAVIGATION_VIDEO_TYPE: &[Seg] = path![
    key("watchEndpoint"),
    key("watchEndpointMusicSupportedConfigs"),
    key("watchEndpointMusicConfig"),
    key("musicVideoType")
];
pub const ICON_TYPE: &[Seg] = path![key("icon"), key("iconType")];
pub const TOGGLED_BUTTON: &[Seg] = path![key("toggleButtonRenderer"), key("isToggled")];
pub const TITLE: &[Seg] = path![key("title"), key("runs"), idx(0)];
pub const TITLE_TEXT: &[Seg] = path![key("title"), key("runs"), idx(0), key("text")];
pub const TEXT_RUNS: &[Seg] = path![key("text"), key("runs")];
pub const TEXT_RUN: &[Seg] = path![key("text"), key("runs"), idx(0)];
pub const TEXT_RUN_TEXT: &[Seg] = path![key("text"), key("runs"), idx(0), key("text")];
pub const SUBTITLE: &[Seg] = path![key("subtitle"), key("runs"), idx(0), key("text")];
pub const SUBTITLE_RUNS: &[Seg] = path![key("subtitle"), key("runs")];
pub const SUBTITLE_RUN: &[Seg] = path![key("subtitle"), key("runs"), idx(0)];
pub const SUBTITLE2: &[Seg] = path![key("subtitle"), key("runs"), idx(2), key("text")];
pub const SUBTITLE3: &[Seg] = path![key("subtitle"), key("runs"), idx(4), key("text")];
pub const THUMBNAIL: &[Seg] = path![key("thumbnail"), key("thumbnails")];
pub const THUMBNAILS: &[Seg] = path![
    key("thumbnail"),
    key("musicThumbnailRenderer"),
    key("thumbnail"),
    key("thumbnails")
];
pub const THUMBNAIL_RENDERER: &[Seg] = path![
    key("thumbnailRenderer"),
    key("musicThumbnailRenderer"),
    key("thumbnail"),
    key("thumbnails")
];
pub const THUMBNAIL_OVERLAY_NAVIGATION: &[Seg] = path![
    key("thumbnailOverlay"),
    key("musicItemThumbnailOverlayRenderer"),
    key("content"),
    key("musicPlayButtonRenderer"),
    key("playNavigationEndpoint")
];
pub const THUMBNAIL_CROPPED: &[Seg] = path![
    key("thumbnail"),
    key("croppedSquareThumbnailRenderer"),
    key("thumbnail"),
    key("thumbnails")
];
pub const FEEDBACK_TOKEN: &[Seg] = path![key("feedbackEndpoint"), key("feedbackToken")];
pub const BADGE_PATH: &[Seg] = path![
    idx(0),
    key("musicInlineBadgeRenderer"),
    key("accessibilityData"),
    key("accessibilityData"),
    key("label")
];
pub const BADGE_LABEL: &[Seg] = path![
    key("badges"),
    idx(0),
    key("musicInlineBadgeRenderer"),
    key("accessibilityData"),
    key("accessibilityData"),
    key("label")
];
pub const SUBTITLE_BADGE_LABEL: &[Seg] = path![
    key("subtitleBadges"),
    idx(0),
    key("musicInlineBadgeRenderer"),
    key("accessibilityData"),
    key("accessibilityData"),
    key("label")
];
pub const CATEGORY_TITLE: &[Seg] = path![
    key("musicNavigationButtonRenderer"),
    key("buttonText"),
    key("runs"),
    idx(0)
];
pub const CATEGORY_PARAMS: &[Seg] = path![
    key("musicNavigationButtonRenderer"),
    key("clickCommand"),
    key("browseEndpoint"),
    key("params")
];
/// `musicMultiRowListItemRenderer`
pub const MMRIR: &str = "musicMultiRowListItemRenderer";
/// `musicResponsiveListItemRenderer`
pub const MRLIR: &str = "musicResponsiveListItemRenderer";
/// `musicTwoRowItemRenderer`
pub const MTRIR: &str = "musicTwoRowItemRenderer";
/// `menuNavigationItemRenderer`
pub const MNIR: &str = "menuNavigationItemRenderer";
pub const TASTE_PROFILE_ITEMS: &[Seg] =
    path![key("contents"), key("tastebuilderRenderer"), key("contents")];
pub const TASTE_PROFILE_ARTIST: &[Seg] = path![key("title"), key("runs")];
pub const SECTION_LIST_CONTINUATION: &[Seg] =
    path![key("continuationContents"), key("sectionListContinuation")];
pub const MENU_PLAYLIST_ID: &[Seg] = path![
    key("menu"),
    key("menuRenderer"),
    key("items"),
    idx(0),
    key(MNIR),
    key("navigationEndpoint"),
    key("watchPlaylistEndpoint"),
    key("playlistId")
];
pub const MULTI_SELECT: &str = "musicMultiSelectMenuItemRenderer";
pub const HEADER: &[Seg] = path![key("header")];
pub const HEADER_DETAIL: &[Seg] = path![key("header"), key("musicDetailHeaderRenderer")];
pub const EDITABLE_PLAYLIST_DETAIL_HEADER: &str = "musicEditablePlaylistDetailHeaderRenderer";
pub const HEADER_EDITABLE_DETAIL: &[Seg] =
    path![key("header"), key(EDITABLE_PLAYLIST_DETAIL_HEADER)];
pub const HEADER_SIDE: &[Seg] = path![key("header"), key("musicSideAlignedItemRenderer")];
pub const HEADER_MUSIC_VISUAL: &[Seg] = path![key("header"), key("musicVisualHeaderRenderer")];
pub const DESCRIPTION_SHELF_KEY: &str = "musicDescriptionShelfRenderer";
pub const DESCRIPTION_SHELF: &[Seg] = path![key(DESCRIPTION_SHELF_KEY)];
pub const DESCRIPTION: &[Seg] = path![key("description"), key("runs"), idx(0), key("text")];
pub const DESCRIPTION_RUN_LIST: &[Seg] = path![key("description"), key("runs")];
pub const CAROUSEL: &[Seg] = path![key("musicCarouselShelfRenderer")];
pub const IMMERSIVE_CAROUSEL: &[Seg] = path![key("musicImmersiveCarouselShelfRenderer")];
pub const CAROUSEL_CONTENTS: &[Seg] = path![key("musicCarouselShelfRenderer"), key("contents")];
pub const CAROUSEL_TITLE: &[Seg] = path![
    key("header"),
    key("musicCarouselShelfBasicHeaderRenderer"),
    key("title"),
    key("runs"),
    idx(0),
    key("text")
];
pub const CAROUSEL_STRAPLINE: &[Seg] = path![
    key("header"),
    key("musicCarouselShelfBasicHeaderRenderer"),
    key("strapline"),
    key("runs"),
    idx(0),
    key("text")
];
pub const CARD_SHELF_TITLE: &[Seg] = path![
    key("header"),
    key("musicCardShelfHeaderBasicRenderer"),
    key("title"),
    key("runs"),
    idx(0),
    key("text")
];
pub const FRAMEWORK_MUTATIONS: &[Seg] = path![
    key("frameworkUpdates"),
    key("entityBatchUpdate"),
    key("mutations")
];

/// Find the first object in `object_list` containing `key_name` (optionally nested).
/// Returns the object itself; if `is_key` is true, returns the value of `key_name`.
pub fn find_object_by_key(
    object_list: &JsonList,
    key_name: &str,
    nested: Option<&str>,
    is_key: bool,
) -> Option<Value> {
    for item in object_list {
        let item = match nested {
            Some(n) => item.get(n)?,
            None => item,
        };
        if let Some(obj) = item.as_object() {
            if obj.contains_key(key_name) {
                return Some(if is_key {
                    obj[key_name].clone()
                } else {
                    item.clone()
                });
            }
        }
    }
    None
}

/// Find all objects in `object_list` containing `key_name` (optionally nested).
pub fn find_objects_by_key(object_list: &JsonList, key_name: &str, nested: Option<&str>) -> JsonList {
    let mut objects = Vec::new();
    for item in object_list {
        let item = match nested {
            Some(n) => item.get(n),
            None => Some(item),
        };
        if let Some(item) = item {
            if let Some(obj) = item.as_object() {
                if obj.contains_key(key_name) {
                    objects.push(item.clone());
                }
            }
        }
    }
    objects
}
