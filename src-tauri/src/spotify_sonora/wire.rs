//! Spotify display helpers — port of `sonora/crates/music/src/spotify/wire.rs`
//! display/image subset (no Sonora `models` dependency; Sadda `Track` is
//! built by the caller).

use std::fmt::Write as _;

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub const UNKNOWN: &str = "Unknown";
const IMAGE_CDN: &str = "https://i.scdn.co/image/";
const BLEND: &str = "blend";

/// Spotify image file-id (raw bytes from extended metadata) → CDN URL.
/// Same hex encoding as Sonora `wire::image_url`.
pub fn image_url(file_id: &[u8]) -> Option<String> {
    if file_id.is_empty() {
        return None;
    }
    let hex = file_id.iter().fold(String::new(), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    });
    Some(format!("{IMAGE_CDN}{hex}"))
}

/// True when a playlist4 `ListAttributes.format` marks a Blend.
pub fn is_blend_format<'a>(format: &str, mut keys: impl Iterator<Item = &'a str>) -> bool {
    format.to_ascii_lowercase().contains(BLEND)
        || keys.any(|key| key.to_ascii_lowercase().starts_with(BLEND))
}

pub fn fetchable(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}
