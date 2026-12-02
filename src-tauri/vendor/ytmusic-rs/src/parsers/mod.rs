//! Response parsing - mirrors `ytmusicapi/parsers/`.

pub mod albums;
pub mod artists;
pub mod browsing;
pub mod explore;
pub mod library;
pub mod playlists;
pub mod podcasts;
pub mod search;
pub mod songs;
pub mod uploads;
pub mod utils;
pub mod watch;

/// `{"text": " • "}` - separator run used between song metadata
pub fn dot_separator_run() -> crate::types::Json {
    serde_json::json!({ "text": " • " })
}
