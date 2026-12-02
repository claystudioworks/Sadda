use crate::models::{SpotifyPlaylistResult, Track};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct SpotifyWebToken {
    pub access_token: String,
    pub is_anonymous: bool,
}

pub struct SpotifyWebService;

pub(crate) fn spotify_track_id(input: &str) -> Option<&str> {
    let input = input.trim();
    let candidate = input
        .strip_prefix("sp_")
        .or_else(|| input.strip_prefix("spotify:track:"))
        .or_else(|| input.split_once("/track/").map(|(_, id)| id))
        .unwrap_or(input);
    let id = candidate.split(['?', '#', '/']).next()?;
    (id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())).then_some(id)
}

fn embed_entity(html: &str) -> Option<Value> {
    let (_, script) = html.split_once(r#"id="__NEXT_DATA__""#)?;
    let (_, script) = script.split_once('>')?;
    let (payload, _) = script.split_once("</script>")?;
    let json: Value = serde_json::from_str(payload).ok()?;
    json.pointer("/props/pageProps/state/data/entity")
        .or_else(|| json.pointer("/props/pageProps/entity"))
        .cloned()
}

async fn fetch_embed_entity(client: &Client, url: &str) -> Option<Value> {
    let html = client
        .get(url)
        .header("User-Agent", SPOTIFY_WEB_UA)
        .timeout(std::time::Duration::from_secs(4))
        .send().await.ok()?.error_for_status().ok()?.text().await.ok()?;
    embed_entity(&html)
}

fn track_from_embed(id: &str, entity: &Value) -> Option<Track> {
    let title = entity["title"].as_str().or_else(|| entity["name"].as_str())?.trim();
    if title.is_empty() { return None; }
    let artist_entries: Vec<_> = entity["artists"].as_array().into_iter().flatten()
        .filter_map(|artist| {
            let name = artist["name"].as_str()?.trim();
            let id = artist["uri"].as_str().and_then(|uri| uri.strip_prefix("spotify:artist:"));
            (!name.is_empty()).then_some((name, id))
        })
        .collect();
    let artist_names: Vec<_> = artist_entries.iter().map(|(name, _)| (*name).to_owned()).collect();
    let artist_ids: Vec<_> = artist_entries.iter().map(|(_, id)| id.unwrap_or("").to_owned()).collect();
    let artist = if artist_names.is_empty() {
        entity["subtitle"].as_str().filter(|name| !name.trim().is_empty() && !name.eq_ignore_ascii_case("Spotify"))
            .unwrap_or("Unknown Artist").to_owned()
    } else {
        artist_names.join(", ")
    };
    let cover = entity["visualIdentity"]["image"].as_array().into_iter().flatten()
        .filter_map(|image| Some((image["maxWidth"].as_u64().unwrap_or(0), image["url"].as_str()?)))
        .max_by_key(|(width, _)| *width)
        .map(|(_, url)| url)
        .or_else(|| entity.pointer("/coverArt/sources/0/url").and_then(Value::as_str))
        .or_else(|| entity.pointer("/images/0/url").and_then(Value::as_str));
    let seconds = entity["duration"].as_u64().map(|ms| (ms / 1000) as u32);
    Some(Track {
        id: Some(format!("sp_{id}")),
        external_url: Some(format!("https://open.spotify.com/track/{id}")),
        t: title.to_owned(),
        a: artist,
        artists: (!artist_names.is_empty()).then_some(artist_names),
        artist_id: artist_entries.first().and_then(|(_, id)| *id).map(str::to_owned),
        artist_ids: (!artist_ids.is_empty()).then_some(artist_ids),
        artist_source: Some("spotify".to_owned()),
        d: seconds.map(|s| format!("{}:{:02}", s / 60, s % 60)).unwrap_or_default(),
        duration_sec: seconds,
        cover_url: cover.map(str::to_owned),
        album: entity.pointer("/album/name").and_then(Value::as_str).map(str::to_owned),
        ..Default::default()
    })
}

async fn fill_public_album(client: &Client, id: &str, track: &mut Track) {
    let Ok(response) = client.get(format!("https://open.spotify.com/track/{id}"))
        .timeout(std::time::Duration::from_secs(4)).send().await.and_then(|res| res.error_for_status()) else { return; };
    let Ok(html) = response.text().await else { return; };
    let Some((_, value)) = html.split_once(r#"name="music:album" content="https://open.spotify.com/album/"#) else { return; };
    let Some((album_id, _)) = value.split_once('"') else { return; };
    if album_id.len() != 22 || !album_id.bytes().all(|byte| byte.is_ascii_alphanumeric()) { return; }
    track.album_id = Some(format!("sp_alb_{album_id}"));
    let url = format!("https://open.spotify.com/embed/album/{album_id}");
    if let Some(entity) = fetch_embed_entity(client, &url).await {
        track.album = entity["name"].as_str().or_else(|| entity["title"].as_str()).map(str::to_owned);
    }
}

/// Build a fresh Sonora-shaped PKCE URL for each login attempt.
fn spotify_authorize_url(client_id: &str, state: &str, challenge: &str) -> String {
    let scope = crate::spotify_sonora::auth::SCOPES.join(" ");
    format!(
        "https://accounts.spotify.com/authorize?response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(client_id),
        urlencoding::encode(crate::spotify_sonora::auth::DEFAULT_REDIRECT_URI),
        urlencoding::encode(&scope),
        urlencoding::encode(state),
        urlencoding::encode(challenge),
    )
}

/// In-memory anonymous web-token cache (tokens live ~1h; refresh at 50min).
struct AnonTokenEntry {
    token: String,
    fetched_at: std::time::Instant,
}
const ANON_TOKEN_TTL: std::time::Duration = std::time::Duration::from_secs(50 * 60);
static ANON_TOKEN_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<AnonTokenEntry>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));
/// Spotify answers the anonymous token handshake with 403 for most clients
/// now; every metadata call repeated it (1,035 refusals in three days). After
/// a failure, skip it for 10 min, then 20, 40, capped at 60 (one success
/// resets). Ported from the unmerged 10-min fix on fix/tester-feedback-round-2.
static ANON_TOKEN_BACKOFF: crate::backoff::Backoff = crate::backoff::Backoff::new(
    std::time::Duration::from_secs(10 * 60),
    std::time::Duration::from_secs(60 * 60),
);
/// Single-flight: concurrent callers (Home loads dozens at once) wait for one
/// handshake instead of each starting their own.
static ANON_TOKEN_FLIGHT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const SPOTIFY_WEB_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// Spotify application credentials for the Client-Credentials metadata API.
///
/// SECURITY: these were hard-coded string literals compiled into the shipped
/// binary, so anyone who downloaded the app could extract them and impersonate
/// it against Spotify. There is no longer a default: without
/// `SPOTIFY_CLIENT_ID`/`SPOTIFY_CLIENT_SECRET` the app skips the official API
/// and uses the anonymous web / embed paths instead.
///
/// The two credentials that were committed must be rotated. The durable fix is
/// to keep them server-side (sadda-web) and proxy the metadata call.
fn spotify_client_credentials() -> Option<(String, String)> {
    let id = std::env::var("SPOTIFY_CLIENT_ID").unwrap_or_default();
    let secret = std::env::var("SPOTIFY_CLIENT_SECRET").unwrap_or_default();
    let id = id.trim();
    let secret = secret.trim();
    if id.is_empty() || secret.is_empty() {
        None
    } else {
        Some((id.to_string(), secret.to_string()))
    }
}

#[cfg(test)]
mod spotify_connect_tests {
    use super::{embed_entity, spotify_authorize_url, spotify_track_id, track_from_embed};

    #[test]
    fn spotify_link_reads_current_embed_credits_and_art() {
        let id = "3tm2srbWrH32WLzO5OYIou";
        let url = format!("https://open.spotify.com/intl-en/track/{id}?si=test#anchor");
        assert_eq!(spotify_track_id(&url), Some(id));
        assert_eq!(spotify_track_id(&format!("spotify:track:{id}")), Some(id));
        let entity = embed_entity(r#"<script type="application/json" id="__NEXT_DATA__">
          {"props":{"pageProps":{"state":{"data":{"entity":{
            "title":"The Ocean Deep","duration":249106,
            "artists":[{"name":"The Myriad Form","uri":"spotify:artist:5MnYZI2FtsvSRVpJjAPgxO"}],
            "visualIdentity":{"image":[{"url":"https://example.com/small","maxWidth":64},{"url":"https://example.com/large","maxWidth":640}]}
          }}}}}}
        </script>"#).unwrap();
        let track = track_from_embed(id, &entity).unwrap();
        assert_eq!(track.a, "The Myriad Form");
        assert_eq!(track.cover_url.as_deref(), Some("https://example.com/large"));
        assert_eq!(track.d, "4:09");
        assert_eq!(track.artist_id.as_deref(), Some("5MnYZI2FtsvSRVpJjAPgxO"));
    }

    #[tokio::test]
    #[ignore = "requires access to Spotify's public pages"]
    async fn spotify_link_resolves_live_public_metadata() {
        let id = "3tm2srbWrH32WLzO5OYIou";
        let client = reqwest::Client::new();
        let url = format!("https://open.spotify.com/embed/track/{id}");
        let entity = super::fetch_embed_entity(&client, &url).await.unwrap();
        let mut track = track_from_embed(id, &entity).unwrap();
        super::fill_public_album(&client, id, &mut track).await;
        assert_eq!(track.t, "The Ocean Deep");
        assert_eq!(track.a, "The Myriad Form");
        assert_eq!(track.album.as_deref(), Some("The Myriad Form"));
        assert!(track.cover_url.is_some());
    }

    #[test]
    fn shared_connect_url_uses_sonora_scopes_and_loopback_callback() {
        let url = spotify_authorize_url("65b708073fc0480ea92a077233ca87bd", "fresh-state", "fresh-challenge");
        let parsed = reqwest::Url::parse(&url).unwrap();
        let params: std::collections::HashMap<_, _> = parsed.query_pairs().collect();
        assert_eq!(parsed.host_str(), Some("accounts.spotify.com"));
        assert_eq!(params.get("redirect_uri").unwrap(), "http://127.0.0.1:8989/login");
        assert_eq!(params.get("code_challenge_method").unwrap(), "S256");
        assert_eq!(params.get("state").unwrap(), "fresh-state");
        assert!(params.get("scope").unwrap().contains("streaming"));
        assert!(params.get("scope").unwrap().contains("user-library-read"));
    }
}

impl SpotifyWebService {
    /// Fetches an anonymous Web Access Token from open.spotify.com.
    ///
    /// The bare `GET /get_access_token` call 403s on Spotify's Varnish unless
    /// it carries a web-session cookie, so this does the same two steps a
    /// browser does: `GET /` (collects `sp_t`/`sp_landing` cookies) then
    /// `GET /get_access_token?reason=transport&productType=web-player` with
    /// `Cookie` + `Referer`/`Origin`. Results are cached in-memory ~50 min
    /// (tokens live ~1h) so a burst of metadata calls costs one handshake.
    /// Returns `None` when Spotify blocks the network (datacenter IP ranges
    /// are frequently refused) — callers must fall back, never fatal.
    pub async fn get_anonymous_token(client: &Client) -> Option<String> {
        if let Some(token) = Self::cached_anonymous_token() {
            return Some(token);
        }
        if ANON_TOKEN_BACKOFF.remaining().is_some() {
            return None;
        }
        let _flight = ANON_TOKEN_FLIGHT.lock().await;
        // Another caller may have finished the handshake while we waited.
        if let Some(token) = Self::cached_anonymous_token() {
            return Some(token);
        }
        if ANON_TOKEN_BACKOFF.remaining().is_some() {
            return None;
        }
        let Some(token) = Self::fetch_anonymous_token_inner(client).await else {
            let pause = ANON_TOKEN_BACKOFF.record_failure();
            log::info!(
                "[SpotifyWeb] anonymous token unavailable; skipping Spotify web metadata for {} min",
                pause.as_secs() / 60
            );
            return None;
        };
        ANON_TOKEN_BACKOFF.record_success();
        if let Ok(mut guard) = ANON_TOKEN_CACHE.lock() {
            *guard = Some(AnonTokenEntry {
                token: token.clone(),
                fetched_at: std::time::Instant::now(),
            });
        }
        Some(token)
    }

    fn cached_anonymous_token() -> Option<String> {
        let guard = ANON_TOKEN_CACHE.lock().ok()?;
        let entry = guard.as_ref()?;
        (entry.fetched_at.elapsed() < ANON_TOKEN_TTL).then(|| entry.token.clone())
    }

    /// Two-step anonymous handshake (see `get_anonymous_token`).
    async fn fetch_anonymous_token_inner(client: &Client) -> Option<String> {
        // Step 1: homepage sets `sp_t` / `sp_landing` session cookies.
        let home = client
            .get("https://open.spotify.com/")
            .header("User-Agent", SPOTIFY_WEB_UA)
            .header("Accept", "text/html,application/xhtml+xml")
            .header("Accept-Language", "en-US,en;q=0.9")
            .send()
            .await
            .ok()?;
        if !home.status().is_success() {
            log::warn!("[SpotifyWeb] homepage returned {}", home.status());
            return None;
        }
        let mut cookie_pairs: Vec<String> = Vec::new();
        for value in home.headers().get_all(reqwest::header::SET_COOKIE).iter() {
            if let Ok(s) = value.to_str() {
                if let Some(pair) = s.split(';').next() {
                    let pair = pair.trim();
                    if !pair.is_empty() && pair.contains('=') {
                        cookie_pairs.push(pair.to_string());
                    }
                }
            }
        }
        // Consume the body so the connection is released back to the pool.
        let _ = home.bytes().await;
        if cookie_pairs.is_empty() {
            log::warn!("[SpotifyWeb] homepage set no cookies");
            return None;
        }
        // Step 2: token endpoint with session cookies + web-player params.
        let res = client
            .get(
                "https://open.spotify.com/get_access_token?reason=transport&productType=web-player",
            )
            .header("User-Agent", SPOTIFY_WEB_UA)
            .header("Accept", "application/json")
            .header("Referer", "https://open.spotify.com/")
            .header("Origin", "https://open.spotify.com")
            .header("Cookie", cookie_pairs.join("; "))
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            log::warn!("[SpotifyWeb] get_access_token returned {}", res.status());
            return None;
        }
        let json = res.json::<Value>().await.ok()?;
        let token = json.get("accessToken").and_then(|t| t.as_str())?;
        if token.is_empty() {
            return None;
        }
        log::info!("[SpotifyWeb] acquired anonymous web token");
        Some(token.to_string())
    }

    pub fn extract_spotify_artists(val: &Value) -> (String, Vec<String>) {
        if let Some(arr) = val.get("artists").and_then(|a| a.as_array()) {
            let names: Vec<String> = arr
                .iter()
                .filter_map(|item| {
                    item.get("name")
                        .and_then(|n| n.as_str())
                        .map(|s| s.to_string())
                })
                .collect();
            if !names.is_empty() {
                let combined = names.join(", ");
                return (combined, names);
            }
        }
        (
            "Unknown Artist".to_string(),
            vec!["Unknown Artist".to_string()],
        )
    }

    pub async fn fetch_track_metadata(client: &Client, track_id_or_url: &str) -> Option<Track> {
        Self::resolve_track_metadata(client, track_id_or_url).await
    }

    /// Resolves canonical metadata (accurate title, artist, album, duration, artwork) for a Spotify track ID.
    pub async fn resolve_track_metadata(client: &Client, track_id_or_url: &str) -> Option<Track> {
        let clean_id = spotify_track_id(track_id_or_url)?;

        println!("[Rust:SpotifyWeb] Resolving track ID: '{}'", clean_id);

        // 1. Try Official Client Credentials API first for 100% accurate track & artist metadata
        // Credentials come from the environment (see `spotify_client_credentials`).
        // Empty when unset — callers fall back to anonymous/embed paths.
        let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();

        if let Ok(token) =
            crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                .await
        {
            let url = format!("https://api.spotify.com/v1/tracks/{}", clean_id);
            if let Ok(res) = client
                .get(&url)
                .header("Authorization", format!("Bearer {}", token))
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                )
                .send()
                .await
            {
                if res.status().is_success() {
                    if let Ok(json) = res.json::<Value>().await {
                        if let Some(name) = json.get("name").and_then(|v| v.as_str()) {
                            let (artist, artist_list) = Self::extract_spotify_artists(&json);

                            let duration_ms = json
                                .get("duration_ms")
                                .and_then(|d| d.as_u64())
                                .unwrap_or(210000);
                            let duration_sec = (duration_ms / 1000) as u32;
                            let mins = duration_sec / 60;
                            let secs = duration_sec % 60;

                            let cover = json
                                .get("album")
                                .and_then(|a| a.get("images"))
                                .and_then(|img| img.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|f| f.get("url"))
                                .and_then(|u| u.as_str())
                                .map(|u| u.to_string());

                            let album_name = json
                                .get("album")
                                .and_then(|a| a.get("name"))
                                .and_then(|n| n.as_str())
                                .map(|n| n.to_string());

                            println!("[Rust:SpotifyWeb] Successfully resolved via Official API: '{}' by '{}'", name, artist);

                            return Some(Track {
                                id: Some(format!("sp_{}", clean_id)),
                                t: name.to_string(),
                                a: artist,
                                d: format!("{}:{:02}", mins, secs),
                                album: album_name,
                                duration_sec: Some(duration_sec),
                                cover_url: cover,
                                audio_url: None,
                                date_added: None,
                                artists: if artist_list.is_empty() {
                                    None
                                } else {
                                    Some(artist_list)
                                },
                                ..Default::default()
                            });
                        }
                    }
                }
            }
        }

        // 2. Try Anonymous Web API
        if let Some(token) = Self::get_anonymous_token(client).await {
            let url = format!("https://api.spotify.com/v1/tracks/{}", clean_id);
            if let Ok(res) = client
                .get(&url)
                .header("Authorization", format!("Bearer {}", token))
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                )
                .send()
                .await
            {
                if res.status().is_success() {
                    if let Ok(json) = res.json::<Value>().await {
                        if let Some(name) = json.get("name").and_then(|v| v.as_str()) {
                            let (artist, artist_list) = Self::extract_spotify_artists(&json);

                            let duration_ms = json
                                .get("duration_ms")
                                .and_then(|d| d.as_u64())
                                .unwrap_or(210000);
                            let duration_sec = (duration_ms / 1000) as u32;
                            let mins = duration_sec / 60;
                            let secs = duration_sec % 60;

                            let cover = json
                                .get("album")
                                .and_then(|a| a.get("images"))
                                .and_then(|img| img.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|f| f.get("url"))
                                .and_then(|u| u.as_str())
                                .map(|u| u.to_string());

                            let album_name = json
                                .get("album")
                                .and_then(|a| a.get("name"))
                                .and_then(|n| n.as_str())
                                .map(|n| n.to_string());

                            println!(
                                "[Rust:SpotifyWeb] Resolved via Anonymous Web API: '{}' by '{}'",
                                name, artist
                            );

                            return Some(Track {
                                id: Some(format!("sp_{}", clean_id)),
                                t: name.to_string(),
                                a: artist,
                                d: format!("{}:{:02}", mins, secs),
                                album: album_name,
                                duration_sec: Some(duration_sec),
                                cover_url: cover,
                                audio_url: None,
                                date_added: None,
                                artists: if artist_list.is_empty() {
                                    None
                                } else {
                                    Some(artist_list)
                                },
                                ..Default::default()
                            });
                        }
                    }
                }
            }
        }

        // Public Spotify embeds provide structured artists and artwork without login.
        let embed_url = format!("https://open.spotify.com/embed/track/{clean_id}");
        if let Some(entity) = fetch_embed_entity(client, &embed_url).await {
            if let Some(mut track) = track_from_embed(clean_id, &entity) {
                if track.album.is_none() {
                    fill_public_album(client, clean_id, &mut track).await;
                }
                return Some(track);
            }
        }

        // 4. Fallback: Spotify oEmbed API (100% public, no token required)
        let oembed_url = format!(
            "https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}",
            clean_id
        );
        println!("[Rust:SpotifyWeb] Trying oEmbed fallback: {}", oembed_url);
        if let Ok(res) = client.get(&oembed_url).send().await {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    let raw_title = json
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Track");
                    let raw_artist = json
                        .get("author_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");

                    // Spotify oEmbed sometimes formats title as "Artist - Track" or "Track"
                    let (title, artist) = if raw_title.contains(" - ") {
                        let parts: Vec<&str> = raw_title.splitn(2, " - ").collect();
                        let clean_t = parts[1]
                            .trim()
                            .trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ');
                        (clean_t.to_string(), parts[0].trim().to_string())
                    } else if !raw_artist.is_empty() && !raw_artist.eq_ignore_ascii_case("Spotify")
                    {
                        (raw_title.to_string(), raw_artist.to_string())
                    } else {
                        (raw_title.to_string(), "Unknown Artist".to_string())
                    };

                    let cover = json
                        .get("thumbnail_url")
                        .and_then(|v| v.as_str())
                        .map(|u| u.to_string());

                    println!(
                        "[Rust:SpotifyWeb] oEmbed resolved: '{}' by '{}'",
                        title, artist
                    );

                    return Some(Track {
                        id: Some(format!("sp_{}", clean_id)),
                        t: title,
                        a: artist,
                        d: "3:30".to_string(),
                        album: None,
                        duration_sec: Some(210),
                        cover_url: cover,
                        audio_url: None,
                        date_added: None,
                        ..Default::default()
                    });
                }
            }
        }

        None
    }

    /// Fetches full playlist metadata (exact Title, Description, Cover Art, and Tracks)
    pub async fn fetch_playlist_full(
        client: &Client,
        playlist_id_or_url: &str,
    ) -> SpotifyPlaylistResult {
        let trimmed = playlist_id_or_url.trim();

        // 0. Handle single Spotify track links directly
        if trimmed.contains("track/") || trimmed.contains("spotify:track:") {
            println!(
                "[Rust:SpotifyWeb] Resolving single Spotify track link: '{}'",
                trimmed
            );
            if let Some(track) = Self::fetch_track_metadata(client, trimmed).await {
                return SpotifyPlaylistResult {
                    title: format!("{} - {}", track.t, track.a),
                    description: Some("Single Spotify Track".to_string()),
                    cover_url: track.cover_url.clone(),
                    tracks: vec![track],
                };
            }
        }

        let clean_id = playlist_id_or_url
            .trim()
            .trim_start_matches("spotify:playlist:")
            .trim_start_matches("spotify:album:")
            .split("playlist/")
            .last()
            .unwrap_or(playlist_id_or_url)
            .split("album/")
            .last()
            .unwrap_or(playlist_id_or_url)
            .split('?')
            .next()
            .unwrap_or(playlist_id_or_url)
            .split('/')
            .next()
            .unwrap_or(playlist_id_or_url);

        let is_album =
            playlist_id_or_url.contains("album/") || playlist_id_or_url.contains("spotify:album:");
        println!(
            "[Rust:SpotifyWeb] Resolving {} ID: '{}'",
            if is_album { "album" } else { "playlist" },
            clean_id
        );

        // Credentials come from the environment (see `spotify_client_credentials`).
        // Empty when unset — callers fall back to anonymous/embed paths.
        let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();

        // 1. Try Official Client Credentials Token first
        if let Ok(token) =
            crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                .await
        {
            let res_result = if is_album {
                crate::spotify::SpotifyService::fetch_album_full(client, &token, clean_id).await
            } else {
                crate::spotify::SpotifyService::fetch_playlist_full(client, &token, clean_id).await
            };

            if let Ok(res_details) = res_result {
                if !res_details.tracks.is_empty() {
                    println!(
                        "[Rust:SpotifyWeb] Successfully fetched '{}' ({} tracks) via Spotify API",
                        res_details.title,
                        res_details.tracks.len()
                    );
                    return res_details;
                }
            }
        }

        // 2. Try Anonymous Web Access Token
        if let Some(token) = Self::get_anonymous_token(client).await {
            let res_result = if is_album {
                crate::spotify::SpotifyService::fetch_album_full(client, &token, clean_id).await
            } else {
                crate::spotify::SpotifyService::fetch_playlist_full(client, &token, clean_id).await
            };

            if let Ok(res_details) = res_result {
                if !res_details.tracks.is_empty() {
                    println!("[Rust:SpotifyWeb] Successfully fetched '{}' ({} tracks) via Anonymous Web API", res_details.title, res_details.tracks.len());
                    return res_details;
                }
            }
        }

        // 3. Fallback: Spotify Embed HTML Scraper
        let embed_type = if is_album { "album" } else { "playlist" };
        let embed_url = format!("https://open.spotify.com/embed/{}/{}", embed_type, clean_id);
        println!("[Rust:SpotifyWeb] Trying embed HTML scraper: {}", embed_url);

        let mut raw_tracks: Vec<(String, String, String, Option<String>, u32, Option<String>)> =
            Vec::new(); // (spotify_id, title, artist, initial_album, duration_sec, cover)
        let mut embed_title = None;
        let mut embed_cover = None;
        let mut embed_desc = None;

        if let Ok(res) = client
            .get(&embed_url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .send()
            .await
        {
            if let Ok(html) = res.text().await {
                if let Some(start_idx) = html.find("<script id=\"__NEXT_DATA__\" type=\"application/json\">") {
                    let rest = &html[start_idx..];
                    if let Some(json_start) = rest.find('>') {
                        let json_rest = &rest[json_start + 1..];
                        if let Some(json_end) = json_rest.find("</script>") {
                            let json_str = &json_rest[..json_end];
                            if let Ok(v) = serde_json::from_str::<Value>(json_str) {
                                embed_title = v.pointer("/props/pageProps/state/data/entity/name")
                                    .or_else(|| v.pointer("/props/pageProps/state/data/entity/title"))
                                    .or_else(|| v.pointer("/props/pageProps/entity/name"))
                                    .or_else(|| v.pointer("/props/pageProps/entity/title"))
                                    .and_then(|n| n.as_str())
                                    .map(|s| s.to_string());

                                embed_cover = v.pointer("/props/pageProps/state/data/entity/coverArt/sources/0/url")
                                    .or_else(|| v.pointer("/props/pageProps/entity/images/0/url"))
                                    .and_then(|u| u.as_str())
                                    .map(|s| s.to_string());

                                embed_desc = v.pointer("/props/pageProps/state/data/entity/description")
                                    .or_else(|| v.pointer("/props/pageProps/entity/description"))
                                    .or_else(|| v.pointer("/props/pageProps/state/data/entity/subtitle"))
                                    .or_else(|| v.pointer("/props/pageProps/entity/subtitle"))
                                    .and_then(|d| d.as_str())
                                    .map(|s| s.to_string());

                                let container_album = if is_album {
                                    embed_title.clone()
                                } else {
                                    None // For playlists, tracks do NOT belong to an album named after the playlist
                                };

                                if let Some(track_list) = v.pointer("/props/pageProps/state/data/entity/trackList")
                                    .or_else(|| v.pointer("/props/pageProps/entity/trackList"))
                                    .and_then(|tl| tl.as_array())
                                {
                                    for t_val in track_list {
                                        let title = t_val.get("title").and_then(|v| v.as_str()).unwrap_or("Spotify Track");
                                        let artist = t_val.get("subtitle").and_then(|v| v.as_str()).unwrap_or("Unknown Artist");
                                        let duration_ms = t_val.get("duration").and_then(|d| d.as_u64()).unwrap_or(210000);
                                        let duration_sec = (duration_ms / 1000) as u32;

                                        // uid is the real Spotify track ID — critical for audio resolution
                                        let spotify_id = t_val.get("uid")
                                            .and_then(|v| v.as_str())
                                            .map(|s| s.to_string())
                                            .unwrap_or_else(|| format!("{}_{}", title.to_lowercase().replace(' ', "_"), artist.to_lowercase().replace(' ', "_")));

                                        // For albums, all tracks share the album cover art
                                        let cover = if is_album { embed_cover.clone() } else { None };

                                        raw_tracks.push((spotify_id, title.to_string(), artist.to_string(), container_album.clone(), duration_sec, cover));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // For playlists: batch-fetch per-track metadata & artwork via Spotify API using collected IDs
        // This gives each track its true album name, individual cover art, and canonical artist/title
        #[derive(Default)]
        struct EnrichedTrackData {
            cover: Option<String>,
            album: Option<String>,
            artist: Option<String>,
            title: Option<String>,
        }

        let mut details_map: std::collections::HashMap<String, EnrichedTrackData> =
            std::collections::HashMap::new();
        // Credentials come from the environment (see `spotify_client_credentials`).
        // Empty when unset — callers fall back to anonymous/embed paths.
        let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();

        if !raw_tracks.is_empty() {
            // Collect only tracks with real-looking Spotify IDs (22 chars, alphanumeric)
            let spotify_ids: Vec<String> = raw_tracks
                .iter()
                .map(|(id, _, _, _, _, _)| id.clone())
                .filter(|id| id.len() == 22 && id.chars().all(|c| c.is_alphanumeric()))
                .collect();

            if !spotify_ids.is_empty() {
                // Try official credentials first, then fall back to anonymous token
                let token = if let Ok(t) = crate::spotify::SpotifyService::get_access_token(
                    client,
                    &client_id,
                    &client_secret,
                )
                .await
                {
                    Some(t)
                } else {
                    Self::get_anonymous_token(client).await
                };

                if let Some(token) = token {
                    // Spotify API accepts up to 50 IDs per batch request
                    for chunk in spotify_ids.chunks(50) {
                        let ids_param = chunk.join(",");
                        let batch_url =
                            format!("https://api.spotify.com/v1/tracks?ids={}", ids_param);
                        if let Ok(res) = client
                            .get(&batch_url)
                            .header("Authorization", format!("Bearer {}", token))
                            .send()
                            .await
                        {
                            if let Ok(json) = res.json::<Value>().await {
                                if let Some(tracks_arr) =
                                    json.get("tracks").and_then(|t| t.as_array())
                                {
                                    for track_json in tracks_arr {
                                        if let Some(tid) =
                                            track_json.get("id").and_then(|v| v.as_str())
                                        {
                                            let cover = track_json
                                                .pointer("/album/images/0/url")
                                                .and_then(|u| u.as_str())
                                                .map(|s| s.to_string());
                                            let album_name = track_json
                                                .pointer("/album/name")
                                                .and_then(|u| u.as_str())
                                                .map(|s| s.to_string());
                                            let (artist_name, _) =
                                                Self::extract_spotify_artists(&track_json);
                                            let track_name = track_json
                                                .get("name")
                                                .and_then(|u| u.as_str())
                                                .map(|s| s.to_string());

                                            details_map.insert(
                                                tid.to_string(),
                                                EnrichedTrackData {
                                                    cover,
                                                    album: album_name,
                                                    artist: Some(artist_name),
                                                    title: track_name,
                                                },
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                    println!("[Rust:SpotifyWeb] Batch track enrichment complete: {}/{} tracks resolved with real album/artwork",
                        details_map.values().filter(|v| v.cover.is_some() || v.album.is_some()).count(),
                        spotify_ids.len()
                    );
                }
            }
        }

        // Build final Track list with resolved artwork and authentic album names
        let tracks: Vec<Track> = raw_tracks
            .into_iter()
            .map(
                |(spotify_id, title, artist, initial_album, duration_sec, cover)| {
                    let mins = duration_sec / 60;
                    let secs = duration_sec % 60;

                    let (final_cover, final_album, final_artist, final_title) = if is_album {
                        (cover, initial_album, artist, title)
                    } else if let Some(info) = details_map.get(&spotify_id) {
                        (
                            info.cover.clone().or(cover),
                            info.album.clone().or(initial_album),
                            info.artist.clone().unwrap_or(artist),
                            info.title.clone().unwrap_or(title),
                        )
                    } else {
                        (cover, initial_album, artist, title)
                    };

                    // Use real Spotify ID if valid (22-char alphanumeric), else use sanitized fallback
                    let track_id = if spotify_id.len() == 22
                        && spotify_id.chars().all(|c| c.is_alphanumeric())
                    {
                        format!("sp_{}", spotify_id)
                    } else {
                        format!(
                            "sp_{}_{}",
                            final_title.to_lowercase().replace(' ', "_"),
                            final_artist.to_lowercase().replace(' ', "_")
                        )
                    };

                    Track {
                        id: Some(track_id),
                        t: final_title,
                        a: final_artist,
                        d: format!("{}:{:02}", mins, secs),
                        album: final_album,
                        duration_sec: Some(duration_sec),
                        cover_url: final_cover,
                        audio_url: None,
                        date_added: None,
                        ..Default::default()
                    }
                },
            )
            .collect();

        let fallback_title = embed_title.unwrap_or_else(|| {
            if is_album {
                "Spotify Album".to_string()
            } else {
                "Spotify Playlist".to_string()
            }
        });

        let cleaned_desc = crate::spotify::clean_description(embed_desc).unwrap_or_else(|| {
            format!(
                "Imported Spotify {}",
                if is_album { "album" } else { "playlist" }
            )
        });

        SpotifyPlaylistResult {
            title: fallback_title,
            description: Some(cleaned_desc),
            cover_url: embed_cover.or_else(|| tracks.first().and_then(|t| t.cover_url.clone())),
            tracks,
        }
    }

    pub async fn fetch_playlist_tracks(client: &Client, playlist_id_or_url: &str) -> Vec<Track> {
        Self::fetch_playlist_full(client, playlist_id_or_url)
            .await
            .tracks
    }

    /// Sends an HTTP GET request to Spotify Web API with auto-retry on 429 Rate Limits
    pub async fn send_with_rate_limit(client: &Client, url: &str, token: &str) -> Option<Value> {
        let mut retries = 0;
        let current_url = url.to_string();

        loop {
            let res = match client
                .get(&current_url)
                .header("Authorization", format!("Bearer {}", token))
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                )
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    println!(
                        "[Rust:SpotifyWeb] Network request to {} failed: {}",
                        current_url, e
                    );
                    return None;
                }
            };

            let status = res.status();
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                let retry_after = res
                    .headers()
                    .get("retry-after")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(1);

                println!(
                    "[Rust:SpotifyWeb] 429 Rate Limited. Waiting {}s before retrying...",
                    retry_after
                );
                tokio::time::sleep(tokio::time::Duration::from_secs(retry_after.max(1))).await;
                retries += 1;
                if retries > 5 {
                    return None;
                }
                continue;
            }

            if !status.is_success() {
                // Silence 404 for deprecated related-artists endpoint (expected since 2024)
                if status == reqwest::StatusCode::NOT_FOUND
                    && current_url.contains("related-artists")
                {
                    log::debug!(
                        "[SpotifyWeb] related-artists deprecated (404) for {}",
                        current_url
                    );
                    return None;
                }
                let body = res.text().await.unwrap_or_default();
                println!(
                    "[Rust:SpotifyWeb] Request to {} returned status {}: {}",
                    current_url, status, body
                );
                return None;
            }

            return res.json::<Value>().await.ok();
        }
    }

    /// Exchanges PKCE authorization code for access_token and refresh_token
    pub async fn exchange_pkce_code(
        client: &Client,
        client_id: &str,
        code: &str,
        code_verifier: &str,
        redirect_uri: &str,
    ) -> Result<Value, String> {
        let params = [
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", code_verifier),
            ("redirect_uri", redirect_uri),
        ];

        let res = client
            .post("https://accounts.spotify.com/api/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .form(&params)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
        Ok(json)
    }

    /// Refreshes access token using refresh_token
    pub async fn refresh_access_token(
        client: &Client,
        client_id: &str,
        refresh_token: &str,
    ) -> Result<Value, String> {
        let params = [
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", client_id),
        ];

        let res = client
            .post("https://accounts.spotify.com/api/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .form(&params)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
        Ok(json)
    }

    /// Fetches the user's full Spotify library (Profile, Saved/Liked Tracks, Saved Albums, and Playlists)
    pub async fn fetch_user_library(
        client: &Client,
        token_or_cookie: &str,
    ) -> crate::models::SpotifyUserLibraryData {
        let input = token_or_cookie.trim();
        println!(
            "[Rust:SpotifyWeb] Fetching user library for input length: {}",
            input.len()
        );

        let mut profile = None;
        let mut likes = Vec::new();
        let mut playlists = Vec::new();
        let mut saved_albums = Vec::new();

        // 1. Direct Spotify Playlist Link
        if input.contains("playlist/") || input.contains("spotify:playlist:") {
            println!("[Rust:SpotifyWeb] Direct playlist URL import: {}", input);
            let res = Self::fetch_playlist_full(client, input).await;
            if !res.tracks.is_empty() {
                playlists.push(res);
            }
            return crate::models::SpotifyUserLibraryData {
                profile,
                likes,
                playlists,
                saved_albums,
            };
        }

        // 2. Direct Spotify Album Link
        if input.contains("album/") || input.contains("spotify:album:") {
            println!("[Rust:SpotifyWeb] Direct album URL import: {}", input);
            let res = Self::fetch_playlist_full(client, input).await;
            if !res.tracks.is_empty() {
                saved_albums.push(res);
            }
            return crate::models::SpotifyUserLibraryData {
                profile,
                likes,
                playlists,
                saved_albums,
            };
        }

        // 3. Direct Spotify User Profile Link (e.g. open.spotify.com/user/{id})
        if input.contains("user/") || input.contains("spotify:user:") {
            let user_id = input
                .split("user/")
                .last()
                .unwrap_or(input)
                .trim_start_matches("spotify:user:")
                .split('?')
                .next()
                .unwrap_or(input)
                .split('/')
                .next()
                .unwrap_or(input)
                .trim();

            println!(
                "[Rust:SpotifyWeb] Fetching public playlists for user profile: '{}'",
                user_id
            );
            // Credentials come from the environment (see `spotify_client_credentials`).
            // Empty when unset — callers fall back to anonymous/embed paths.
            let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();
            if let Ok(tok) =
                crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                    .await
            {
                let user_pl_url = format!(
                    "https://api.spotify.com/v1/users/{}/playlists?limit=50",
                    user_id
                );
                if let Some(json) = Self::send_with_rate_limit(client, &user_pl_url, &tok).await {
                    if let Some(items) = json.get("items").and_then(|i| i.as_array()) {
                        for item in items {
                            if let Some(pl_id) = item.get("id").and_then(|v| v.as_str()) {
                                let pl_res = Self::fetch_playlist_full(client, pl_id).await;
                                if !pl_res.tracks.is_empty() {
                                    playlists.push(pl_res);
                                }
                            }
                        }
                    }
                }
            }
            return crate::models::SpotifyUserLibraryData {
                profile: Some(crate::models::SpotifyUserProfile {
                    id: user_id.to_string(),
                    display_name: Some(user_id.to_string()),
                    avatar_url: None,
                    followers: None,
                    product: None,
                }),
                likes,
                playlists,
                saved_albums,
            };
        }

        let mut access_token: Option<String> = None;

        // 4. Check if input is a sp_dc cookie
        if input.contains("sp_dc=") || input.starts_with("sp_dc") {
            let cookie_val = if input.contains("sp_dc=") {
                input
                    .split("sp_dc=")
                    .nth(1)
                    .unwrap_or("")
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
            } else {
                input
            };

            if !cookie_val.is_empty() {
                println!("[Rust:SpotifyWeb] Authenticating via Spotify Web Player sp_dc cookie...");
                let cookie_hdr = format!("sp_dc={}", cookie_val);
                if let Ok(res) = client
                    .get("https://open.spotify.com/get_access_token?reason=transport&productType=web_player")
                    .header("Cookie", cookie_hdr)
                    .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                    .header("Referer", "https://open.spotify.com/")
                    .header("Origin", "https://open.spotify.com")
                    .header("App-Platform", "WebPlayer")
                    .header("Accept", "application/json")
                    .send()
                    .await
                {
                    if let Ok(json) = res.json::<Value>().await {
                        if let Some(tok) = json.get("accessToken").and_then(|t| t.as_str()) {
                            println!("[Rust:SpotifyWeb] Acquired official Spotify Web Player token via sp_dc cookie!");
                            access_token = Some(tok.to_string());

                            if let Some(un) = json.get("username").and_then(|u| u.as_str()) {
                                if !un.is_empty() && profile.is_none() {
                                    profile = Some(crate::models::SpotifyUserProfile {
                                        id: un.to_string(),
                                        display_name: Some(un.to_string()),
                                        avatar_url: None,
                                        followers: None,
                                        product: None,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        // 5. Direct user access token
        if access_token.is_none() && !input.is_empty() && !input.contains('/') {
            access_token = Some(input.to_string());
        }

        // 6. Fallback: Built-in Spotify API client credentials for public endpoints
        if access_token.is_none() {
            // Credentials come from the environment (see `spotify_client_credentials`).
            // Empty when unset — callers fall back to anonymous/embed paths.
            let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();
            if let Ok(tok) =
                crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                    .await
            {
                println!("[Rust:SpotifyWeb] Acquired fallback access token via built-in Spotify client credentials!");
                access_token = Some(tok);
            }
        }

        if let Some(token) = &access_token {
            // 1. Fetch User Profile
            if let Some(json) =
                Self::send_with_rate_limit(client, "https://api.spotify.com/v1/me", token).await
            {
                let id = json
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("spotify_user")
                    .to_string();
                let display_name = json
                    .get("display_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let avatar_url = json
                    .get("images")
                    .and_then(|imgs| imgs.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|f| f.get("url"))
                    .and_then(|u| u.as_str())
                    .map(|s| s.to_string());
                let followers = json
                    .get("followers")
                    .and_then(|f| f.get("total"))
                    .and_then(|t| t.as_u64());

                profile = Some(crate::models::SpotifyUserProfile {
                    id,
                    display_name,
                    avatar_url,
                    followers,
                    product: json.get("product").and_then(|v| v.as_str()).map(str::to_owned),
                });
            }

            // 2. Fetch User Saved/Liked Tracks (paginated with 429 retry-after)
            let mut next_url = Some("https://api.spotify.com/v1/me/tracks?limit=50".to_string());
            let mut page_count = 0;
            while let Some(current_url) = next_url {
                if page_count >= 500 {
                    break;
                }
                page_count += 1;

                if let Some(json) = Self::send_with_rate_limit(client, &current_url, token).await {
                    next_url = json
                        .get("next")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());

                    if let Some(items) = json.get("items").and_then(|i| i.as_array()) {
                        for item in items {
                            if let Some(tr) = item.get("track") {
                                if let Some(name) = tr.get("name").and_then(|v| v.as_str()) {
                                    let (artist, artist_list) = Self::extract_spotify_artists(tr);

                                    let duration_ms = tr
                                        .get("duration_ms")
                                        .and_then(|d| d.as_u64())
                                        .unwrap_or(210000);
                                    let duration_sec = (duration_ms / 1000) as u32;
                                    let mins = duration_sec / 60;
                                    let secs = duration_sec % 60;

                                    let cover = tr
                                        .get("album")
                                        .and_then(|a| a.get("images"))
                                        .and_then(|img| img.as_array())
                                        .and_then(|arr| arr.first())
                                        .and_then(|f| f.get("url"))
                                        .and_then(|u| u.as_str())
                                        .map(|u| u.to_string());

                                    let album_name = tr
                                        .get("album")
                                        .and_then(|a| a.get("name"))
                                        .and_then(|n| n.as_str())
                                        .map(|n| n.to_string());

                                    let track_id =
                                        tr.get("id").and_then(|v| v.as_str()).unwrap_or(name);
                                    let added_at = item
                                        .get("added_at")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());

                                    likes.push(Track {
                                        id: Some(format!("sp_{}", track_id)),
                                        t: name.to_string(),
                                        a: artist,
                                        d: format!("{}:{:02}", mins, secs),
                                        album: album_name,
                                        duration_sec: Some(duration_sec),
                                        cover_url: cover,
                                        audio_url: None,
                                        date_added: added_at,
                                        artists: if artist_list.is_empty() {
                                            None
                                        } else {
                                            Some(artist_list)
                                        },
                                        ..Default::default()
                                    });
                                }
                            }
                        }
                    }
                } else {
                    break;
                }
            }

            // 3. Fetch User Saved Albums (paginated)
            let mut next_album_url =
                Some("https://api.spotify.com/v1/me/albums?limit=50".to_string());
            let mut album_page_count = 0;
            while let Some(current_url) = next_album_url {
                if album_page_count >= 500 {
                    break;
                }
                album_page_count += 1;

                if let Some(json) = Self::send_with_rate_limit(client, &current_url, token).await {
                    next_album_url = json
                        .get("next")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());

                    if let Some(items) = json.get("items").and_then(|i| i.as_array()) {
                        for item in items {
                            if let Some(alb) = item.get("album") {
                                if let Some(alb_id) = alb.get("id").and_then(|v| v.as_str()) {
                                    let alb_full =
                                        crate::spotify::SpotifyService::fetch_album_full(
                                            client, token, alb_id,
                                        )
                                        .await;
                                    if let Ok(alb_res) = alb_full {
                                        if !alb_res.tracks.is_empty() {
                                            saved_albums.push(alb_res);
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    break;
                }
            }

            // 4. Fetch User Playlists (paginated)
            let mut next_pl_url =
                Some("https://api.spotify.com/v1/me/playlists?limit=50".to_string());
            let mut pl_page_count = 0;
            while let Some(current_url) = next_pl_url {
                if pl_page_count >= 500 {
                    break;
                }
                pl_page_count += 1;

                if let Some(json) = Self::send_with_rate_limit(client, &current_url, token).await {
                    next_pl_url = json
                        .get("next")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());

                    if let Some(items) = json.get("items").and_then(|i| i.as_array()) {
                        for item in items {
                            let pl_id = match item.get("id").and_then(|v| v.as_str()) {
                                Some(id) => id,
                                None => continue,
                            };
                            let title = item
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Untitled Playlist")
                                .to_string();
                            let description = item
                                .get("description")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            let cover_url = item
                                .get("images")
                                .and_then(|imgs| imgs.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|f| f.get("url"))
                                .and_then(|u| u.as_str())
                                .map(|s| s.to_string());

                            let mut pl_tracks = Vec::new();
                            let mut next_tracks_url = Some(format!(
                                "https://api.spotify.com/v1/playlists/{}/tracks?limit=100",
                                pl_id
                            ));
                            let mut track_page = 0;

                            while let Some(tr_url) = next_tracks_url {
                                if track_page >= 100 {
                                    break;
                                }
                                track_page += 1;

                                if let Some(tr_json) =
                                    Self::send_with_rate_limit(client, &tr_url, token).await
                                {
                                    next_tracks_url = tr_json
                                        .get("next")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());

                                    if let Some(tr_items) =
                                        tr_json.get("items").and_then(|i| i.as_array())
                                    {
                                        for t_item in tr_items {
                                            if let Some(tr) = t_item.get("track") {
                                                if let Some(name) =
                                                    tr.get("name").and_then(|v| v.as_str())
                                                {
                                                    let (artist, artist_list) =
                                                        Self::extract_spotify_artists(tr);

                                                    let duration_ms = tr
                                                        .get("duration_ms")
                                                        .and_then(|d| d.as_u64())
                                                        .unwrap_or(210000);
                                                    let duration_sec = (duration_ms / 1000) as u32;
                                                    let mins = duration_sec / 60;
                                                    let secs = duration_sec % 60;

                                                    let track_cover = tr
                                                        .get("album")
                                                        .and_then(|a| a.get("images"))
                                                        .and_then(|img| img.as_array())
                                                        .and_then(|arr| arr.first())
                                                        .and_then(|f| f.get("url"))
                                                        .and_then(|u| u.as_str())
                                                        .map(|u| u.to_string())
                                                        .or_else(|| cover_url.clone());

                                                    let album_name = tr
                                                        .get("album")
                                                        .and_then(|a| a.get("name"))
                                                        .and_then(|n| n.as_str())
                                                        .map(|n| n.to_string());

                                                    let track_id = tr
                                                        .get("id")
                                                        .and_then(|v| v.as_str())
                                                        .unwrap_or(name);
                                                    let added_at = t_item
                                                        .get("added_at")
                                                        .and_then(|v| v.as_str())
                                                        .map(|s| s.to_string());

                                                    pl_tracks.push(Track {
                                                        id: Some(format!("sp_{}", track_id)),
                                                        t: name.to_string(),
                                                        a: artist,
                                                        d: format!("{}:{:02}", mins, secs),
                                                        album: album_name,
                                                        duration_sec: Some(duration_sec),
                                                        cover_url: track_cover,
                                                        audio_url: None,
                                                        date_added: added_at,
                                                        artists: if artist_list.is_empty() {
                                                            None
                                                        } else {
                                                            Some(artist_list)
                                                        },
                                                        ..Default::default()
                                                    });
                                                }
                                            }
                                        }
                                    }
                                } else {
                                    break;
                                }
                            }

                            playlists.push(crate::models::SpotifyPlaylistResult {
                                title,
                                description,
                                cover_url,
                                tracks: pl_tracks,
                            });
                        }
                    }
                } else {
                    break;
                }
            }
        }

        println!("[Rust:SpotifyWeb] User library summary: profile={:?}, likes={}, playlists={}, saved_albums={}", 
            profile.as_ref().map(|p| p.display_name.as_deref()), likes.len(), playlists.len(), saved_albums.len());

        crate::models::SpotifyUserLibraryData {
            profile,
            likes,
            playlists,
            saved_albums,
        }
    }

    /// Runs a 1-click zero-copy-paste OAuth authorization flow with local HTTP callback listener
    pub async fn start_pkce_auth_flow(
        app: &tauri::AppHandle,
        client: &Client,
        client_id_override: Option<String>,
    ) -> Result<crate::models::SpotifyUserLibraryData, String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // SECURITY — this flow previously used a client_secret compiled into the
        // binary AND had no `state`, so any local process (or a web page that
        // could reach the loopback callback) could inject its own authorization code.
        //
        // A desktop app is a public OAuth client: it must use PKCE and must not
        // hold a secret. `SPOTIFY_CLIENT_ID` is not sensitive (it travels in the
        // authorize URL); only the secret was. Precedence: explicit override
        // (stored app setting) → env → Sonora's public client ID.
        let client_id = client_id_override
            .filter(|v| !v.trim().is_empty())
            .or_else(|| {
                std::env::var("SPOTIFY_CLIENT_ID")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
            })
            .unwrap_or_else(|| crate::spotify_sonora::auth::DEFAULT_CLIENT_ID.to_owned());
        let code_verifier = crate::security::generate_hex(64);
        let code_challenge = {
            use base64::Engine as _;
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(code_verifier.as_bytes());
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
        };
        let expected_state = crate::security::generate_hex(32);
        let redirect_uri = crate::spotify_sonora::auth::DEFAULT_REDIRECT_URI;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:8989")
            .await
            .map_err(|e| {
                format!(
                    "Could not start local auth callback server on port 8989: {}",
                    e
                )
            })?;

        let auth_url = spotify_authorize_url(&client_id, &expected_state, &code_challenge);

        use tauri::Emitter;
        let _ = app.emit("spotify-auth-url", auth_url.clone());

        if let Err(error) = tauri_plugin_opener::open_url(&auth_url, None::<&str>) {
            log::warn!("Could not open the Spotify authorization page: {error}");
        }

        let mut auth_code = String::new();
        let deadline = tokio::time::Instant::now() + tokio::time::Duration::from_secs(120);

        while tokio::time::Instant::now() < deadline {
            let accept_res =
                tokio::time::timeout(tokio::time::Duration::from_secs(10), listener.accept()).await;

            if let Ok(Ok((mut socket, _))) = accept_res {
                let mut buf = [0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req_str = String::from_utf8_lossy(&buf[..n]);

                if req_str.contains("error=") {
                    let response = "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html\r\n\r\n<html><body><h2>Spotify authorization denied.</h2></body></html>";
                    let _ = socket.write_all(response.as_bytes()).await;
                    return Err("Authorization was denied on Spotify.".to_string());
                }

                if req_str.starts_with("GET /login?") {
                    let request_path = req_str
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("");

                    let query_part = request_path.split('?').nth(1).unwrap_or("");
                    let mut code = "";
                    let mut state = "";
                    for pair in query_part.split('&') {
                        if let Some(v) = pair.strip_prefix("code=") {
                            code = v.split('&').next().unwrap_or("");
                        } else if let Some(v) = pair.strip_prefix("state=") {
                            state = v.split('&').next().unwrap_or("");
                        }
                    }

                    // CSRF guard: the callback must echo the state we generated.
                    // Anything else is a request we did not initiate.
                    if state != expected_state {
                        let response = "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html\r\n\r\n<html><body><h2>Invalid authorization state.</h2></body></html>";
                        let _ = socket.write_all(response.as_bytes()).await;
                        continue;
                    }

                    if !code.is_empty() {
                        let html_success = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<!DOCTYPE html><html><head><title>Spotify Connected</title><style>body{background:#121212;color:#1db954;font-family:system-ui,sans-serif;text-align:center;padding-top:60px;}h1{font-size:28px;}p{color:#b3b3b3;}</style></head><body><h1>🟢 Spotify Connected Successfully!</h1><p>Syncing your library now. You can close this tab.</p><script>setTimeout(()=>window.close(),1500);</script></body></html>";
                        let _ = socket.write_all(html_success.as_bytes()).await;
                        let _ = socket.flush().await;
                        auth_code = code.to_string();
                        break;
                    }
                } else {
                    let response = "HTTP/1.1 204 No Content\r\n\r\n";
                    let _ = socket.write_all(response.as_bytes()).await;
                }
            }
        }

        if auth_code.is_empty() {
            return Err(
                "Spotify authorization timed out or authorization code was not received."
                    .to_string(),
            );
        }

        // Exchange code for a user access token using PKCE (no client secret).
        let token_params = [
            ("grant_type", "authorization_code"),
            ("code", auth_code.as_str()),
            ("redirect_uri", redirect_uri),
            ("client_id", client_id.as_str()),
            ("code_verifier", code_verifier.as_str()),
        ];

        let res = client
            .post("https://accounts.spotify.com/api/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .form(&token_params)
            .send()
            .await
            .map_err(|e| format!("Failed to connect to Spotify token endpoint: {}", e))?;

        let status = res.status();
        let json = res
            .json::<serde_json::Value>()
            .await
            .map_err(|e| format!("Failed to parse Spotify token response: {}", e))?;

        if !status.is_success() {
            let err_desc = json
                .get("error_description")
                .and_then(|v| v.as_str())
                .or_else(|| json.get("error").and_then(|v| v.as_str()))
                .unwrap_or("Token exchange failed");
            return Err(format!("Spotify token exchange failed: {}", err_desc));
        }

        let user_token = json
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Spotify did not return an access token.".to_string())?;

        println!(
            "[Rust:SpotifyWeb] Successfully exchanged authorization code for user access token!"
        );

        use tauri::Manager;
        if let Some(state) = app.try_state::<crate::AppState>() {
            state.db.save_setting("spotify_oauth_token", user_token);
            if let Some(rt) = json.get("refresh_token").and_then(|v| v.as_str()) {
                state.db.save_setting("spotify_refresh_token", rt);
                state.db.save_setting("spotify_client_id", &client_id);
                if let Some(exp) = json.get("expires_in").and_then(|v| v.as_u64()) {
                    let exp_at = chrono::Utc::now().timestamp() + exp as i64;
                    state
                        .db
                        .save_setting("spotify_token_expires_at", &exp_at.to_string());
                }
            }
        }

        let library = Self::fetch_user_library(client, user_token).await;
        Ok(library)
    }

    /// Searches Spotify catalog (Tracks, Albums, Artists, Playlists) via Guest token / Client credentials
    pub async fn search_spotify_catalog(
        client: &Client,
        query: &str,
        search_type: Option<&str>,
    ) -> Result<crate::models::SpotifySearchResults, String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(crate::models::SpotifySearchResults::default());
        }

        // Credentials come from the environment (see `spotify_client_credentials`).
        // Empty when unset — callers fall back to anonymous/embed paths.
        let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();

        let token = if let Ok(t) =
            crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                .await
        {
            Some(t)
        } else {
            Self::get_anonymous_token(client).await
        }
        .ok_or_else(|| "Failed to obtain Spotify access token".to_string())?;

        let types = search_type.unwrap_or("track,album,artist,playlist");
        let url = format!(
            "https://api.spotify.com/v1/search?q={}&type={}&limit=20",
            urlencoding::encode(trimmed),
            types
        );

        let json = Self::send_with_rate_limit(client, &url, &token)
            .await
            .ok_or_else(|| "Spotify search request failed".to_string())?;

        let mut tracks = Vec::new();
        let mut albums = Vec::new();
        let mut artists = Vec::new();
        let mut playlists = Vec::new();

        // 1. Tracks
        if let Some(items) = json.pointer("/tracks/items").and_then(|i| i.as_array()) {
            for item in items {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown");
                let (artist, artist_list) = Self::extract_spotify_artists(item);
                let album_name = item
                    .pointer("/album/name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let cover = item
                    .pointer("/album/images/0/url")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                let duration_ms = item
                    .get("duration_ms")
                    .and_then(|d| d.as_u64())
                    .unwrap_or(210000);
                let duration_sec = (duration_ms / 1000) as u32;
                let mins = duration_sec / 60;
                let secs = duration_sec % 60;

                tracks.push(Track {
                    id: Some(format!("sp_{}", id)),
                    t: name.to_string(),
                    a: artist,
                    d: format!("{}:{:02}", mins, secs),
                    album: album_name,
                    duration_sec: Some(duration_sec),
                    cover_url: cover,
                    audio_url: None,
                    date_added: None,
                    artists: if artist_list.is_empty() {
                        None
                    } else {
                        Some(artist_list)
                    },
                    ..Default::default()
                });
            }
        }

        // 2. Albums
        if let Some(items) = json.pointer("/albums/items").and_then(|i| i.as_array()) {
            for item in items {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown Album");
                let (artist, _) = Self::extract_spotify_artists(item);
                let cover = item
                    .pointer("/images/0/url")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                let release_date = item
                    .get("release_date")
                    .and_then(|v| v.as_str())
                    .unwrap_or("2024");
                let year = release_date.split('-').next().unwrap_or("2024");
                let rel_type = item
                    .get("album_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("album");
                let track_count = item
                    .get("total_tracks")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as u32);

                albums.push(crate::models::ArtistAlbumItem {
                    id: format!("sp_{}", id),
                    name: name.to_string(),
                    artist,
                    cover_url: cover.to_string(),
                    release_year: Some(year.to_string()),
                    release_type: Some(rel_type.to_string()),
                    track_count,
                    playcount: None,
                });
            }
        }

        // 3. Artists
        if let Some(items) = json.pointer("/artists/items").and_then(|i| i.as_array()) {
            for item in items {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown Artist");
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                let image = item
                    .pointer("/images/0/url")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let followers = item.pointer("/followers/total").and_then(|v| v.as_u64());
                let listeners_str = followers.map(|f| format!("{} followers", f));

                artists.push(crate::models::SimilarArtistItem {
                    id: format!("sp_{}", id),
                    name: name.to_string(),
                    image: image.to_string(),
                    listeners: listeners_str,
                });
            }
        }

        // 4. Playlists
        if let Some(items) = json.pointer("/playlists/items").and_then(|i| i.as_array()) {
            for item in items {
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Playlist");
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                let cover = item
                    .pointer("/images/0/url")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let owner = item
                    .pointer("/owner/display_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Spotify");

                playlists.push(crate::models::ArtistPlaylistInfo {
                    id: format!("sp_{}", id),
                    title: name.to_string(),
                    subtitle: format!("By {}", owner),
                    cover_url: cover.to_string(),
                });
            }
        }

        let mut results = crate::models::SpotifySearchResults {
            tracks,
            albums,
            artists,
            playlists,
        };
        Self::filter_results_by_relevance(query, &mut results.albums, &mut results.artists);
        Ok(results)
    }

    /// Relevance guard for multi-type Spotify searches: when the query doesn't
    /// match any real artist/album, Spotify's market fallback returns top artists
    /// from the user's region (completely unrelated to the query). Keep an
    /// artist/album only if its name shares at least one meaningful token with
    /// the query (Arabic-aware normalization, no hardcoded data).
    fn filter_results_by_relevance(
        query: &str,
        albums: &mut Vec<crate::models::ArtistAlbumItem>,
        artists: &mut Vec<crate::models::SimilarArtistItem>,
    ) {
        let norm_query = crate::artist_resolver::normalize_arabic_text(query);
        let tokens: Vec<String> = norm_query
            .split_whitespace()
            .map(str::to_string)
            .filter(|t| t.chars().count() >= 3)
            .collect();
        // Skip filtering for very short queries (e.g. "mj", "في") — too aggressive.
        if tokens.is_empty() || norm_query.trim().chars().count() <= 3 {
            return;
        }

        let name_matches = |name: &str| -> bool {
            let norm_name = crate::artist_resolver::normalize_arabic_text(name);
            // full-query containment always counts
            if norm_name.contains(&norm_query)
                || norm_query.contains(&norm_name) && norm_name.chars().count() >= 3
            {
                return true;
            }
            // otherwise at least one significant query token must appear
            tokens.iter().any(|t| norm_name.contains(t.as_str()))
        };

        artists.retain(|a| name_matches(&a.name));
        albums.retain(|al| name_matches(&format!("{} {}", al.name, al.artist)));
    }

    /// Fetches deep Spotify Artist profile, top tracks, and categorized discography
    pub async fn fetch_spotify_artist_discography(
        client: &Client,
        artist_id_or_name: &str,
    ) -> Result<crate::models::ArtistPageData, String> {
        let clean_input = artist_id_or_name.trim();

        // Credentials come from the environment (see `spotify_client_credentials`).
        // Empty when unset — callers fall back to anonymous/embed paths.
        let (client_id, client_secret) = spotify_client_credentials().unwrap_or_default();

        let token = if let Ok(t) =
            crate::spotify::SpotifyService::get_access_token(client, &client_id, &client_secret)
                .await
        {
            Some(t)
        } else {
            Self::get_anonymous_token(client).await
        }
        .ok_or_else(|| "Failed to obtain Spotify access token".to_string())?;

        // Resolve real Spotify artist ID if given an artist name
        let artist_id =
            if clean_input.len() == 22 && clean_input.chars().all(|c| c.is_alphanumeric()) {
                clean_input.to_string()
            } else {
                let search_url = format!(
                    "https://api.spotify.com/v1/search?q={}&type=artist&limit=1",
                    urlencoding::encode(clean_input)
                );
                let s_json = Self::send_with_rate_limit(client, &search_url, &token)
                    .await
                    .ok_or_else(|| "Artist search failed".to_string())?;
                s_json
                    .pointer("/artists/items/0/id")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("No Spotify artist found for '{}'", clean_input))?
                    .to_string()
            };

        // 1. Artist Details
        let artist_url = format!("https://api.spotify.com/v1/artists/{}", artist_id);
        let artist_json = Self::send_with_rate_limit(client, &artist_url, &token)
            .await
            .ok_or_else(|| "Failed to fetch artist details".to_string())?;

        let artist_name = artist_json
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown Artist")
            .to_string();
        let header_image = artist_json
            .pointer("/images/0/url")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let avatar_image = artist_json
            .pointer("/images/1/url")
            .or_else(|| artist_json.pointer("/images/0/url"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let followers = artist_json
            .pointer("/followers/total")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let tags: Vec<String> = artist_json
            .get("genres")
            .and_then(|g| g.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        // 2. Top Tracks
        let top_url = format!(
            "https://api.spotify.com/v1/artists/{}/top-tracks?market=US",
            artist_id
        );
        let mut popular_tracks = Vec::new();
        if let Some(top_json) = Self::send_with_rate_limit(client, &top_url, &token).await {
            if let Some(items) = top_json.get("tracks").and_then(|i| i.as_array()) {
                for item in items {
                    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("Track");
                    let (art, art_list) = Self::extract_spotify_artists(item);
                    let album_name = item
                        .pointer("/album/name")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let cover = item
                        .pointer("/album/images/0/url")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let tid = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                    let duration_ms = item
                        .get("duration_ms")
                        .and_then(|d| d.as_u64())
                        .unwrap_or(210000);
                    let duration_sec = (duration_ms / 1000) as u32;
                    let mins = duration_sec / 60;
                    let secs = duration_sec % 60;

                    popular_tracks.push(Track {
                        id: Some(format!("sp_{}", tid)),
                        t: name.to_string(),
                        a: art,
                        d: format!("{}:{:02}", mins, secs),
                        album: album_name,
                        duration_sec: Some(duration_sec),
                        cover_url: cover,
                        audio_url: None,
                        date_added: None,
                        artists: if art_list.is_empty() {
                            None
                        } else {
                            Some(art_list)
                        },
                        ..Default::default()
                    });
                }
            }
        }

        // 3. Albums & Singles Discography
        let albums_url = format!("https://api.spotify.com/v1/artists/{}/albums?include_groups=album,single,appears_on&limit=50", artist_id);
        let mut all_albums = Vec::new();
        let mut albums_only = Vec::new();
        let mut singles_only = Vec::new();
        let mut appears_on = Vec::new();

        if let Some(alb_json) = Self::send_with_rate_limit(client, &albums_url, &token).await {
            if let Some(items) = alb_json.get("items").and_then(|i| i.as_array()) {
                for item in items {
                    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("Album");
                    let cover = item
                        .pointer("/images/0/url")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default();
                    let alb_id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                    let release_date = item
                        .get("release_date")
                        .and_then(|v| v.as_str())
                        .unwrap_or("2024");
                    let year = release_date.split('-').next().unwrap_or("2024");
                    let group = item
                        .get("album_group")
                        .or_else(|| item.get("album_type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("album");
                    let track_count = item
                        .get("total_tracks")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as u32);

                    let entry = crate::models::ArtistAlbumItem {
                        id: format!("sp_{}", alb_id),
                        name: name.to_string(),
                        artist: artist_name.clone(),
                        cover_url: cover.to_string(),
                        release_year: Some(year.to_string()),
                        release_type: Some(group.to_string()),
                        track_count,
                        playcount: None,
                    };

                    all_albums.push(entry.clone());
                    match group {
                        "album" => albums_only.push(entry),
                        "single" => singles_only.push(entry),
                        "appears_on" => appears_on.push(entry),
                        _ => albums_only.push(entry),
                    }
                }
            }
        }

        // 4. Related Artists
        let related_url = format!(
            "https://api.spotify.com/v1/artists/{}/related-artists",
            artist_id
        );
        let mut similar_artists = Vec::new();
        if let Some(rel_json) = Self::send_with_rate_limit(client, &related_url, &token).await {
            if let Some(items) = rel_json.get("artists").and_then(|i| i.as_array()) {
                for item in items {
                    let name = item
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Artist");
                    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or_default();
                    let image = item
                        .pointer("/images/0/url")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default();
                    let fol = item.pointer("/followers/total").and_then(|v| v.as_u64());

                    similar_artists.push(crate::models::SimilarArtistItem {
                        id: format!("sp_{}", id),
                        name: name.to_string(),
                        image: image.to_string(),
                        listeners: fol.map(|f| format!("{} followers", f)),
                    });
                }
            }
        }

        // 5. Fetch authentic artist biography from Wikipedia / Last.fm
        let bio = Self::fetch_artist_biography(client, &artist_name).await;

        Ok(crate::models::ArtistPageData {
            shelves: Vec::new(),
            id: None,
            name: artist_name.clone(),
            bio,
            monthly_listeners: format!("{} followers", followers),
            playcount: format!("{} followers", followers),
            verified: true,
            header_image,
            avatar_image,
            tags,
            popular_tracks,
            discography: crate::models::ArtistDiscography {
                all: all_albums.clone(),
                popular: all_albums.clone(),
                albums: albums_only,
                singles: singles_only,
            },
            artist_playlists: Vec::new(),
            similar_artists,
            appears_on,
            discovered_on: Vec::new(),
        })
    }

    /// Fetches authentic, high-quality artist biography from Wikipedia and Last.fm
    pub async fn fetch_artist_biography(client: &Client, artist_name: &str) -> String {
        let clean_name = artist_name.trim();
        if clean_name.is_empty() {
            return String::new();
        }

        // 1. Wikipedia Summary API (cleanest, most comprehensive biographical encyclopedic summary)
        let wiki_url = format!(
            "https://en.wikipedia.org/api/rest_v1/page/summary/{}",
            urlencoding::encode(clean_name)
        );
        if let Ok(res) = client
            .get(&wiki_url)
            .header(
                "User-Agent",
                "Sadda/1.0 (music player)",
            )
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    let is_disambig =
                        json.get("type").and_then(|t| t.as_str()) == Some("disambiguation");
                    if !is_disambig {
                        if let Some(extract) = json.get("extract").and_then(|e| e.as_str()) {
                            let trimmed = extract.trim();
                            if trimmed.len() > 30 && !trimmed.contains("may refer to:") {
                                return trimmed.to_string();
                            }
                        }
                    }
                }
            }
        }

        // 2. Wikipedia Search Fallback (for artists with disambiguated titles like "Drake (musician)")
        let search_url = format!("https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={}+musician&format=json&utf8=", urlencoding::encode(clean_name));
        if let Ok(res) = client
            .get(&search_url)
            .header(
                "User-Agent",
                "Sadda/1.0 (music player)",
            )
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    if let Some(first_title) = json
                        .pointer("/query/search/0/title")
                        .and_then(|t| t.as_str())
                    {
                        let sub_wiki = format!(
                            "https://en.wikipedia.org/api/rest_v1/page/summary/{}",
                            urlencoding::encode(first_title)
                        );
                        if let Ok(sub_res) = client
                            .get(&sub_wiki)
                            .header(
                                "User-Agent",
                                "Sadda/1.0 (music player)",
                            )
                            .send()
                            .await
                        {
                            if sub_res.status().is_success() {
                                if let Ok(sub_json) = sub_res.json::<Value>().await {
                                    let is_disambig = sub_json.get("type").and_then(|t| t.as_str())
                                        == Some("disambiguation");
                                    if !is_disambig {
                                        if let Some(extract) =
                                            sub_json.get("extract").and_then(|e| e.as_str())
                                        {
                                            let trimmed = extract.trim();
                                            if trimmed.len() > 30
                                                && !trimmed.contains("may refer to:")
                                            {
                                                return trimmed.to_string();
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Last.fm Artist Bio Fallback
        let lfm_url = format!("https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&artist={}&api_key=4a9f5581a9cdf20a699f540b52a508b0&format=json", urlencoding::encode(clean_name));
        if let Ok(res) = client.get(&lfm_url).send().await {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    let bio_val = json
                        .pointer("/artist/bio/content")
                        .or_else(|| json.pointer("/artist/bio/summary"));
                    if let Some(bio_text) = bio_val.and_then(|b| b.as_str()) {
                        let cleaned = bio_text
                            .replace("<a href=\"https://www.last.fm/music/", "")
                            .replace("Read more on Last.fm", "")
                            .replace("User-contributed text is available under the Creative Commons By-SA License; additional terms may apply.", "")
                            .trim()
                            .to_string();
                        // Strip any remaining HTML tags
                        if let Ok(re) = regex::Regex::new(r"<[^>]*>") {
                            let stripped = re.replace_all(&cleaned, "").to_string();
                            let fin = stripped.trim().to_string();
                            if fin.len() > 20 {
                                return fin;
                            }
                        }
                    }
                }
            }
        }

        String::new()
    }
}
