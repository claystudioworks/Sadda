//! Apple Music scaffold — Sonora parity phase (P11). NO playback yet.
//!
//! This is the data layer Sonora `crates/music/src/apple/{auth,client}.rs`
//! provides for Apple Music: auth (the public web-player bearer token + the
//! account's `media-user-token` cookie) and read-only catalog access over
//! `amp-api.music.apple.com/v1` (search, album, playlist).
//!
//! Playback is deliberately NOT claimed: Apple streams are CENC-encrypted
//! and need a Widevine CDM. That is the entire remaining port — Sonora does
//! it in `music/src/apple/stream.rs` with the `crates/widevine` crate
//! (PSSH from the resolved key id, license via the licensing endpoint,
//! `Cdm::open()` + `accept()` on a blocking task, then the media layer
//! decrypts with the acquired key). Until Sadda ports that path, every
//! `apple_*` track falls back to 30-second previews via
//! [`crate::preview_lookup`], exactly like the other preview-only sources.

use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::Client;

use crate::db::DatabaseManager;
use crate::error::AppError;
use crate::models::Track;
use crate::preview_lookup;

/// The API the web player talks to. Sonora `apple/client.rs` `API` — the
/// *am*p host, not `api.music.apple.com`: the bearer token read off the page
/// is scoped to the former.
const API: &str = "https://amp-api.music.apple.com/v1";

/// What a browser calls itself. Apple's web endpoints answer a browser, and
/// a bare reqwest agent gets a different page. (Sonora `apple/auth.rs`
/// `AGENT`.)
const AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

/// The page carrying the web player's bearer token (Sonora `apple/auth.rs`
/// `PLAYER`).
#[allow(dead_code)] // present for the runtime bearer extraction (`auth` scaffold)
const PLAYER: &str = "https://music.apple.com/";

/// Settings keys mirrored in the frontend settings form.
const SETTING_ENABLED: &str = "apple_enabled";
const SETTING_USER_TOKEN: &str = "apple_user_token";
const SETTING_BEARER: &str = "apple_bearer_token";

/// How many rows one catalog page asks for at a time (Apple's search
/// maximum; Sonora `apple/client.rs` `HITS`).
const HITS: usize = 25;

/// The bearer token this process is using. It is the same for every visitor
/// and lasts months, so it is read once (Sonora `apple/auth.rs` `BEARER`).
static BEARER: OnceLock<Mutex<Option<(Instant, String)>>> = OnceLock::new();

/// Apple Music auth: the public web-player bearer token plus the optional
/// account `media-user-token` cookie. (Sonora `apple/auth.rs`
/// `Credentials`/`bearer`.)
pub struct AppleAuth {
    pub bearer: String,
    pub user_token: Option<String>,
}

impl AppleAuth {
    /// Builds auth from app settings (or the sandbox-friendly env override
    /// `SONORA_APPLE_BEARER_TOKEN` / `SONORA_APPLE_MEDIA_USER_TOKEN`, which
    /// Sonora honours in `apple/auth.rs`).
    pub fn from_db(db: &DatabaseManager) -> Option<Self> {
        if db.get_setting(SETTING_ENABLED).as_deref() != Some("true") {
            return None;
        }
        let bearer = std::env::var("SONORA_APPLE_BEARER_TOKEN")
            .ok()
            .filter(|t| !t.is_empty())
            .or_else(|| {
                db.get_setting(SETTING_BEARER)
                    .filter(|s| !s.trim().is_empty())
            })?;
        let user_token = std::env::var("SONORA_APPLE_MEDIA_USER_TOKEN")
            .ok()
            .filter(|t| !t.is_empty())
            .or_else(|| {
                db.get_setting(SETTING_USER_TOKEN)
                    .filter(|s| !s.trim().is_empty())
            });
        Some(Self { bearer, user_token })
    }

    /// An enabled catalog source can use the public web token without asking
    /// the listener to copy a token from a browser.
    pub async fn from_db_or_scrape(db: &DatabaseManager, http: &Client) -> Option<Self> {
        if db.get_setting(SETTING_ENABLED).as_deref() != Some("true") {
            return None;
        }
        if let Some(auth) = Self::from_db(db) {
            return Some(auth);
        }
        Some(Self {
            bearer: Self::bearer(http).await?,
            user_token: std::env::var("SONORA_APPLE_MEDIA_USER_TOKEN")
                .ok()
                .filter(|s| !s.is_empty())
                .or_else(|| db.get_setting(SETTING_USER_TOKEN).filter(|s| !s.is_empty())),
        })
    }

    /// The web player's bearer token: the stored one, or one read off the
    /// page now (Sonora `apple/auth.rs` `bearer`).
    #[allow(dead_code)] // used once the runtime bearer extraction is wired to a settings flow
    pub async fn bearer(http: &Client) -> Option<String> {
        let cache = BEARER.get_or_init(|| Mutex::new(None));
        if let Some((at, token)) = cache.lock().ok()?.as_ref() {
            if at.elapsed() < Duration::from_secs(50 * 60) {
                return Some(token.clone());
            }
        }
        let token = read_bearer(http).await?;
        log::debug!("[apple] read a bearer token of {} characters", token.len());
        *cache.lock().ok()? = Some((Instant::now(), token.clone()));
        Some(token)
    }

    pub fn invalidate_bearer() {
        if let Some(cache) = BEARER.get() {
            if let Ok(mut cached) = cache.lock() {
                *cached = None;
            }
        }
    }
}

/// Routes deliberately mirror the endpoint families in sync-fm 0.0.6. A
/// frontend caller cannot turn this into an arbitrary HTTP proxy.
pub fn catalog_path(
    resource: &str,
    id: Option<&str>,
    relationship: Option<&str>,
    view: Option<&str>,
) -> Result<String, AppError> {
    let bad = || AppError::InvalidInput("invalid Apple Music catalog route".into());
    let root = match resource {
        "search" => "search",
        "hints" => "search/hints",
        "suggestions" => "search/suggestions",
        "albums" | "artists" | "songs" | "music-videos" => resource,
        _ => return Err(bad()),
    };
    if matches!(resource, "search" | "hints" | "suggestions") {
        return (id.is_none() && relationship.is_none() && view.is_none())
            .then(|| root.to_string())
            .ok_or_else(bad);
    }
    let id = id.ok_or_else(bad)?;
    if id.is_empty()
        || id.len() > 80
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(bad());
    }
    let mut path = format!("{root}/{id}");
    if relationship.is_some() && view.is_some() {
        return Err(bad());
    }
    if let Some(name) = relationship {
        let allowed: &[&str] = match resource {
            "albums" => &["artists", "genres", "library", "record-labels", "tracks"],
            "artists" => &["albums", "genres", "music-videos", "playlists", "station"],
            "songs" => &[
                "albums",
                "artists",
                "composers",
                "genres",
                "library",
                "music-videos",
                "station",
            ],
            "music-videos" => &["albums", "artists", "genres", "library", "songs"],
            _ => unreachable!(),
        };
        if !allowed.contains(&name) {
            return Err(bad());
        }
        path.push('/');
        path.push_str(name);
    }
    if let Some(name) = view {
        let allowed: &[&str] = match resource {
            "albums" => &[
                "appears-on",
                "other-versions",
                "related-albums",
                "related-videos",
            ],
            "artists" => &[
                "appears-on-albums",
                "compilation-albums",
                "featured-albums",
                "featured-music-videos",
                "featured-playlists",
                "full-albums",
                "latest-release",
                "live-albums",
                "similar-artists",
                "singles",
                "top-music-videos",
                "top-songs",
            ],
            "music-videos" => &["more-by-artist", "more-in-genre"],
            _ => &[],
        };
        if !allowed.contains(&name) {
            return Err(bad());
        }
        path.push_str("/view/");
        path.push_str(name);
    }
    Ok(path)
}

/// Reads the token off music.apple.com: out of the page itself, or out of
/// the script bundle the page names. Apple has moved it between the two, so
/// both are tried before giving up. (Sonora `apple/auth.rs` `read_bearer`.)
#[allow(dead_code)] // exercises `AppleAuth::bearer`; covered by unit tests
async fn read_bearer(http: &Client) -> Option<String> {
    let html = http
        .get(PLAYER)
        .header(reqwest::header::USER_AGENT, AGENT)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;

    if let Some(token) = jwt(&html) {
        return Some(token.to_owned());
    }
    let path = bundle(&html)?;
    let script = http
        .get(format!("https://music.apple.com{path}"))
        .header(reqwest::header::USER_AGENT, AGENT)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;
    jwt(&script).map(str::to_owned)
}

/// The path of the script bundle the page names, `/assets/index~<hash>.js`.
#[allow(dead_code)] // bearer-extraction scaffold; unit-tested
fn bundle(html: &str) -> Option<&str> {
    let at = html.find("/assets/index")?;
    let rest = &html[at..];
    let end = rest.find(".js")? + ".js".len();
    let path = rest.get(..end)?;
    (!path["/assets/".len()..].contains('/')).then_some(path)
}

/// The first JWT in a body: three dot-separated base64url runs starting with
/// the `eyJ` that a JSON header always encodes to. (Sonora `apple/auth.rs`
/// `jwt`.)
#[allow(dead_code)] // bearer-extraction scaffold; unit-tested
fn jwt(body: &str) -> Option<&str> {
    let mut from = 0usize;
    while let Some(at) = body[from..].find("eyJ") {
        let start = from + at;
        let len = body[start..]
            .chars()
            .take_while(|letter| {
                letter.is_ascii_alphanumeric() || matches!(letter, '-' | '_' | '.')
            })
            .count();
        let token = &body[start..start + len];
        if token.matches('.').count() == 2 && token.len() >= 100 {
            return Some(token);
        }
        from = start + 3;
    }
    None
}

/// One hit row of a search/listing (`songs`, `albums`, `playlists`).
#[derive(Debug, Clone, Serialize)]
pub struct AppleAlbum {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub track_count: Option<u32>,
    pub release_date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApplePlaylist {
    pub id: String,
    pub name: String,
    pub curator: String,
    pub cover_url: Option<String>,
    pub track_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppleArtist {
    pub id: String,
    pub name: String,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppleMusicVideo {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct AppleSearchResults {
    pub songs: Vec<Track>,
    pub albums: Vec<AppleAlbum>,
    pub playlists: Vec<ApplePlaylist>,
    pub artists: Vec<AppleArtist>,
    pub music_videos: Vec<AppleMusicVideo>,
}

/// Read-only `amp-api.music.apple.com/v1` client. Where Sadda's other
/// clients take a `(server, user, pass)` triple, Apple carries the two
/// tokens from [`AppleAuth`] plus a storefront (default `us`).
pub struct AppleClient {
    pub http: Client,
    pub auth: AppleAuth,
    pub storefront: String,
}

impl AppleClient {
    pub fn new(http: Client, auth: AppleAuth, storefront: Option<String>) -> Self {
        Self {
            http,
            auth,
            storefront: storefront
                .filter(|s| s.len() == 2 && s.bytes().all(|c| c.is_ascii_alphabetic()))
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "us".to_string()),
        }
    }

    fn request(&self, path: &str) -> reqwest::RequestBuilder {
        let mut req = self
            .http
            .get(format!("{API}/{path}"))
            .header(reqwest::header::USER_AGENT, AGENT)
            .header("Authorization", format!("Bearer {}", self.auth.bearer))
            .header("Origin", "https://music.apple.com");
        // The account token: catalog browse works without it, but a signed-in
        // user's library-scoped rows need the proof cookie.
        if let Some(token) = self.auth.user_token.as_deref() {
            req = req.header("Media-User-Token", token);
        }
        req
    }

    /// Raw catalog response for the typed frontend bridge. Query keys remain
    /// data, so Apple options such as fields[songs] and include[artists] work.
    pub async fn catalog_json(
        &self,
        resource: &str,
        id: Option<&str>,
        relationship: Option<&str>,
        view: Option<&str>,
        query: &BTreeMap<String, String>,
    ) -> Result<serde_json::Value, AppError> {
        let path = catalog_path(resource, id, relationship, view)?;
        if query.len() > 30
            || query
                .iter()
                .any(|(k, v)| k.is_empty() || k.len() > 80 || v.len() > 1500)
        {
            return Err(AppError::InvalidInput(
                "invalid Apple Music query options".into(),
            ));
        }
        if matches!(resource, "search" | "hints" | "suggestions")
            && query.get("term").is_none_or(|term| term.trim().is_empty())
        {
            return Err(AppError::InvalidInput(
                "Apple Music search term is required".into(),
            ));
        }
        let url_path = format!("catalog/{}/{}", self.storefront, path);
        let response = self
            .request(&url_path)
            .query(query)
            .send()
            .await
            .map_err(AppError::from)?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            AppleAuth::invalidate_bearer();
        }
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(serde_json::json!({"data": []}));
        }
        let response = response.error_for_status().map_err(AppError::from)?;
        response.json().await.map_err(AppError::from)
    }

    pub async fn verify_token(&self) -> Result<bool, AppError> {
        let response = self.request("test").send().await.map_err(AppError::from)?;
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            AppleAuth::invalidate_bearer();
        }
        Ok(response.status().is_success())
    }

    /// Catalog search across songs/albums/playlists. Mirrors Sonora
    /// `apple/client.rs` search surface (`/catalog/{storefront}/search`).
    pub async fn search(&self, term: &str) -> AppleSearchResults {
        let mut out = AppleSearchResults::default();
        let term = term.trim();
        if term.is_empty() {
            return out;
        }
        let res = match self
            .request(&format!("catalog/{}/search", self.storefront))
            .query(&[
                ("term", term),
                ("types", "songs,albums,artists,playlists,music-videos"),
                ("limit", &HITS.to_string()),
            ])
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                log::warn!("[apple] search '{term}' failed: {e}");
                return out;
            }
        };
        if !res.status().is_success() {
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                AppleAuth::invalidate_bearer();
            }
            log::warn!("[apple] search {} -> {}", term, res.status());
            return out;
        }
        let json: Option<serde_json::Value> = res.json().await.ok();
        let Some(json) = json else {
            return out;
        };
        let Some(results) = json.get("results") else {
            return out;
        };
        if let Some(songs) = results.pointer("/songs/data").and_then(|v| v.as_array()) {
            for s in songs {
                if let Some(track) = self.song(s) {
                    out.songs.push(track);
                }
            }
        }
        if let Some(albums) = results.pointer("/albums/data").and_then(|v| v.as_array()) {
            for a in albums {
                out.albums.push(self.album_at(a));
            }
        }
        if let Some(playlists) = results
            .pointer("/playlists/data")
            .and_then(|v| v.as_array())
        {
            for p in playlists {
                out.playlists.push(self.playlist_at(p));
            }
        }
        if let Some(artists) = results.pointer("/artists/data").and_then(|v| v.as_array()) {
            for a in artists {
                let attrs = &a["attributes"];
                if let (Some(id), Some(name)) = (a["id"].as_str(), attrs["name"].as_str()) {
                    out.artists.push(AppleArtist {
                        id: id.to_string(),
                        name: name.to_string(),
                        image_url: attrs
                            .pointer("/artwork/url")
                            .and_then(|v| v.as_str())
                            .and_then(artwork_url),
                    });
                }
            }
        }
        if let Some(videos) = results
            .pointer("/music-videos/data")
            .and_then(|v| v.as_array())
        {
            for v in videos {
                let attrs = &v["attributes"];
                if let (Some(id), Some(name)) = (v["id"].as_str(), attrs["name"].as_str()) {
                    out.music_videos.push(AppleMusicVideo {
                        id: id.to_string(),
                        name: name.to_string(),
                        artist: attrs["artistName"].as_str().unwrap_or("").to_string(),
                        cover_url: attrs
                            .pointer("/artwork/url")
                            .and_then(|v| v.as_str())
                            .and_then(artwork_url),
                    });
                }
            }
        }
        out
    }

    /// One album with its tracks (`/catalog/{storefront}/albums/{id}`
    /// + `include=tracks`). Sonora `apple/client.rs` `album` surface.
    pub async fn album_tracks(&self, album_id: &str) -> Vec<Track> {
        let res = match self
            .request(&format!("catalog/{}/albums/{album_id}", self.storefront))
            .query(&[("include", "tracks")])
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                log::warn!("[apple] album {album_id} failed: {e}");
                return Vec::new();
            }
        };
        if !res.status().is_success() {
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                AppleAuth::invalidate_bearer();
            }
            log::warn!("[apple] album {album_id} -> {}", res.status());
            return Vec::new();
        }
        let json: Option<serde_json::Value> = res.json().await.ok();
        let Some(json) = json else {
            return Vec::new();
        };
        let Some(data) = json.get("data").and_then(|v| v.as_array()) else {
            return Vec::new();
        };
        let Some(album) = data.first() else {
            return Vec::new();
        };
        let album_name = album
            .pointer("/attributes/name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cover = album
            .pointer("/attributes/artwork/url")
            .and_then(|v| v.as_str())
            .and_then(artwork_url);
        let Some(tracks) = album
            .pointer("/relationships/tracks/data")
            .and_then(|v| v.as_array())
        else {
            return Vec::new();
        };
        tracks
            .iter()
            .filter_map(|t| self.song_with_album(t, &album_name, cover.as_deref()))
            .collect()
    }

    /// One playlist with its tracks (`/catalog/{storefront}/playlists/{id}`
    /// + `include=tracks`). Sonora `apple/client.rs` playlist surface.
    pub async fn playlist_tracks(&self, playlist_id: &str) -> Vec<Track> {
        let res = match self
            .request(&format!(
                "catalog/{}/playlists/{playlist_id}",
                self.storefront
            ))
            .query(&[("include", "tracks")])
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                log::warn!("[apple] playlist {playlist_id} failed: {e}");
                return Vec::new();
            }
        };
        if !res.status().is_success() {
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                AppleAuth::invalidate_bearer();
            }
            log::warn!("[apple] playlist {playlist_id} -> {}", res.status());
            return Vec::new();
        }
        let json: Option<serde_json::Value> = res.json().await.ok();
        let Some(json) = json else {
            return Vec::new();
        };
        let Some(data) = json.get("data").and_then(|v| v.as_array()) else {
            return Vec::new();
        };
        let Some(playlist) = data.first() else {
            return Vec::new();
        };
        let playlist_name = playlist
            .pointer("/attributes/name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cover = playlist
            .pointer("/attributes/artwork/url")
            .and_then(|v| v.as_str())
            .and_then(artwork_url);
        let Some(tracks) = playlist
            .pointer("/relationships/tracks/data")
            .and_then(|v| v.as_array())
        else {
            return Vec::new();
        };
        tracks
            .iter()
            .filter_map(|t| self.song_with_album(t, &playlist_name, cover.as_deref()))
            .collect()
    }

    /// A `song` resource → Sadda `Track` (`apple_<id>` namespace), with the
    /// preview URL as the audio source. Full-stream playback is NOT claimed
    /// (CDM TODO — see module docs).
    fn song(&self, song: &serde_json::Value) -> Option<Track> {
        self.song_with_album(song, "", None)
    }

    fn song_with_album(
        &self,
        song: &serde_json::Value,
        album_fallback: &str,
        cover_fallback: Option<&str>,
    ) -> Option<Track> {
        let id = song.get("id").and_then(|v| v.as_str())?;
        let attrs = song.get("attributes")?;
        let name = attrs.get("name").and_then(|v| v.as_str())?;
        if id.is_empty() || name.is_empty() {
            return None;
        }
        let artist = attrs
            .get("artistName")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown Artist")
            .to_string();
        let album = attrs
            .get("albumName")
            .and_then(|v| v.as_str())
            .filter(|a| !a.is_empty())
            .map(str::to_string)
            .or_else(|| (!album_fallback.is_empty()).then(|| album_fallback.to_string()));
        let dur = attrs
            .get("durationInMillis")
            .and_then(|v| v.as_u64())
            .map(|ms| ms / 1000)
            .unwrap_or(0);
        let cover = attrs
            .pointer("/artwork/url")
            .and_then(|v| v.as_str())
            .and_then(artwork_url)
            .or_else(|| cover_fallback.map(str::to_string));
        // Official 30s preview when the catalog row carries one, else the
        // keyless preview lookup — the same fallback every Sadda source has.
        let preview = attrs
            .pointer("/previews/0/url")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .filter(|u| !u.is_empty());
        let mut track = Track {
            id: Some(format!("apple_{id}")),
            t: name.to_string(),
            a: artist,
            d: format!("{}:{:02}", dur / 60, dur % 60),
            album,
            duration_sec: Some(dur as u32),
            cover_url: cover,
            audio_url: None,
            isrc: attrs
                .get("isrc")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            album_id: song
                .pointer("/relationships/albums/data/0/id")
                .and_then(|v| v.as_str())
                .map(|s| format!("apple_album_{s}")),
            artist_id: song
                .pointer("/relationships/artists/data/0/id")
                .and_then(|v| v.as_str())
                .map(|s| format!("apple_artist_{s}")),
            external_url: attrs
                .get("url")
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("https://music.apple.com/"))
                .map(str::to_string),
            ..Default::default()
        };
        if let Some(url) = preview {
            track.audio_url = Some(url);
        }
        Some(track)
    }

    fn album_at(&self, album: &serde_json::Value) -> AppleAlbum {
        let attrs = album.get("attributes").cloned().unwrap_or_default();
        AppleAlbum {
            id: album
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            name: attrs
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            artist: attrs
                .get("artistName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            cover_url: attrs
                .pointer("/artwork/url")
                .and_then(|v| v.as_str())
                .and_then(artwork_url),
            track_count: attrs
                .get("trackCount")
                .and_then(|v| v.as_u64())
                .map(|c| c as u32),
            release_date: attrs
                .get("releaseDate")
                .and_then(|v| v.as_str())
                .map(str::to_string),
        }
    }

    fn playlist_at(&self, playlist: &serde_json::Value) -> ApplePlaylist {
        let attrs = playlist.get("attributes").cloned().unwrap_or_default();
        ApplePlaylist {
            id: playlist
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            name: attrs
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            curator: attrs
                .get("curatorName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            cover_url: attrs
                .pointer("/artwork/url")
                .and_then(|v| v.as_str())
                .and_then(artwork_url),
            track_count: attrs
                .get("trackCount")
                .and_then(|v| v.as_u64())
                .map(|c| c as u32),
        }
    }
}

/// Apple artwork URLs carry `{w}x{h}bb` placeholders; resolution 300 is what
/// the web player asks for.
fn artwork_url(url: &str) -> Option<String> {
    Some(url.replace("{w}", "300").replace("{h}", "300"))
}

/// Playback status: NOT available. The entire remaining gap is Widevine
/// (CENC), ported in Sonora by `music/src/apple/stream.rs` +
/// `crates/widevine`; the preview fallback in [`AppleClient::song_with_album`]
/// keeps browse usable until then. Do not claim playback here.
pub fn playback_status() -> crate::spotify_playback::SpotifyPlaybackStatus {
    crate::spotify_playback::SpotifyPlaybackStatus {
        available: false,
        mode: "preview-only".to_string(),
        reason: "Apple Music full-stream playback needs the Widevine CDM (CENC) port — cf. sonora music/src/apple/stream.rs + crates/widevine (PSSH from key id, licensing endpoint, Cdm::open/accept). Until then tracks resolve metadata + 30s previews.".to_string(),
        needs_premium: false,
    }
}

/// Preview fallback shared by the Apple commands: the `apple_` prefix is
/// echoed so the caller can decide whether a row already carries a preview.
pub async fn ensure_preview(client: &Client, track: &mut Track, title: &str, artist: &str) {
    if track
        .audio_url
        .as_deref()
        .filter(|u| !u.is_empty())
        .is_some()
    {
        return;
    }
    if let Some(url) = preview_lookup::preview_url(client, title, artist, track.duration_sec).await
    {
        track.audio_url = Some(url);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_script_bundle_the_page_names() {
        let html = r#"<script src="/assets/index~abc123.js" type="module">"#;
        assert_eq!(bundle(html), Some("/assets/index~abc123.js"));
        assert_eq!(
            bundle(r#"<script crossorigin src="/assets/index-a1b2.js">"#),
            Some("/assets/index-a1b2.js")
        );
        assert_eq!(bundle("<html></html>"), None);
    }

    #[test]
    fn finds_a_jwt_and_ignores_a_short_match() {
        let token = format!(
            "eyJ{}.{}.{}",
            "a".repeat(60),
            "b".repeat(60),
            "c".repeat(60)
        );
        let body = format!("var t=\"eyJshort.a.b\",u=\"{token}\";");
        assert_eq!(jwt(&body), Some(token.as_str()));
        assert_eq!(jwt("nothing here"), None);
    }

    #[test]
    fn artwork_placeholders_resolve_to_300() {
        let url = "https://is1-ssl.mzstatic.com/image/thumb/x/{w}x{h}bb.jpg";
        assert_eq!(
            artwork_url(url).as_deref(),
            Some("https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg")
        );
    }

    #[test]
    fn catalog_routes_cover_the_shipped_endpoint_families() {
        assert_eq!(catalog_path("search", None, None, None).unwrap(), "search");
        assert_eq!(
            catalog_path("hints", None, None, None).unwrap(),
            "search/hints"
        );
        assert_eq!(
            catalog_path("suggestions", None, None, None).unwrap(),
            "search/suggestions"
        );
        assert_eq!(
            catalog_path("artists", Some("909253"), None, Some("top-songs")).unwrap(),
            "artists/909253/view/top-songs"
        );
        assert_eq!(
            catalog_path("albums", Some("310730204"), Some("tracks"), None).unwrap(),
            "albums/310730204/tracks"
        );
        assert_eq!(
            catalog_path("songs", Some("1468058165"), Some("artists"), None).unwrap(),
            "songs/1468058165/artists"
        );
        assert_eq!(
            catalog_path(
                "music-videos",
                Some("1440936011"),
                None,
                Some("more-by-artist")
            )
            .unwrap(),
            "music-videos/1440936011/view/more-by-artist"
        );
    }

    #[test]
    fn catalog_routes_refuse_unshipped_or_unsafe_paths() {
        assert!(catalog_path("stations", Some("1"), None, None).is_err());
        assert!(catalog_path("albums", Some("../me"), None, None).is_err());
        assert!(catalog_path("songs", Some("1"), Some("../me"), None).is_err());
        assert!(catalog_path("songs", Some("1"), None, Some("top-songs")).is_err());
        assert!(catalog_path("albums", Some("1"), Some("tracks"), Some("related-albums")).is_err());
    }

    #[test]
    fn storefront_is_always_a_two_letter_catalog_segment() {
        let auth = || AppleAuth {
            bearer: "token".into(),
            user_token: None,
        };
        assert_eq!(
            AppleClient::new(Client::new(), auth(), Some("EG".into())).storefront,
            "eg"
        );
        assert_eq!(
            AppleClient::new(Client::new(), auth(), Some("../me".into())).storefront,
            "us"
        );
    }

    #[test]
    fn song_resource_keeps_catalog_links_and_preview() {
        let client = AppleClient::new(
            Client::new(),
            AppleAuth {
                bearer: "token".into(),
                user_token: None,
            },
            None,
        );
        let song = serde_json::json!({
            "id": "1468058165",
            "attributes": {
                "name": "Song", "artistName": "Artist", "albumName": "Album",
                "durationInMillis": 187000, "isrc": "USAAA0000001",
                "previews": [{"url": "https://audio-ssl.itunes.apple.com/preview.m4a"}]
            },
            "relationships": {
                "albums": {"data": [{"id": "310730204"}]},
                "artists": {"data": [{"id": "909253"}]}
            }
        });
        let track = client.song(&song).unwrap();
        assert_eq!(track.id.as_deref(), Some("apple_1468058165"));
        assert_eq!(track.duration_sec, Some(187));
        assert_eq!(track.album_id.as_deref(), Some("apple_album_310730204"));
        assert_eq!(track.artist_id.as_deref(), Some("apple_artist_909253"));
        assert_eq!(track.isrc.as_deref(), Some("USAAA0000001"));
        assert!(track.audio_url.as_deref().unwrap().contains("preview.m4a"));
    }
}
