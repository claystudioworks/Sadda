//! # ytmusicapi
//!
//! Unofficial Rust port of [sigma67/ytmusicapi](https://github.com/sigma67/ytmusicapi).
//!
//! Allows automated interactions with YouTube Music by emulating the YouTube web
//! client's requests to the private InnerTube API. Permits both authenticated and
//! non-authenticated requests.
//!
//! ## Example
//! ```no_run
//! use ytmusicapi::YTMusic;
//!
//! #[tokio::main]
//! async fn main() -> Result<(), Box<dyn std::error::Error>> {
//!     let yt = YTMusic::new()?;
//!     let results = yt.search("Oasis Wonderwall", None, None, 20, false).await?;
//!     println!("{:#}", serde_json::to_string_pretty(&results)?);
//!     Ok(())
//! }
//! ```
//!
//! Like the Python library, all results are returned as dynamic JSON
//! ([`serde_json::Value`]) with the exact same key structure as documented in the
//! Python API, so the upstream documentation remains valid.

pub mod auth;
pub mod constants;
pub mod continuations;
pub mod error;
pub mod helpers;
pub mod mixins;
pub mod navigation;
pub mod parsers;
mod types;
mod ytmusic;

pub use auth::{AuthHeaders, AuthType, OAuthCredentials, OAuthToken};
pub use constants::*;
pub use error::{Error, Result};
pub use mixins::search::{SearchFilter, SearchScope};
pub use mixins::playlists::PlaylistSortOrder;
/// Dynamic JSON value used throughout the crate (same shape as ytmusicapi's output dicts)
pub type Json = serde_json::Value;
pub use types::{as_obj, AsJsonDict, JsonDict, JsonList};
pub use ytmusic::YTMusic;
