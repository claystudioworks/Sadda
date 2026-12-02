//! Explore / charts mixin - mirrors `ytmusicapi/mixins/explore.py` and
//! `ytmusicapi/mixins/charts.py`.

use crate::error::Result;
use crate::navigation::*;
use crate::parsers::browsing::{parse_album_mtrir, parse_playlist_mtrir, parse_video};
use crate::parsers::explore::{
    parse_chart_artist, parse_chart_episode, parse_chart_playlist, parse_chart_song,
    parse_content_list, parse_trending_item,
};
use crate::types::{AsJsonDict, Json, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};
use Value::Null;

/// Extra playlist carousel some countries return between the video charts and
/// the artists (mirrors `COUNTRY_EXTRA_CATEGORY`).
const COUNTRY_EXTRA_CATEGORY: [(&str, &str); 2] = [("US", "genres"), ("IN", "languages")];

/// `musicImmersiveCarouselShelfRenderer` contents path used by mood categories
const IMMERSIVE_CONTENTS: &[Seg] =
    &[Seg::K("musicImmersiveCarouselShelfRenderer"), Seg::K("contents")];

fn country_extra_category(country: &str) -> Option<&'static str> {
    COUNTRY_EXTRA_CATEGORY
        .iter()
        .find(|(c, _)| *c == country)
        .map(|(_, name)| *name)
}

/// Chart playlists are the only carousel items linking to a `VL` playlist.
fn is_playlist_carousel(contents: &Json) -> bool {
    contents
        .as_array()
        .and_then(|c| c.first())
        .and_then(|first| {
            nav_opt(first, &[&[Seg::K(MTRIR)][..], TITLE, NAVIGATION_BROWSE_ID].concat())
        })
        .and_then(|v| v.as_str())
        .map(|browse_id| browse_id.starts_with("VL"))
        .unwrap_or(false)
}

/// Artist chart items use `musicResponsiveListItemRenderer`.
fn is_artist_carousel(contents: &Json) -> bool {
    contents
        .as_array()
        .and_then(|c| c.first())
        .map(|c| c.get(MRLIR).is_some())
        .unwrap_or(false)
}

impl YTMusic {
    /// Fetch "Moods & Genres" categories from YouTube Music.
    ///
    /// :return: dictionary of sections and categories, e.g.
    ///
    /// ```json
    /// {
    ///   "For you": [{"params": "ggMPOg1uX1ZwN0pHT2NBT1Fk", "title": "1980s"}, ...],
    ///   "Genres":  [{"params": "ggMPOg1uXzVLbmZnaWI4STNs", "title": "Dance & Electronic"}, ...],
    ///   "Moods & moments": [{"params": "ggMPOg1uXzVuc0dnZlhpV3Ba", "title": "Chill"}, ...]
    /// }
    /// ```
    pub async fn get_mood_categories(&self) -> Result<JsonDict> {
        let body = json!({ "browseId": "FEmusic_moods_and_genres" })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
            .as_array()
            .cloned()
            .unwrap_or_default();

        let mut sections = JsonDict::new();
        for section in results {
            let title_path: Vec<Seg> = [
                GRID,
                &[Seg::K("header"), Seg::K("gridHeaderRenderer")][..],
                TITLE_TEXT,
            ]
            .concat();
            let Some(title) = nav_opt(&section, &title_path)
                .and_then(|v| v.as_str())
                .map(str::to_string)
            else {
                continue;
            };

            let mut categories = JsonList::new();
            if let Some(items) = nav_opt(&section, GRID_ITEMS).and_then(|v| v.as_array()) {
                for category in items {
                    categories.push(json!({
                        "title": nav_opt(category, CATEGORY_TITLE).cloned().unwrap_or(Null),
                        "params": nav_opt(category, CATEGORY_PARAMS).cloned().unwrap_or(Null),
                    }));
                }
            }
            sections.insert(title, json!(categories));
        }
        Ok(sections)
    }

    /// Retrieve a list of playlists for a given "Moods & Genres" category.
    ///
    /// :param params: params obtained by [`Self::get_mood_categories`]
    /// :return: list of playlists in the format of the library playlist parser
    pub async fn get_mood_playlists(&self, params: &str) -> Result<JsonList> {
        let body = json!({
            "browseId": "FEmusic_moods_and_genres_category",
            "params": params,
        })
        .as_object()
        .cloned()
        .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
            .as_array()
            .cloned()
            .unwrap_or_default();

        let mut playlists = JsonList::new();
        for section in results {
            let path: Option<&[Seg]> = if section.get("gridRenderer").is_some() {
                Some(GRID_ITEMS)
            } else if section.get("musicCarouselShelfRenderer").is_some() {
                Some(CAROUSEL_CONTENTS)
            } else if section.get("musicImmersiveCarouselShelfRenderer").is_some() {
                Some(IMMERSIVE_CONTENTS)
            } else {
                None
            };
            if let Some(path) = path {
                if let Some(items) = nav_opt(&section, path).and_then(|v| v.as_array()) {
                    playlists.extend(parse_content_list(items, MTRIR, |d| {
                        json!(parse_playlist_mtrir(d))
                    }));
                }
            }
        }
        Ok(playlists)
    }

    /// Get latest explore data from YouTube Music. The Top Songs chart is only
    /// returned when authenticated with a premium account.
    ///
    /// :return: dictionary containing new album releases, top songs (if
    ///   authenticated with a premium account), moods & genres, popular
    ///   episodes, trending tracks and new music videos.
    pub async fn get_explore(&self) -> Result<JsonDict> {
        let body = json!({ "browseId": "FEmusic_explore" })
            .as_object()
            .cloned()
            .unwrap();
        let response = self.send_request("browse", body, "").await?;
        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
            .as_array()
            .cloned()
            .unwrap_or_default();

        let mut explore = JsonDict::new();
        for result in results {
            let browse_id_path: Vec<Seg> = [
                CAROUSEL,
                &[Seg::K("header"), Seg::K("musicCarouselShelfBasicHeaderRenderer")][..],
                TITLE,
                NAVIGATION_BROWSE_ID,
            ]
            .concat();
            let Some(browse_id) = nav_opt(&result, &browse_id_path)
                .and_then(|v| v.as_str())
                .map(str::to_string)
            else {
                continue;
            };

            let contents = nav_opt(&result, CAROUSEL_CONTENTS)
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            match browse_id.as_str() {
                "FEmusic_new_releases_albums" => {
                    explore.insert(
                        "new_releases".into(),
                        json!(parse_content_list(&contents, MTRIR, |d| json!(parse_album_mtrir(
                            d
                        )))),
                    );
                }
                "FEmusic_moods_and_genres" => {
                    let moods_and_genres: JsonList = contents
                        .iter()
                        .map(|genre| {
                            json!({
                                "title": nav_opt(genre, CATEGORY_TITLE).cloned().unwrap_or(Null),
                                "params": nav_opt(genre, CATEGORY_PARAMS).cloned().unwrap_or(Null),
                            })
                        })
                        .collect();
                    explore.insert("moods_and_genres".into(), json!(moods_and_genres));
                }
                "FEmusic_top_non_music_audio_episodes" => {
                    explore.insert(
                        "top_episodes".into(),
                        json!(parse_content_list(&contents, MMRIR, |d| {
                            json!(parse_chart_episode(d.dict()))
                        })),
                    );
                }
                "FEmusic_new_releases_videos" => {
                    explore.insert(
                        "new_videos".into(),
                        json!(parse_content_list(&contents, MTRIR, |d| json!(parse_video(d)))),
                    );
                }
                playlist_id if playlist_id.starts_with("VLPL") => {
                    explore.insert(
                        "top_songs".into(),
                        json!({
                            "playlist": browse_id,
                            "items": parse_content_list(&contents, MRLIR, |d| {
                                parse_chart_song(d.dict())
                            }),
                        }),
                    );
                }
                playlist_id if playlist_id.starts_with("VLOLA") => {
                    explore.insert(
                        "trending".into(),
                        json!({
                            "playlist": browse_id,
                            "items": parse_content_list(&contents, MRLIR, |d| {
                                parse_trending_item(d.dict())
                            }),
                        }),
                    );
                }
                _ => {}
            }
        }
        Ok(explore)
    }

    /// Get latest charts data from YouTube Music: artists and playlists of top
    /// videos. Unauthenticated requests return unranked artists with `rank` and
    /// `trend` set to `None`. US charts have an extra Genres section, IN charts
    /// an extra Languages section.
    ///
    /// :param country: ISO 3166-1 Alpha-2 country code. Pass `""` for Global.
    /// :return: dictionary containing chart video playlists (with separate
    ///   daily/weekly charts if authenticated with a premium account), chart
    ///   genres (US-only, not returned by every response), chart languages
    ///   (IN-only) and chart artists.
    pub async fn get_charts(&self, country: &str) -> Result<JsonDict> {
        let mut body = json!({ "browseId": "FEmusic_charts" })
            .as_object()
            .cloned()
            .unwrap();
        if !country.is_empty() {
            body.insert("formData".into(), json!({ "selectedValues": [country] }));
        }
        let response = self.send_request("browse", body, "").await?;
        let results = nav(&response, &[SINGLE_COLUMN_TAB, SECTION_LIST].concat())?
            .as_array()
            .cloned()
            .unwrap_or_default();

        let mut charts = JsonDict::new();
        let mut countries = JsonDict::new();
        let menu_path: Vec<Seg> = [
            MUSIC_SHELF,
            &[
                Seg::K("subheaders"),
                Seg::I(0),
                Seg::K("musicSideAlignedItemRenderer"),
                Seg::K("startItems"),
                Seg::I(0),
                Seg::K("musicSortFilterButtonRenderer"),
            ][..],
        ]
        .concat();
        countries.insert(
            "selected".into(),
            results
                .first()
                .and_then(|first| nav_opt(first, &menu_path))
                .map(|menu| nav_opt(menu, TITLE).cloned().unwrap_or(Null))
                .unwrap_or(Null),
        );

        // the country selector populates a form mutation with an opaque token
        let options: JsonList = nav_opt(&response, FRAMEWORK_MUTATIONS)
            .and_then(|v| v.as_array())
            .map(|mutations| {
                mutations
                    .iter()
                    .filter_map(|m| {
                        nav_opt(
                            m,
                            &[
                                Seg::K("payload"),
                                Seg::K("musicFormBooleanChoice"),
                                Seg::K("opaqueToken"),
                            ],
                        )
                        .cloned()
                    })
                    .collect()
            })
            .unwrap_or_default();
        countries.insert("options".into(), json!(options));
        charts.insert("countries".into(), json!(countries));

        // carousels carry no machine-readable identity, so recognize them by
        // their contents; anything else (some regions add an album chart) is
        // ignored instead of shifting the categories that come after it
        let carousels: JsonList = results
            .iter()
            .skip(1)
            .filter_map(|section| nav_opt(section, CAROUSEL_CONTENTS).cloned())
            .collect();
        let playlist_carousels: Vec<&Json> = carousels
            .iter()
            .filter(|c| is_playlist_carousel(c))
            .collect();
        let artist_carousels: Vec<&Json> = carousels
            .iter()
            .filter(|c| is_artist_carousel(c))
            .collect();

        let mut playlist_names: Vec<&'static str> = vec!["videos"];
        if let Some(extra) = country_extra_category(country) {
            playlist_names.push(extra);
        }
        // premium sessions get daily and weekly carousels in place of the "videos" one
        if playlist_carousels.len() > playlist_names.len() {
            let mut daily_weekly: Vec<&'static str> = vec!["daily", "weekly"];
            if let Some(extra) = country_extra_category(country) {
                daily_weekly.push(extra);
            }
            playlist_names = daily_weekly;
        }

        // zip leaves trailing names unused: YTM omits categories unpredictably,
        // e.g. "genres" is missing from some US responses
        for (name, contents) in playlist_names.iter().zip(playlist_carousels.iter()) {
            charts.insert(
                (*name).into(),
                json!(parse_content_list(
                    contents.as_array().unwrap_or(&Vec::new()),
                    MTRIR,
                    |d| json!(parse_chart_playlist(d.dict())),
                )),
            );
        }

        if let Some(artist_contents) = artist_carousels.first() {
            charts.insert(
                "artists".into(),
                json!(parse_content_list(
                    artist_contents.as_array().unwrap_or(&Vec::new()),
                    MRLIR,
                    |d| json!(parse_chart_artist(d.dict())),
                )),
            );
        }

        Ok(charts)
    }
}