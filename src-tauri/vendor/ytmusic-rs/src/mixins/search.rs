//! Search mixin - mirrors `ytmusicapi/mixins/search.py`.

use crate::types::AsJsonDict;
use crate::continuations::get_continuations;
use crate::error::{Error, Result};
use crate::navigation::*;
use crate::parsers::search::{
    get_search_params, parse_search_results, parse_search_suggestions, parse_top_result,
};
use crate::types::{Json, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::json;

/// The search filter type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchFilter {
    Songs,
    Videos,
    Albums,
    Artists,
    Playlists,
    CommunityPlaylists,
    FeaturedPlaylists,
    Profiles,
    Podcasts,
    Episodes,
}

impl SearchFilter {
    fn as_str(&self) -> &'static str {
        match self {
            SearchFilter::Songs => "songs",
            SearchFilter::Videos => "videos",
            SearchFilter::Albums => "albums",
            SearchFilter::Artists => "artists",
            SearchFilter::Playlists => "playlists",
            SearchFilter::CommunityPlaylists => "community_playlists",
            SearchFilter::FeaturedPlaylists => "featured_playlists",
            SearchFilter::Profiles => "profiles",
            SearchFilter::Podcasts => "podcasts",
            SearchFilter::Episodes => "episodes",
        }
    }

    #[allow(dead_code)]
    fn from_str(s: &str) -> Result<Self> {
        Ok(match s {
            "songs" => SearchFilter::Songs,
            "videos" => SearchFilter::Videos,
            "albums" => SearchFilter::Albums,
            "artists" => SearchFilter::Artists,
            "playlists" => SearchFilter::Playlists,
            "community_playlists" => SearchFilter::CommunityPlaylists,
            "featured_playlists" => SearchFilter::FeaturedPlaylists,
            "profiles" => SearchFilter::Profiles,
            "podcasts" => SearchFilter::Podcasts,
            "episodes" => SearchFilter::Episodes,
            _ => {
                return Err(Error::UserError(
                    "Invalid filter provided. Please use one of the following filters or leave out the parameter: \
                     albums, artists, playlists, community_playlists, featured_playlists, songs, videos, \
                     profiles, podcasts, episodes"
                        .into(),
                ))
            }
        })
    }
}

/// The search scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchScope {
    Library,
    Uploads,
}

impl YTMusic {
    /// Search YouTube Music. Returns results within the provided category.
    ///
    /// Results are JSON in the exact same shape as documented by the Python
    /// ytmusicapi (see the upstream docstring of `YTMusic.search`).
    pub async fn search(
        &self,
        query: &str,
        filter: Option<SearchFilter>,
        scope: Option<SearchScope>,
        limit: usize,
        ignore_spelling: bool,
    ) -> Result<JsonList> {
        let mut body: JsonDict = serde_json::json!({ "query": query })
            .as_object()
            .cloned()
            .unwrap();
        let endpoint = "search";
        let mut search_results: JsonList = Vec::new();

        if scope == Some(SearchScope::Uploads) && filter.is_some() {
            return Err(Error::UserError(
                "No filter can be set when searching uploads. Please unset the filter parameter \
                 when scope is set to uploads."
                    .into(),
            ));
        }
        if scope == Some(SearchScope::Library) {
            if let Some(f) = &filter {
                if matches!(
                    f,
                    SearchFilter::CommunityPlaylists | SearchFilter::FeaturedPlaylists
                ) {
                    return Err(Error::UserError(format!(
                        "{} cannot be set when searching library. Please use one of the following \
                         filters or leave out the parameter: albums, artists, playlists, songs, videos, \
                         profiles, podcasts, episodes",
                        f.as_str()
                    )));
                }
            }
        }

        let params = get_search_params(filter.map(|f| f.as_str()), scope.map(|s| match s {
            SearchScope::Library => "library",
            SearchScope::Uploads => "uploads",
        }), ignore_spelling);
        if let Some(params) = params {
            body.insert("params".into(), json!(params));
        }

        let response = self.send_request(endpoint, body.clone(), "").await?;

        // no results
        let Some(contents) = response.get("contents") else {
            return Ok(search_results);
        };

        let results = if contents.get("tabbedSearchResultsRenderer").is_some() {
            let tab_index = match (scope, filter) {
                (None, None) => 0usize,
                (Some(s), _) => 1 + usize::from(s == SearchScope::Uploads),
                _ => 0,
            };
            nav(
                contents,
                &[
                    Seg::K("tabbedSearchResultsRenderer"),
                    Seg::K("tabs"),
                    Seg::I(tab_index),
                    Seg::K("tabRenderer"),
                    Seg::K("content"),
                ],
            )?
        } else {
            contents
        };

        let section_list = nav(results, SECTION_LIST)?
            .as_array()
            .cloned()
            .unwrap_or_default();

        // no results
        if section_list.len() == 1 && section_list[0].get("itemSectionRenderer").is_some() {
            return Ok(search_results);
        }

        // set filter for parser
        let mut internal_filter: Option<String> = filter.map(|f| f.as_str().to_string());
        if let Some(f) = &internal_filter {
            if f.contains("playlists") {
                internal_filter = Some("playlists".to_string());
            }
        }
        if scope == Some(SearchScope::Uploads) {
            internal_filter = Some("uploads".to_string());
        }

        for res in &section_list {
            let mut category: Option<String> = None;
            let mut shelf_contents: JsonList;

            if res.get("musicCardShelfRenderer").is_some() {
                let card = res.get("musicCardShelfRenderer").unwrap();
                search_results.push(json!(parse_top_result(
                    card.dict(),
                    ALL_RESULT_TYPES_LOCAL
                )));
                shelf_contents = match nav_opt(card, &[Seg::K("contents")]).and_then(|c| c.as_array())
                {
                    Some(c) => c.clone(),
                    None => continue,
                };
                // if "more from youtube" is present, remove it - it's not parseable
                if shelf_contents.first().map(|c| c.get("messageRenderer").is_some()) == Some(true) {
                    category = shelf_contents
                        .remove(0)
                        .pointer("/messageRenderer/text/runs/0/text")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                }
            } else if res.get("musicShelfRenderer").is_some() {
                let shelf = res.get("musicShelfRenderer").unwrap();
                shelf_contents = shelf
                    .get("contents")
                    .and_then(|c| c.as_array())
                    .cloned()
                    .unwrap_or_default();
                category = nav_opt(shelf, &[Seg::K("title"), Seg::K("runs"), Seg::I(0), Seg::K("text")])
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            } else if res.get("itemSectionRenderer").is_some() {
                shelf_contents = res
                    .pointer("/itemSectionRenderer/contents")
                    .and_then(|c| c.as_array())
                    .cloned()
                    .unwrap_or_default();
                if shelf_contents
                    .first()
                    .map(|c| c.get(MRLIR).is_none())
                    .unwrap_or(true)
                {
                    continue;
                }
            } else {
                continue;
            }

            // if we know the filter it's easy to set the result type; uploads is modeled as a
            // filter (historical reasons), so take care to not set the result type for that scope
            let mut result_type: Option<String> = None;
            if internal_filter.is_some() && scope != Some(SearchScope::Uploads) {
                let known = internal_filter.as_deref().unwrap_or("");
                // YTM sometimes pads results with a differently-categorized shelf - skip it
                if let Some(cat) = &category {
                    let singular = known.strip_suffix('s').unwrap_or(known);
                    if !cat.to_lowercase().contains(singular) && known != "playlists" {
                        continue;
                    }
                }
                result_type = Some(known.strip_suffix('s').unwrap_or(known).to_lowercase());
            } else if scope == Some(SearchScope::Uploads) {
                result_type = Some("upload".to_string());
            }

            search_results.extend(parse_search_results(
                &shelf_contents,
                result_type.as_deref().or(if scope == Some(SearchScope::Uploads) { None } else { internal_filter.as_deref() }),
                category.as_deref(),
            ));

            // if a filter is set, there are continuations
            if res.get("musicShelfRenderer").is_some() && filter.is_some() {
                let shelf = res.get("musicShelfRenderer").unwrap().dict().clone();
                let rt = result_type.clone();
                let cat = category.clone();
                let remaining = limit.saturating_sub(search_results.len());
                search_results.extend(get_continuations(
                    &shelf,
                    "musicShelfContinuation",
                    Some(remaining),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    move |contents: &JsonList| {
                        parse_search_results(contents, rt.as_deref(), cat.as_deref())
                    },
                ).await?);
            }
        }

        Ok(search_results)
    }
}

// local alias so top-result parsing uses the localized-independent type list
const ALL_RESULT_TYPES_LOCAL: &[&str] = &[
    "Album", "Single", "EP", "Artist", "Playlist", "Song", "Video", "Station", "Profile",
    "Podcast", "Episode",
];

impl YTMusic {
    /// Get search suggestions.
    ///
    /// :param detailed_runs: return detailed runs with bold info and feedback tokens.
    pub async fn get_search_suggestions(&self, query: &str, detailed_runs: bool) -> Result<JsonList> {
        let body = json!({ "input": query }).as_object().cloned().unwrap();
        let endpoint = "music/get_search_suggestions";
        let response = self.send_request(endpoint, body, "").await?;
        Ok(parse_search_suggestions(response.dict(), detailed_runs))
    }

    /// Remove search suggestions from the user's search history.
    ///
    /// :param suggestions: obtained from [`Self::get_search_suggestions`] with `detailed_runs=true`.
    /// :param indices: indices of the suggestions to remove; default: all.
    pub async fn remove_search_suggestions(
        &self,
        suggestions: &JsonList,
        indices: Option<Vec<usize>>,
    ) -> Result<bool> {
        let any_from_history = suggestions.iter().any(|run| {
            run.get("fromHistory").and_then(|v| v.as_bool()).unwrap_or(false)
        });
        if !any_from_history {
            return Err(Error::UserError(
                "No search result from history provided. Please run get_search_suggestions first to \
                 retrieve suggestions. Ensure that you have searched a similar term before."
                    .into(),
            ));
        }

        let indices = indices.unwrap_or_else(|| (0..suggestions.len()).collect());
        if indices.iter().any(|&i| i >= suggestions.len()) {
            return Err(Error::UserError(
                "Index out of range. Index must be smaller than the length of suggestions".into(),
            ));
        }

        let feedback_tokens: Vec<Json> = indices
            .iter()
            .filter_map(|&i| suggestions.get(i).and_then(|s| s.get("feedbackToken")).cloned())
            .filter(|t| !t.is_null())
            .collect();
        if feedback_tokens.is_empty() {
            return Ok(false);
        }

        let body = json!({ "feedbackTokens": feedback_tokens }).as_object().cloned().unwrap();
        let response = self.send_request("feedback", body, "").await?;
        Ok(nav_opt(
            &response,
            &[Seg::K("feedbackResponses"), Seg::I(0), Seg::K("isProcessed")],
        )
        .and_then(|v| v.as_bool())
        .unwrap_or(false))
    }
}
