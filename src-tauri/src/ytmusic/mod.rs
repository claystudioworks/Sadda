use crate::models::{
    AlbumPageData, ArtistAlbumItem, ArtistDiscography, ArtistPageData, ArtistShelf,
    ArtistShelfItem, ChartItem,
    ExploreChartsData, PodcastCategory, PodcastEpisode, PodcastShow, PodcastsHomeData, SearchAlbum,
    SearchArtist, SimilarArtistItem, Track,
};
use reqwest::Client;
use serde_json::Value;

/// Direct InnerTube shelf walker + crate searches (no rustypipe).
/// Kept as fallback for `search_youtube_music` (fork → crate → this).

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct YtMusicSearchResult {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u32>,
    pub cover_url: Option<String>,
    pub album: Option<String>,
    /// Linked artists in order: (name, channel id). Empty when the source row
    /// carried no links; then callers fall back to name resolution.
    #[serde(default)]
    pub artist_refs: Vec<(String, String)>,
    /// YT Music album browse id (`MPREb_…`) when the row linked one.
    #[serde(default)]
    pub album_id: Option<String>,
}

impl YtMusicSearchResult {
    /// Copies the linked ids onto an app `Track`.
    pub fn apply_ids(&self, track: &mut Track) {
        apply_link_ids(track, &self.artist_refs, self.album_id.clone());
    }
}

/// Sets `artistId` / `artists` / `artistIds` / `albumId` on a track from
/// linked (name, id) pairs. Leaves the fields alone when nothing is linked.
pub fn apply_link_ids(track: &mut Track, artist_refs: &[(String, String)], album_id: Option<String>) {
    if !artist_refs.is_empty() {
        track.artist_id = artist_refs
            .iter()
            .map(|(_, id)| id)
            .find(|id| !id.is_empty())
            .cloned();
        track.artists = Some(artist_refs.iter().map(|(n, _)| n.clone()).collect());
        track.artist_ids = Some(artist_refs.iter().map(|(_, id)| id.clone()).collect());
    }
    if album_id.as_deref().is_some_and(|id| !id.is_empty()) {
        track.album_id = album_id;
    }
}

pub struct YtMusicEngine;

fn clean_html_title(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_string()
}

/// Case-insensitive fuzzy title equality used by album browse-id resolution
/// (mirrors the legacy three-pass matching).
fn title_matches(candidate: &str, target: &str) -> bool {
    if candidate.is_empty() || target.is_empty() {
        return false;
    }
    let c = candidate.to_lowercase();
    let t = target.to_lowercase();
    c == t || c.contains(&t) || t.contains(&c)
}

// The engine's methods live in per-concern files; they all extend the same
// `YtMusicEngine`, so callers keep using `YtMusicEngine::...` unchanged.
mod album;
mod artist;
mod browse;
mod lyrics;
mod parse;
mod playlist;
mod podcasts;
mod search;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_entities_in_titles_are_decoded() {
        assert_eq!(
            clean_html_title("  Rock &amp; Roll &quot;Live&quot; &lt;3 "),
            "Rock & Roll \"Live\" <3"
        );
    }

    #[test]
    fn title_matching_is_case_insensitive_and_containment_based() {
        assert!(title_matches("Midnight Drive (Deluxe)", "midnight drive"));
        assert!(title_matches("25", "25"));
        assert!(!title_matches("", "25"));
        assert!(!title_matches("Coexist", "Migration"));
    }
}
