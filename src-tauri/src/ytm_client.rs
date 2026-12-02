//! Adapter around the `ytmusic-rs` crate (lib name `ytmusicapi`).
//!
//! Lazily initializes one anonymous [`YTMusic`] instance (matching the app's
//! existing no-auth usage) behind a tokio mutex (the crate's `get_lyrics`
//! requires `&mut self`), and maps the crate's ytmusicapi-style JSON into the
//! app's existing model types so downstream code and the frontend serde
//! contracts never change.
//!
//! Every mapper is defensive: structural drift in YouTube's responses degrades
//! to `None`/defaults instead of panicking.

use std::sync::LazyLock;
use tokio::sync::{Mutex, MutexGuard};
use ytmusicapi::{SearchFilter, YTMusic};

use crate::models::{ArtistAlbumItem, Track};
use crate::YtMusicSearchResult;

/// Lazily-initialized anonymous YouTube Music client. Construction is
/// infallible in practice (builds an HTTP client + context JSON); a failure
/// here means the process is out of resources.
static CLIENT: LazyLock<Mutex<YTMusic>> =
    LazyLock::new(|| Mutex::new(YTMusic::new().expect("failed to initialize YTMusic client")));

/// Lock the shared client. Held across awaits (tokio mutex) so `&mut self`
/// methods (e.g. `get_lyrics`) are safe.
pub(crate) async fn client() -> MutexGuard<'static, YTMusic> {
    CLIENT.lock().await
}

/// Map a crate "song"-style object (search result, playlist item, chart item)
/// into the app's [`Track`]. `default_album` fills in when the JSON carries no
/// album (e.g. chart rows). Follows the app's existing conventions: id is
/// `yt_<videoId>`, duration defaults to "3:30"/210s when missing.
/// Map a crate "song"-style or "episode"-style object (search result, playlist item, chart item)
/// into the app's [`Track`]. `default_album` fills in when the JSON carries no
/// album (e.g. chart rows). Follows the app's existing conventions: id is
/// `yt_<videoId>`, duration defaults to "3:30"/210s when missing.
/// Walk a JSON-pointer-style path (`/a/b/c`) over a `serde_json::Map`, mirroring
/// the crate's internal `PointerExt` (which isn't publicly re-exported).
fn map_pointer<'a>(
    obj: &'a serde_json::Map<String, serde_json::Value>,
    path: &str,
) -> Option<&'a serde_json::Value> {
    let mut segments = path.trim_start_matches('/').split('/');
    let mut current: &serde_json::Value = obj.get(segments.next()?)?;
    for segment in segments {
        current = current.get(segment)?;
    }
    Some(current)
}

pub(crate) fn json_to_track(
    json: &serde_json::Value,
    default_album: Option<&str>,
) -> Option<Track> {
    let obj = json.as_object()?;
    let video_id = obj
        .get("videoId")
        .or_else(|| map_pointer(obj, "/onTap/watchEndpoint/videoId"))
        .or_else(|| map_pointer(obj, "/playNavigationEndpoint/watchEndpoint/videoId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() && video_id.is_empty() {
        return None;
    }

    let artist = parse_artists(obj.get("artists"))
        .or_else(|| {
            obj.get("podcast")
                .and_then(|p| p.get("name").or_else(|| p.get("title")))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .or_else(|| {
            obj.get("author").and_then(|a| {
                if let Some(s) = a.as_str() {
                    Some(s.to_string())
                } else if a.is_array() {
                    parse_artists(Some(a))
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            obj.get("artist")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "YouTube Music".to_string());

    let album = obj
        .get("album")
        .and_then(|a| {
            a.get("name")
                .or_else(|| a.get("title"))
                .and_then(|v| v.as_str())
        })
        .map(str::to_string)
        .or_else(|| {
            obj.get("podcast")
                .and_then(|p| p.get("name").or_else(|| p.get("title")))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .or_else(|| default_album.map(str::to_string));

    let (duration_str, duration_sec) = match obj.get("duration_seconds").and_then(|v| v.as_u64()) {
        Some(secs) => {
            let secs = secs as u32;
            let str = if secs >= 3600 {
                format!("{}:{:02}:{:02}", secs / 3600, (secs % 3600) / 60, secs % 60)
            } else {
                format!("{}:{:02}", secs / 60, secs % 60)
            };
            (str, secs)
        }
        None => {
            let dur = obj
                .get("duration")
                .and_then(|v| v.as_str())
                .unwrap_or("3:30");
            (dur.to_string(), parse_duration_to_sec(dur))
        }
    };

    let cover_url = obj
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|u| u.as_str())
        .map(crate::ytmusic::YtMusicEngine::upscale_thumbnail)
        .or_else(|| {
            if video_id.is_empty() {
                None
            } else {
                Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))
            }
        });

    let link_album_id = obj
        .get("album")
        .and_then(|a| a.get("id").or_else(|| a.get("browseId")))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let mut out = Track {
        id: if video_id.is_empty() {
            None
        } else {
            Some(format!("yt_{video_id}"))
        },
        t: if title.is_empty() {
            format!("YouTube Track ({video_id})")
        } else {
            title
        },
        a: artist,
        d: duration_str,
        album,
        duration_sec: Some(duration_sec),
        cover_url,
        audio_url: None,
        date_added: None,
        played_at: obj
            .get("views")
            .or_else(|| obj.get("date"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
        ..Default::default()
    };
    crate::ytmusic::apply_link_ids(&mut out, &parse_artist_refs(obj.get("artists")), link_album_id);
    Some(out)
}

/// Map a crate "song"-style or "episode"-style object into the app's internal
/// [`YtMusicSearchResult`] used by the search/rank/stream pipeline.
pub(crate) fn json_to_search_result(json: &serde_json::Value) -> Option<YtMusicSearchResult> {
    let obj = json.as_object()?;
    let video_id = obj
        .get("videoId")
        .or_else(|| map_pointer(obj, "/onTap/watchEndpoint/videoId"))
        .or_else(|| map_pointer(obj, "/playNavigationEndpoint/watchEndpoint/videoId"))
        .and_then(|v| v.as_str())?
        .to_string();
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let artist = parse_artists(obj.get("artists"))
        .or_else(|| {
            obj.get("podcast")
                .and_then(|p| p.get("name").or_else(|| p.get("title")))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .or_else(|| {
            obj.get("author").and_then(|a| {
                if let Some(s) = a.as_str() {
                    Some(s.to_string())
                } else if a.is_array() {
                    parse_artists(Some(a))
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            obj.get("artist")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "YouTube Music".to_string());

    let album = obj
        .get("album")
        .and_then(|a| {
            a.get("name")
                .or_else(|| a.get("title"))
                .and_then(|v| v.as_str())
        })
        .map(str::to_string)
        .or_else(|| {
            obj.get("podcast")
                .and_then(|p| p.get("name").or_else(|| p.get("title")))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });

    let duration_sec = obj
        .get("duration_seconds")
        .and_then(|v| v.as_u64())
        .map(|s| s as u32)
        .or_else(|| {
            obj.get("duration")
                .and_then(|v| v.as_str())
                .map(parse_duration_to_sec)
        });

    let cover_url = obj
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|u| u.as_str())
        .map(crate::ytmusic::YtMusicEngine::upscale_thumbnail)
        .or_else(|| Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")));

    let album_id = obj
        .get("album")
        .and_then(|a| a.get("id").or_else(|| a.get("browseId")))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    Some(YtMusicSearchResult {
        video_id,
        title,
        artist,
        duration_sec,
        cover_url,
        album,
        artist_refs: parse_artist_refs(obj.get("artists")),
        album_id,
    })
}

/// (name, channel id) pairs from a crate `artists` array; empty when none is linked.
pub(crate) fn parse_artist_refs(artists: Option<&serde_json::Value>) -> Vec<(String, String)> {
    let Some(arr) = artists.and_then(|a| a.as_array()) else {
        return Vec::new();
    };
    let refs: Vec<(String, String)> = arr
        .iter()
        .filter_map(|a| {
            let name = a.get("name").and_then(|v| v.as_str())?.to_string();
            let id = a
                .get("id")
                .or_else(|| a.get("browseId"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            Some((name, id))
        })
        .collect();
    if refs.iter().any(|(_, id)| !id.is_empty()) {
        refs
    } else {
        Vec::new()
    }
}

/// Map a crate podcast show or album search result into [`SearchAlbum`].
pub(crate) fn json_to_search_album(json: &serde_json::Value) -> Option<crate::models::SearchAlbum> {
    let obj = json.as_object()?;
    let browse_id = obj
        .get("browseId")
        .or_else(|| obj.get("playlistId"))
        .or_else(|| map_pointer(obj, "/navigationEndpoint/browseEndpoint/browseId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let name = obj
        .get("title")
        .or_else(|| obj.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }

    let artist = parse_artists(obj.get("artists"))
        .or_else(|| {
            obj.get("author").and_then(|a| {
                if let Some(s) = a.as_str() {
                    Some(s.to_string())
                } else if a.is_array() {
                    parse_artists(Some(a))
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            obj.get("artist")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "Podcast / YouTube".to_string());

    let release_type = obj
        .get("resultType")
        .or_else(|| obj.get("type"))
        .and_then(|v| v.as_str())
        .map(|t| {
            if t.eq_ignore_ascii_case("podcast") {
                "Podcast".to_string()
            } else {
                "Album".to_string()
            }
        })
        .or_else(|| Some("Podcast".to_string()));

    let cover_url = obj
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|u| u.as_str())
        .map(crate::ytmusic::YtMusicEngine::upscale_thumbnail)
        .unwrap_or_default();

    Some(crate::models::SearchAlbum {
        id: browse_id.to_string(),
        name,
        artist,
        cover_url,
        release_year: obj.get("year").and_then(|v| v.as_str()).map(str::to_string),
        release_type,
        track_count: obj
            .get("itemCount")
            .or_else(|| obj.get("trackCount"))
            .and_then(|v| v.as_u64())
            .map(|c| c as u32),
        score: 0.0,
    })
}

/// Map a crate artist or podcast channel search result into [`SearchArtist`].
pub(crate) fn json_to_search_artist(
    json: &serde_json::Value,
) -> Option<crate::models::SearchArtist> {
    let obj = json.as_object()?;
    let name = obj
        .get("artist")
        .or_else(|| obj.get("title"))
        .or_else(|| obj.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }

    let id = obj
        .get("browseId")
        .or_else(|| obj.get("channelId"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let image = obj
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|u| u.as_str())
        .map(crate::ytmusic::YtMusicEngine::upscale_thumbnail)
        .unwrap_or_default();

    let listeners = obj
        .get("subscribers")
        .or_else(|| obj.get("listeners"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    Some(crate::models::SearchArtist {
        id,
        name,
        image,
        listeners,
        followers: None,
        popularity: None,
        score: 0.0,
    })
}

/// Map a crate album-style object (search album result or artist discography
/// row) into the app's [`ArtistAlbumItem`].
pub(crate) fn json_to_album_item(
    json: &serde_json::Value,
    artist_name: &str,
    default_type: &str,
) -> Option<ArtistAlbumItem> {
    let obj = json.as_object()?;
    let browse_id = obj.get("browseId").and_then(|v| v.as_str()).unwrap_or("");
    let name = obj
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let title = obj
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let name = if !name.is_empty() { name } else { title };
    if name.is_empty() {
        return None;
    }

    let artist = parse_artists(obj.get("artists")).unwrap_or_else(|| artist_name.to_string());

    let release_type = obj
        .get("type")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| default_type.to_string());

    let release_year = obj
        .get("year")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            obj.get("releaseDate")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });

    let cover_url = obj
        .get("thumbnails")
        .and_then(|t| t.as_array())
        .and_then(|arr| arr.last())
        .and_then(|t| t.get("url"))
        .and_then(|u| u.as_str())
        .map(crate::ytmusic::YtMusicEngine::upscale_thumbnail)
        .unwrap_or_default();

    Some(ArtistAlbumItem {
        id: browse_id.to_string(),
        name,
        artist,
        cover_url,
        release_year,
        release_type: Some(release_type),
        track_count: obj
            .get("trackCount")
            .and_then(|v| v.as_u64())
            .map(|c| c as u32),
        playcount: obj
            .get("playCount")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

/// First artist name from a crate artists array (`[{name, id}]`).
pub(crate) fn parse_artists(artists: Option<&serde_json::Value>) -> Option<String> {
    let arr = artists?.as_array()?;
    let names: Vec<String> = arr
        .iter()
        .filter_map(|a| a.get("name").and_then(|v| v.as_str()))
        .map(str::to_string)
        .collect();
    if names.is_empty() {
        None
    } else {
        Some(names.join(", "))
    }
}

/// Parse "m:ss" / "h:mm:ss" to seconds, defaulting to 210 (the app's convention).
pub(crate) fn parse_duration_to_sec(dur_str: &str) -> u32 {
    let parts: Vec<&str> = dur_str.split(':').map(|s| s.trim()).collect();
    match parts.len() {
        2 => {
            let m: u32 = parts[0].parse().unwrap_or(3);
            let s: u32 = parts[1].parse().unwrap_or(30);
            m * 60 + s
        }
        3 => {
            let h: u32 = parts[0].parse().unwrap_or(0);
            let m: u32 = parts[1].parse().unwrap_or(0);
            let s: u32 = parts[2].parse().unwrap_or(0);
            h * 3600 + m * 60 + s
        }
        _ => 210,
    }
}

/// Well-known artist album/singles browse params used by the YTM web client
/// (the crate's `get_artist` returns only top songs; discography is fetched
/// through `get_artist_albums` with these params).
pub(crate) const ARTIST_ALBUMS_PARAMS: &str = "EgWKAQIYAWoKEAoQCRADEAA=";
pub(crate) const ARTIST_SINGLES_PARAMS: &str = "EgWKAQIIAWoKEAoQCRADEAA=";

/// Search filter constants mirroring the crate's `SearchFilter` variants.
pub(crate) const FILTER_SONGS: SearchFilter = SearchFilter::Songs;
pub(crate) const FILTER_ALBUMS: SearchFilter = SearchFilter::Albums;
pub(crate) const FILTER_ARTISTS: SearchFilter = SearchFilter::Artists;
