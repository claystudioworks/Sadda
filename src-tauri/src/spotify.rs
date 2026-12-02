use crate::models::{SpotifyPlaylistResult, Track};
use base64::Engine;
use reqwest::Client;
use serde::Deserialize;

/// Client-credentials token cache (api.spotify.com tokens live 1h).
struct ApiTokenEntry {
    token: String,
    fetched_at: std::time::Instant,
}
const SPOTIFY_API_TOKEN_TTL: std::time::Duration = std::time::Duration::from_secs(55 * 60);
static SPOTIFY_API_TOKEN_CACHE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, ApiTokenEntry>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyTokenResponse {
    pub access_token: String,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyTrackItem {
    pub id: Option<String>,
    pub name: String,
    pub artists: Vec<SpotifyArtist>,
    pub album: Option<SpotifyAlbum>,
    pub duration_ms: u64,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyArtist {
    pub name: String,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyAlbum {
    pub name: String,
    pub images: Vec<SpotifyImage>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyImage {
    pub url: String,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyPlaylistItem {
    pub added_at: Option<String>,
    pub track: Option<SpotifyTrackItem>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
struct SpotifyPlaylistResponse {
    pub items: Vec<SpotifyPlaylistItem>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyFullPlaylistResponse {
    pub name: String,
    pub description: Option<String>,
    pub images: Vec<SpotifyImage>,
    pub tracks: SpotifyPlaylistTracksContainer,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyPlaylistTracksContainer {
    pub items: Vec<SpotifyPlaylistItem>,
    pub next: Option<String>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyAlbumResponse {
    pub name: String,
    pub artists: Vec<SpotifyArtist>,
    pub images: Vec<SpotifyImage>,
    pub tracks: SpotifyAlbumTracksResult,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyAlbumTracksResult {
    pub items: Vec<SpotifyAlbumTrackItem>,
    pub next: Option<String>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyAlbumTrackItem {
    pub id: Option<String>,
    pub name: String,
    pub artists: Vec<SpotifyArtist>,
    pub duration_ms: u64,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifySearchResponse {
    pub tracks: Option<SpotifyTracksResult>,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(default)]
struct SpotifyTracksResult {
    pub items: Vec<SpotifyTrackItem>,
}

pub fn clean_description(input: Option<String>) -> Option<String> {
    let s = input?;
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut cleaned = String::new();
    let mut in_tag = false;
    for c in trimmed.chars() {
        if c == '<' {
            in_tag = true;
        } else if c == '>' {
            in_tag = false;
        } else if !in_tag {
            cleaned.push(c);
        }
    }
    let unescaped = cleaned
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    let final_s = unescaped.trim().to_string();
    if final_s.is_empty() {
        None
    } else {
        Some(final_s)
    }
}

pub struct SpotifyService;

impl SpotifyService {
    pub async fn get_access_token(
        client: &Client,
        client_id: &str,
        client_secret: &str,
    ) -> Result<String, String> {
        // No credentials (the default since they stopped being compiled in):
        // Spotify always refuses an empty Basic auth, so don't ask. Callers
        // fall back to the anonymous / embed paths.
        if client_id.trim().is_empty() || client_secret.trim().is_empty() {
            return Err("no Spotify client credentials configured".to_string());
        }
        // Fast path: fresh cached token for these exact credentials (tokens
        // live 1h; refresh at 55min). Stops every search hammering accounts.
        if !client_id.trim().is_empty() {
            if let Ok(guard) = SPOTIFY_API_TOKEN_CACHE.lock() {
                if let Some(entry) = guard.get(client_id) {
                    if entry.fetched_at.elapsed() < SPOTIFY_API_TOKEN_TTL {
                        return Ok(entry.token.clone());
                    }
                }
            }
        }
        let token = Self::fetch_access_token_inner(client, client_id, client_secret).await?;
        if !client_id.trim().is_empty() {
            if let Ok(mut guard) = SPOTIFY_API_TOKEN_CACHE.lock() {
                guard.insert(
                    client_id.to_string(),
                    ApiTokenEntry {
                        token: token.clone(),
                        fetched_at: std::time::Instant::now(),
                    },
                );
            }
        }
        Ok(token)
    }

    async fn fetch_access_token_inner(
        client: &Client,
        client_id: &str,
        client_secret: &str,
    ) -> Result<String, String> {
        let auth_str = format!("{}:{}", client_id, client_secret);
        let encoded_auth = base64::engine::general_purpose::STANDARD.encode(auth_str.as_bytes());

        let res = client
            .post("https://accounts.spotify.com/api/token")
            .header("Authorization", format!("Basic {}", encoded_auth))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body("grant_type=client_credentials")
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !res.status().is_success() {
            let err_text = res.text().await.unwrap_or_default();
            return Err(format!(
                "Spotify token request failed with status: {}",
                err_text
            ));
        }

        let token_data = res
            .json::<SpotifyTokenResponse>()
            .await
            .map_err(|e| e.to_string())?;

        Ok(token_data.access_token)
    }

    pub async fn search_tracks(
        client: &Client,
        token: &str,
        query: &str,
    ) -> Result<Vec<Track>, String> {
        let url = format!(
            "https://api.spotify.com/v1/search?q={}&type=track&limit=50",
            urlencoding::encode(query)
        );

        let res = client
            .get(&url)
            .header("Authorization", format!("Bearer {}", token))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let search_data = res
            .json::<SpotifySearchResponse>()
            .await
            .map_err(|e| e.to_string())?;

        let mut tracks = Vec::new();
        if let Some(tracks_result) = search_data.tracks {
            for tr in tracks_result.items {
                let artist_names: Vec<String> = tr.artists.iter().map(|a| a.name.clone()).collect();
                let artist_name = if artist_names.is_empty() {
                    "Unknown Artist".to_string()
                } else {
                    artist_names.join(", ")
                };

                let duration_sec = tr.duration_ms / 1000;
                let mins = duration_sec / 60;
                let secs = duration_sec % 60;
                let duration_str = format!("{}:{:02}", mins, secs);

                let cover = tr
                    .album
                    .as_ref()
                    .and_then(|a| a.images.first())
                    .map(|img| img.url.clone());

                let album_name = tr.album.map(|a| a.name);
                let track_id = tr.id.unwrap_or_else(|| tr.name.clone());

                tracks.push(Track {
                    id: Some(format!("sp_{}", track_id)),
                    t: tr.name,
                    a: artist_name,
                    d: duration_str,
                    album: album_name,
                    duration_sec: Some(duration_sec as u32),
                    cover_url: cover,
                    audio_url: None, // stream will be resolved later
                    date_added: None,
                    artists: if artist_names.is_empty() {
                        None
                    } else {
                        Some(artist_names)
                    },
                    ..Default::default()
                });
            }
        }

        Ok(tracks)
    }

    #[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
    pub async fn fetch_playlist_tracks(
        client: &Client,
        token: &str,
        playlist_id: &str,
    ) -> Result<Vec<Track>, String> {
        let full = Self::fetch_playlist_full(client, token, playlist_id).await?;
        Ok(full.tracks)
    }

    pub async fn fetch_playlist_full(
        client: &Client,
        token: &str,
        playlist_id: &str,
    ) -> Result<SpotifyPlaylistResult, String> {
        let url = format!("https://api.spotify.com/v1/playlists/{}", playlist_id);

        let res = client
            .get(&url)
            .header("Authorization", format!("Bearer {}", token))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let full_data = res
            .json::<SpotifyFullPlaylistResponse>()
            .await
            .map_err(|e| e.to_string())?;

        let playlist_title = full_data.name;
        let playlist_desc = clean_description(full_data.description);
        let playlist_cover = full_data.images.first().map(|img| img.url.clone());

        let mut tracks = Vec::new();
        for item in full_data.tracks.items {
            if let Some(tr) = item.track {
                let artist_names: Vec<String> = tr.artists.iter().map(|a| a.name.clone()).collect();
                let artist_name = if artist_names.is_empty() {
                    "Unknown Artist".to_string()
                } else {
                    artist_names.join(", ")
                };

                let duration_sec = tr.duration_ms / 1000;
                let mins = duration_sec / 60;
                let secs = duration_sec % 60;
                let duration_str = format!("{}:{:02}", mins, secs);

                let cover = tr
                    .album
                    .as_ref()
                    .and_then(|a| a.images.first())
                    .map(|img| img.url.clone());

                let album_name = tr.album.map(|a| a.name);
                let track_id = tr.id.unwrap_or_else(|| tr.name.clone());

                tracks.push(Track {
                    id: Some(format!("sp_{}", track_id)),
                    t: tr.name,
                    a: artist_name,
                    d: duration_str,
                    album: album_name,
                    duration_sec: Some(duration_sec as u32),
                    cover_url: cover,
                    audio_url: None,
                    date_added: item.added_at.clone(),
                    artists: if artist_names.is_empty() {
                        None
                    } else {
                        Some(artist_names)
                    },
                    ..Default::default()
                });
            }
        }

        // Fetch remaining pages if playlist has more than 100 tracks
        let mut next_url = full_data.tracks.next;
        let mut page_count = 0;
        while let Some(current_next_url) = next_url {
            if page_count >= 50000 {
                break;
            }
            page_count += 1;
            println!(
                "[Rust:Spotify] Fetching playlist tracks page {}: {}",
                page_count + 1,
                current_next_url
            );

            if let Ok(page_res) = client
                .get(&current_next_url)
                .header("Authorization", format!("Bearer {}", token))
                .send()
                .await
            {
                if let Ok(page_data) = page_res.json::<SpotifyPlaylistTracksContainer>().await {
                    next_url = page_data.next;
                    for item in page_data.items {
                        if let Some(tr) = item.track {
                            let artist_names: Vec<String> =
                                tr.artists.iter().map(|a| a.name.clone()).collect();
                            let artist_name = if artist_names.is_empty() {
                                "Unknown Artist".to_string()
                            } else {
                                artist_names.join(", ")
                            };

                            let duration_sec = tr.duration_ms / 1000;
                            let mins = duration_sec / 60;
                            let secs = duration_sec % 60;
                            let duration_str = format!("{}:{:02}", mins, secs);

                            let cover = tr
                                .album
                                .as_ref()
                                .and_then(|a| a.images.first())
                                .map(|img| img.url.clone());

                            let album_name = tr.album.map(|a| a.name);
                            let track_id = tr.id.unwrap_or_else(|| tr.name.clone());

                            tracks.push(Track {
                                id: Some(format!("sp_{}", track_id)),
                                t: tr.name,
                                a: artist_name,
                                d: duration_str,
                                album: album_name,
                                duration_sec: Some(duration_sec as u32),
                                cover_url: cover,
                                audio_url: None,
                                date_added: item.added_at.clone(),
                                artists: if artist_names.is_empty() {
                                    None
                                } else {
                                    Some(artist_names)
                                },
                                ..Default::default()
                            });
                        }
                    }
                } else {
                    break;
                }
            } else {
                break;
            }
        }

        Ok(SpotifyPlaylistResult {
            title: playlist_title,
            description: playlist_desc,
            cover_url: playlist_cover,
            tracks,
        })
    }

    #[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
    pub async fn fetch_album_tracks(
        client: &Client,
        token: &str,
        album_id: &str,
    ) -> Result<Vec<Track>, String> {
        let full = Self::fetch_album_full(client, token, album_id).await?;
        Ok(full.tracks)
    }

    pub async fn fetch_album_full(
        client: &Client,
        token: &str,
        album_id: &str,
    ) -> Result<SpotifyPlaylistResult, String> {
        let url = format!("https://api.spotify.com/v1/albums/{}", album_id);

        let res = client
            .get(&url)
            .header("Authorization", format!("Bearer {}", token))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let album_data = res
            .json::<SpotifyAlbumResponse>()
            .await
            .map_err(|e| e.to_string())?;

        let album_name = album_data.name;
        let cover_url = album_data.images.first().map(|img| img.url.clone());
        let primary_artist = if album_data.artists.is_empty() {
            "Unknown Artist".to_string()
        } else {
            album_data
                .artists
                .iter()
                .map(|a| a.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        };

        let mut tracks = Vec::new();
        for item in album_data.tracks.items {
            let artist_names: Vec<String> = item.artists.iter().map(|a| a.name.clone()).collect();
            let track_artist = if artist_names.is_empty() {
                primary_artist.clone()
            } else {
                artist_names.join(", ")
            };

            let duration_sec = item.duration_ms / 1000;
            let mins = duration_sec / 60;
            let secs = duration_sec % 60;
            let duration_str = format!("{}:{:02}", mins, secs);

            let track_id = item.id.unwrap_or_else(|| item.name.clone());

            tracks.push(Track {
                id: Some(format!("sp_{}", track_id)),
                t: item.name,
                a: track_artist,
                d: duration_str,
                album: Some(album_name.clone()),
                duration_sec: Some(duration_sec as u32),
                cover_url: cover_url.clone(),
                audio_url: None,
                date_added: None,
                artists: if artist_names.is_empty() {
                    None
                } else {
                    Some(artist_names)
                },
                ..Default::default()
            });
        }

        Ok(SpotifyPlaylistResult {
            title: album_name.clone(),
            description: Some(format!("Album by {}", primary_artist)),
            cover_url,
            tracks,
        })
    }
}

#[cfg(test)]
mod credential_tests {
    use super::SpotifyService;

    // Without SPOTIFY_CLIENT_ID / SECRET every Spotify call still POSTed an
    // empty Basic auth to accounts.spotify.com (always refused) before the
    // anonymous fallback: one wasted request per call. No credentials → no
    // request. The client below points at a closed local port, so any
    // network attempt would surface as a connection error instead.
    #[tokio::test]
    async fn empty_credentials_fail_without_a_request() {
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all("http://127.0.0.1:9").unwrap())
            .build()
            .unwrap();
        for (id, secret) in [("", ""), ("id", ""), ("", "secret"), ("  ", "  ")] {
            let err = SpotifyService::get_access_token(&client, id, secret)
                .await
                .expect_err("no credentials must not yield a token");
            assert!(err.contains("no Spotify client credentials"), "got: {err}");
        }
    }
}
