//! Spotify syllable lyrics via spclient — port of Sonora
//! `spotify/lyrics.rs` (`color-lyrics/v2/track`, per-syllable start/end;
//! UNSYNCED → plain; `♪` lines dropped). Adapted to Sadda's `LyricsResult`.

use anyhow::{Context as _, Result};
use bytes::Bytes;
use http::{header, Method, Request};
use librespot_core::{spclient::CLIENT_TOKEN, Session};
use serde::Deserialize;

use crate::models::{LyricLine, LyricWord, LyricsResult};

const ENDPOINT: &str = "https://spclient.wg.spotify.com/color-lyrics/v2/track";
const APP_PLATFORM: &str = "WebPlayer";

#[derive(Deserialize)]
struct Answer {
    lyrics: Option<Sheet>,
}

#[derive(Deserialize)]
struct Sheet {
    #[serde(default, rename = "syncType")]
    sync: String,
    #[serde(default)]
    lines: Vec<Verse>,
}

#[derive(Deserialize)]
struct Verse {
    #[serde(default, rename = "startTimeMs")]
    start: String,
    #[serde(default, rename = "endTimeMs")]
    end: String,
    #[serde(default)]
    words: String,
    #[serde(default)]
    syllables: Vec<Syllable>,
}

#[derive(Deserialize)]
struct Syllable {
    #[serde(default, rename = "startTimeMs")]
    start: String,
    #[serde(default, rename = "endTimeMs")]
    end: String,
    #[serde(default)]
    text: String,
}

fn ms(s: &str) -> f64 {
    s.parse::<f64>().unwrap_or(0.0) / 1000.0
}

pub async fn fetch_lyrics(session: &Session, track_id: &str) -> Result<Option<LyricsResult>> {
    let clean = track_id
        .trim_start_matches("sp_")
        .trim_start_matches("spotify:track:");
    let token = session
        .login5()
        .auth_token()
        .await
        .context("cannot obtain Spotify access token")?;
    let client_token = session
        .spclient()
        .client_token()
        .await
        .context("cannot obtain Spotify client token")?;
    let request = Request::builder()
        .method(Method::GET)
        .uri(format!(
            "{ENDPOINT}/{clean}?format=json&vocalRemoval=false&market=from_token"
        ))
        .header(header::ACCEPT, "application/json")
        .header("app-platform", APP_PLATFORM)
        .header(
            header::AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        )
        .header(CLIENT_TOKEN, client_token)
        .body(Bytes::new())
        .context("cannot build the Spotify lyrics request")?;
    let body = match session.http_client().request_body(request).await {
        Ok(body) => body,
        Err(error) => {
            log::debug!("spotify_sonora::lyrics: none for {clean}: {error}");
            return Ok(None);
        }
    };
    let answer: Answer =
        serde_json::from_slice(&body).context("cannot decode the Spotify lyrics response")?;
    let Some(sheet) = answer.lyrics else {
        return Ok(None);
    };
    if sheet.sync.eq_ignore_ascii_case("UNSYNCED") {
        let plain = sheet
            .lines
            .iter()
            .map(|l| l.words.clone())
            .filter(|w| !w.trim().is_empty() && w.trim() != "♪")
            .collect::<Vec<_>>()
            .join("\n");
        if plain.is_empty() {
            return Ok(None);
        }
        return Ok(Some(LyricsResult {
            plain_lyrics: Some(plain),
            synced_lyrics: None,
            source: "spotify".to_string(),
            instrumental: false,
            writers: Vec::new(),
        }));
    }
    let mut synced: Vec<LyricLine> = Vec::new();
    for verse in sheet.lines {
        let text = verse.words.trim();
        if text.is_empty() || text == "♪" {
            continue;
        }
        let start_s = ms(&verse.start);
        let end_s = ms(&verse.end);
        let words = verse
            .syllables
            .iter()
            .filter(|s| !s.text.is_empty())
            .map(|s| LyricWord {
                start: ms(&s.start),
                end: ms(&s.end),
                text: s.text.clone(),
            })
            .collect::<Vec<_>>();
        synced.push(LyricLine {
            time: start_s,
            text: text.to_string(),
            words,
            end: if end_s > start_s { Some(end_s) } else { None },
            secondary: None,
        });
    }
    if synced.is_empty() {
        return Ok(None);
    }
    Ok(Some(LyricsResult {
        plain_lyrics: None,
        synced_lyrics: Some(synced),
        source: "spotify".to_string(),
        instrumental: false,
        writers: Vec::new(),
    }))
}
