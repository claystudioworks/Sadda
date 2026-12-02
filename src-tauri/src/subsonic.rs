//! Subsonic / OpenSubsonic (Navidrome, Gonic, Airsonic) source — Sonora parity.
//!
//! Raw REST instead of the `opensubsonic` crate: the token-auth handshake,
//! envelope shape and cover/stream URL signing are a few lines, and raw calls
//! avoid any crate-API drift. Endpoints mirror what Sonora
//! `crates/music/src/subsonic/client.rs` uses (`search3`, `getArtists`,
//! `getArtist`, `getAlbum`, stream + cover-art URLs).
//!
//! Auth: per-request random salt + `t = md5(password + salt)` (Subsonic token
//! auth — password never travels). `v=1.16.1`, `c=Sadda`, `f=json`.
//! Track ids are namespaced `sub_<id>` so the tiered resolver routes them
//! here without fuzzy search.

use reqwest::Client;
use serde::Deserialize;

use crate::db::DatabaseManager;
use crate::models::{SearchAlbum, SearchArtist, Track};

const API_VERSION: &str = "1.16.1";
const CLIENT_NAME: &str = "Sadda";

pub fn creds(db: &DatabaseManager) -> Option<(String, String, String)> {
    let enabled = db.get_setting("subsonic_enabled").unwrap_or_default() == "true";
    if !enabled {
        return None;
    }
    let server = db
        .get_setting("subsonic_server")
        .filter(|s| !s.trim().is_empty())?;
    let user = db
        .get_setting("subsonic_user")
        .filter(|s| !s.trim().is_empty())?;
    // Password lives in the OS keychain (DatabaseManager::get_setting handles
    // the keychain and the headless SQLite fallback).
    let pass = db.get_setting("subsonic_pass").filter(|s| !s.is_empty())?;
    Some((server.trim_end_matches('/').to_string(), user, pass))
}

fn salt() -> String {
    // Uniqueness per request is all Subsonic needs from a salt; a process
    // counter + nanos avoids pulling a rand crate for 12 characters.
    use std::sync::atomic::{AtomicU64, Ordering};
    static CTR: AtomicU64 = AtomicU64::new(0);
    let n = CTR.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    format!(
        "{:016x}{:016x}",
        (t as u64) ^ (std::process::id() as u64).wrapping_mul(0x9e3779b1u64),
        n
    )[..12]
        .to_string()
}

fn token(pass: &str, salt: &str) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(format!("{pass}{salt}").as_bytes());
    hex::encode(h.finalize())
}

fn base(server: &str, user: &str, pass: &str, method: &str) -> (String, Vec<(String, String)>) {
    let s = salt();
    let t = token(pass, &s);
    (
        format!("{server}/rest/{method}"),
        vec![
            ("u".to_string(), user.to_string()),
            ("t".to_string(), t),
            ("s".to_string(), s),
            ("v".to_string(), API_VERSION.to_string()),
            ("c".to_string(), CLIENT_NAME.to_string()),
            ("f".to_string(), "json".to_string()),
        ],
    )
}

async fn call(
    client: &Client,
    server: &str,
    user: &str,
    pass: &str,
    method: &str,
    extra: &[(&str, &str)],
) -> Option<serde_json::Value> {
    let (url, mut q) = base(server, user, pass, method);
    for (k, v) in extra {
        q.push((k.to_string(), v.to_string()));
    }
    let res = client.get(&url).query(&q).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let json: serde_json::Value = res.json().await.ok()?;
    let inner = json.get("subsonic-response")?;
    if inner.get("status").and_then(|v| v.as_str()) != Some("ok") {
        return None;
    }
    Some(inner.clone())
}

#[derive(Deserialize, Default)]
struct Song {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    duration: u64,
    #[serde(rename = "coverArt")]
    #[serde(default)]
    cover_art: Option<String>,
}

fn cover_url(server: &str, user: &str, pass: &str, id: &str) -> Option<String> {
    if id.is_empty() {
        return None;
    }
    let s = salt();
    let t = token(pass, &s);
    Some(format!(
        "{server}/rest/getCoverArt.view?u={user}&t={t}&s={s}&v={API_VERSION}&c={CLIENT_NAME}&f=json&id={id}"
    ))
}

pub fn stream_url(server: &str, user: &str, pass: &str, id: &str) -> String {
    let s = salt();
    let t = token(pass, &s);
    format!(
        "{server}/rest/stream.view?u={user}&t={t}&s={s}&v={API_VERSION}&c={CLIENT_NAME}&id={id}"
    )
}

fn song_to_track(server: &str, user: &str, pass: &str, s: &Song) -> Option<Track> {
    if s.id.is_empty() || s.title.is_empty() {
        return None;
    }
    let dur = s.duration as u32;
    Some(Track {
        id: Some(format!("sub_{}", s.id)),
        t: s.title.clone(),
        a: if s.artist.is_empty() {
            "Unknown Artist".to_string()
        } else {
            s.artist.clone()
        },
        d: format!("{}:{:02}", dur / 60, dur % 60),
        album: if s.album.is_empty() {
            None
        } else {
            Some(s.album.clone())
        },
        duration_sec: Some(dur),
        cover_url: s
            .cover_art
            .as_deref()
            .and_then(|c| cover_url(server, user, pass, c)),
        audio_url: None,
        date_added: None,
        played_at: None,
        ..Default::default()
    })
}

pub struct SubsonicService;

/// A playlists row (`getPlaylists.view`), mirroring Sonora
/// `subsonic/client.rs` `playlists()` / `MusicApi::playlists`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SubsonicPlaylist {
    pub id: String,
    pub name: String,
    pub song_count: u32,
    pub duration_sec: u64,
    pub cover_url: Option<String>,
    pub changed: Option<String>,
}

/// One playlist opened (`getPlaylist.view`), with its tracks already in the
/// Sadda `sub_<id>` namespace so the tiered resolver routes them here.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SubsonicPlaylistDetail {
    pub id: String,
    pub name: String,
    pub song_count: u32,
    pub duration_sec: u64,
    pub cover_url: Option<String>,
    pub tracks: Vec<Track>,
}

/// Starred songs/albums/artists (`getStarred2.view`). Sonora
/// `subsonic/client.rs` reads the same surface for its “liked” rows.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct SubsonicStarred {
    pub songs: Vec<Track>,
    pub albums: Vec<SearchAlbum>,
    pub artists: Vec<SearchArtist>,
}

impl SubsonicService {
    pub async fn ping(client: &Client, server: &str, user: &str, pass: &str) -> bool {
        call(client, server, user, pass, "ping.view", &[])
            .await
            .is_some()
    }

    pub async fn search(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        query: &str,
    ) -> Vec<Track> {
        let Some(json) = call(
            client,
            server,
            user,
            pass,
            "search3.view",
            &[
                ("query", query),
                ("songCount", "25"),
                ("artistCount", "0"),
                ("albumCount", "0"),
            ],
        )
        .await
        else {
            return Vec::new();
        };
        let songs: Vec<Song> = json
            .pointer("/searchResult3/song")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        songs
            .iter()
            .filter_map(|s| song_to_track(server, user, pass, s))
            .collect()
    }

    pub async fn artists(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
    ) -> Vec<SearchArtist> {
        let Some(json) = call(client, server, user, pass, "getArtists.view", &[]).await else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if let Some(indexes) = json.pointer("/artists/index").and_then(|v| v.as_array()) {
            for index in indexes {
                if let Some(arr) = index.get("artist").and_then(|v| v.as_array()) {
                    for a in arr {
                        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if name.is_empty() {
                            continue;
                        }
                        out.push(SearchArtist {
                            id: a.get("id").and_then(|v| v.as_str()).map(str::to_string),
                            name: name.to_string(),
                            image: a
                                .get("coverArt")
                                .and_then(|v| v.as_str())
                                .and_then(|c| cover_url(server, user, pass, c))
                                .unwrap_or_default(),
                            listeners: None,
                            followers: None,
                            popularity: None,
                            score: 0.0,
                        });
                    }
                }
            }
        }
        out
    }

    pub async fn artist_albums(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        artist_id: &str,
    ) -> Vec<SearchAlbum> {
        let Some(json) = call(
            client,
            server,
            user,
            pass,
            "getArtist.view",
            &[("id", artist_id)],
        )
        .await
        else {
            return Vec::new();
        };
        let albums: Vec<serde_json::Value> = json
            .pointer("/artist/album")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        albums
            .into_iter()
            .map(|a| SearchAlbum {
                id: a
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                name: a
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                artist: a
                    .get("artist")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                cover_url: a
                    .get("coverArt")
                    .and_then(|v| v.as_str())
                    .and_then(|c| cover_url(server, user, pass, c))
                    .unwrap_or_default(),
                release_year: a
                    .get("year")
                    .and_then(|v| v.as_u64())
                    .map(|y| y.to_string()),
                release_type: Some("Album".to_string()),
                track_count: a
                    .get("songCount")
                    .and_then(|v| v.as_u64())
                    .map(|c| c as u32),
                score: 0.0,
            })
            .filter(|a| !a.name.is_empty())
            .collect()
    }

    /// Report a finished listen (`scrobble.view?submission=true`) — Sonora
    /// `MusicApi::report/played` parity for self-hosted servers.
    pub async fn scrobble(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        track_id: &str,
        played_at_ms: u64,
    ) -> bool {
        call(
            client,
            server,
            user,
            pass,
            "scrobble.view",
            &[
                ("id", track_id),
                ("time", &played_at_ms.to_string()),
                ("submission", "true"),
            ],
        )
        .await
        .is_some()
    }

    pub async fn album_tracks(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        album_id: &str,
    ) -> Vec<Track> {
        let Some(json) = call(
            client,
            server,
            user,
            pass,
            "getAlbum.view",
            &[("id", album_id)],
        )
        .await
        else {
            return Vec::new();
        };
        let songs: Vec<Song> = json
            .pointer("/album/song")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        songs
            .iter()
            .filter_map(|s| song_to_track(server, user, pass, s))
            .collect()
    }

    /// The user's playlists (`getPlaylists.view`), mirroring Sonora
    /// `subsonic/client.rs` `playlists()`.
    pub async fn playlists(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
    ) -> Vec<SubsonicPlaylist> {
        let Some(json) = call(client, server, user, pass, "getPlaylists.view", &[]).await else {
            return Vec::new();
        };
        let rows: Vec<serde_json::Value> = json
            .pointer("/playlists/playlist")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        rows.into_iter()
            .filter_map(|p| {
                let id = p.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if id.is_empty() || name.is_empty() {
                    return None;
                }
                Some(SubsonicPlaylist {
                    id: id.to_string(),
                    name: name.to_string(),
                    song_count: p.get("songCount").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
                    duration_sec: p.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
                    cover_url: p
                        .get("coverArt")
                        .and_then(|v| v.as_str())
                        .and_then(|c| cover_url(server, user, pass, c)),
                    changed: p
                        .get("changed")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                })
            })
            .collect()
    }

    /// One playlist with its tracks (`getPlaylist.view`). Sonora
    /// `subsonic/client.rs` `playlist()`/`playlist_tracks` surface.
    pub async fn playlist_tracks(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        playlist_id: &str,
    ) -> Option<SubsonicPlaylistDetail> {
        let json = call(
            client,
            server,
            user,
            pass,
            "getPlaylist.view",
            &[("id", playlist_id)],
        )
        .await?;
        let row = json.get("playlist")?;
        let songs: Vec<Song> = row
            .get("entry")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let id = row
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        Some(SubsonicPlaylistDetail {
            id,
            name: row
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            song_count: row
                .get("songCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(songs.len() as u64) as u32,
            duration_sec: row.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
            cover_url: row
                .get("coverArt")
                .and_then(|v| v.as_str())
                .and_then(|c| cover_url(server, user, pass, c)),
            tracks: songs
                .iter()
                .filter_map(|s| song_to_track(server, user, pass, s))
                .collect(),
        })
    }

    /// Starred songs, albums and artists (`getStarred2.view`), mirroring the
    /// surface Sonora `subsonic/client.rs` `liked_songs`/`liked_albums`/
    /// `liked_artists` read for its “starred” rows.
    pub async fn starred(client: &Client, server: &str, user: &str, pass: &str) -> SubsonicStarred {
        let Some(json) = call(client, server, user, pass, "getStarred2.view", &[]).await else {
            return SubsonicStarred::default();
        };
        let mut out = SubsonicStarred::default();
        let songs: Vec<Song> = json
            .pointer("/starred2/song")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        out.songs = songs
            .iter()
            .filter_map(|s| song_to_track(server, user, pass, s))
            .collect();
        if let Some(albums) = json.pointer("/starred2/album").and_then(|v| v.as_array()) {
            for a in albums {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() {
                    continue;
                }
                out.albums.push(SearchAlbum {
                    id: a
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    name: name.to_string(),
                    artist: a
                        .get("artist")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    cover_url: a
                        .get("coverArt")
                        .and_then(|v| v.as_str())
                        .and_then(|c| cover_url(server, user, pass, c))
                        .unwrap_or_default(),
                    release_year: a
                        .get("year")
                        .and_then(|v| v.as_u64())
                        .map(|y| y.to_string()),
                    release_type: Some("Album".to_string()),
                    track_count: a
                        .get("songCount")
                        .and_then(|v| v.as_u64())
                        .map(|c| c as u32),
                    score: 0.0,
                });
            }
        }
        if let Some(artists) = json.pointer("/starred2/artist").and_then(|v| v.as_array()) {
            for a in artists {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() {
                    continue;
                }
                out.artists.push(SearchArtist {
                    id: a.get("id").and_then(|v| v.as_str()).map(str::to_string),
                    name: name.to_string(),
                    image: a
                        .get("coverArt")
                        .and_then(|v| v.as_str())
                        .and_then(|c| cover_url(server, user, pass, c))
                        .unwrap_or_default(),
                    listeners: None,
                    followers: None,
                    popularity: None,
                    score: 0.0,
                });
            }
        }
        out
    }

    /// Star or unstar a track (`star.view` / `unstar.view`), as Sonora
    /// `subsonic/client.rs` `change_saved` does for its like buttons.
    pub async fn set_starred(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        track_id: &str,
        starred: bool,
    ) -> bool {
        call(
            client,
            server,
            user,
            pass,
            if starred { "star.view" } else { "unstar.view" },
            &[("id", track_id)],
        )
        .await
        .is_some()
    }

    /// Songs similar to a track (`getSimilarSongs2.view`), mirroring Sonora
    /// `subsonic/client.rs` radio (`RADIO_COUNT` songs).
    pub async fn similar_songs(
        client: &Client,
        server: &str,
        user: &str,
        pass: &str,
        track_id: &str,
        count: u32,
    ) -> Vec<Track> {
        let Some(json) = call(
            client,
            server,
            user,
            pass,
            "getSimilarSongs2.view",
            &[("id", track_id), ("count", &count.to_string())],
        )
        .await
        else {
            return Vec::new();
        };
        let songs: Vec<Song> = json
            .pointer("/similarSongs2/song")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        songs
            .iter()
            .filter_map(|s| song_to_track(server, user, pass, s))
            .collect()
    }
}
