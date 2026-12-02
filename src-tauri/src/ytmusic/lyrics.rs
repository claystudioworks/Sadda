//! YouTube lyrics lookup.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    /// Fetches official lyrics directly from YouTube Music InnerTube API
    pub async fn fetch_youtube_lyrics(client: &Client, video_id: &str) -> Option<String> {
        let clean_id = video_id.trim_start_matches("yt_");

        // Primary path: ytmusic-rs crate (get_watch_playlist -> lyricsBrowseId -> get_lyrics)
        let mut guard = crate::ytm_client::client().await;
        let lyrics = (async {
            let watch = guard
                .get_watch_playlist(Some(clean_id), None, 1, false, false)
                .await;
            let watch = match watch {
                Ok(w) => w,
                Err(_) => return Ok(None),
            };
            let Some(browse_id) = watch
                .get("lyrics")
                .and_then(|v| v.as_str())
                .map(str::to_string)
            else {
                return Ok(None);
            };
            guard.get_lyrics(&browse_id, false).await
        })
        .await;
        drop(guard);
        if let Ok(lyrics) = lyrics {
            if let Some(lyrics_obj) = lyrics {
                if let Some(text) = lyrics_obj.get("lyrics").and_then(|v| v.as_str()) {
                    if !text.trim().is_empty() {
                        return Some(text.trim().to_string());
                    }
                }
            }
        }

        // Fallback: legacy two-call InnerTube flow (/next + /browse)
        Self::fetch_youtube_lyrics_legacy(client, clean_id).await
    }

    /// Legacy lyrics flow (hand-rolled `/next` + `/browse` calls).
    pub(super) async fn fetch_youtube_lyrics_legacy(
        client: &Client,
        clean_id: &str,
    ) -> Option<String> {
        let next_body = serde_json::json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250715.01.00",
                    "hl": "en",
                    "gl": "US",
                    "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                }
            },
            "videoId": clean_id
        });

        let res = client
            .post("https://music.youtube.com/youtubei/v1/next?key=AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("X-Goog-Api-Key", "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(&next_body)
            .send()
            .await
            .ok()?;

        let json: Value = res.json().await.ok()?;

        let tabs = json.pointer("/contents/singleColumnMusicWatchNextResultsRenderer/tabbedRenderer/watchNextTabbedResultsRenderer/tabs")?;
        let mut lyrics_browse_id: Option<String> = None;
        if let Some(tab_arr) = tabs.as_array() {
            for tab in tab_arr {
                if let Some(browse_id) = tab
                    .pointer("/tabRenderer/endpoint/browseEndpoint/browseId")
                    .and_then(|v| v.as_str())
                {
                    if browse_id.starts_with("MPLYt_") {
                        lyrics_browse_id = Some(browse_id.to_string());
                        break;
                    }
                }
            }
        }

        let browse_id = lyrics_browse_id?;

        let browse_body = serde_json::json!({
            "context": {
                "client": {
                    "clientName": "WEB_REMIX",
                    "clientVersion": "1.20250715.01.00",
                    "hl": "en",
                    "gl": "US",
                    "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                }
            },
            "browseId": browse_id
        });

        let res2 = client
            .post("https://music.youtube.com/youtubei/v1/browse?key=AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("X-Goog-Api-Key", "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(&browse_body)
            .send()
            .await
            .ok()?;

        let json2: Value = res2.json().await.ok()?;

        let runs = json2.pointer("/contents/sectionListRenderer/contents/0/musicDescriptionShelfRenderer/description/runs")?;
        if let Some(run_arr) = runs.as_array() {
            let lyrics_text: String = run_arr
                .iter()
                .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<&str>>()
                .join("");

            if !lyrics_text.trim().is_empty() {
                return Some(lyrics_text);
            }
        }

        None
    }
}
