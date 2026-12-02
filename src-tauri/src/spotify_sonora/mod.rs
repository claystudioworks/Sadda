//! Sonora-parity Spotify integration — same mechanism as
//! `sonora/crates/music/src/spotify/*` (v0.41.0).
//!
//! What Sonora does (and this module mirrors):
//! - OAuth 2.0 PKCE against a Spotify client
//!   (client ID supplied by the user via settings or `SPOTIFY_DESKTOP_CLIENT_ID`,
//!   `DEFAULT_REDIRECT_URI http://127.0.0.1:8989/login`).
//!   Never the Web API with a client secret — Sonora rule
//!   (`spotify/auth.rs`, `CLAUDE.md` "Never call the Spotify Web API").
//! - `librespot_core::Session::connect` with stored credentials.
//!   Premium required (`SignInProblem::Premium`).
//! - Everything metadata/radio goes through `session.spclient()`
//!   (librespot `spclient` with `CLIENT_TOKEN`), not the public Web API
//!   (`spotify/client.rs`, `lyrics.rs`).
//! - Playback via `librespot_playback::Player` and a native rodio sink lives in
//!   `spotify_native.rs`; Pathfinder powers personalized Home shelves here.

pub mod auth;
pub mod browse;
pub mod home;
pub mod collection_write;
pub mod library;
pub mod lyrics;
pub mod pb;
pub mod profiles;
pub mod search;
pub mod session;
pub mod wire;
