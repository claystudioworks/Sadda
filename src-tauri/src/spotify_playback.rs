//! Shared playback status returned by the Spotify and Apple Music commands.
//! Spotify's live status is assembled from the connected librespot session in
//! `commands::spotify::get_spotify_playback_status`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpotifyPlaybackStatus {
    pub available: bool,
    pub mode: String,
    pub reason: String,
    pub needs_premium: bool,
}
