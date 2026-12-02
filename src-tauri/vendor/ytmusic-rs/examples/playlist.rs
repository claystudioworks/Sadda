//! Playlist example: fetch a public playlist's metadata and tracks.
use ytmusicapi::YTMusic;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let yt = YTMusic::new()?;
    // Public playlist id (e.g. from a share link)
    let playlist_id = "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i";
    let playlist = yt.get_playlist(playlist_id, Some(100), false, 0).await?;
    println!("title: {}", playlist.get("title").unwrap_or(&serde_json::Value::Null));
    println!(
        "track count: {}",
        playlist
            .get("tracks")
            .and_then(|t| t.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
    );
    println!(
        "{}",
        serde_json::to_string_pretty(
            &playlist.get("tracks").cloned().unwrap_or(serde_json::Value::Null)
        )?
    );
    Ok(())
}
