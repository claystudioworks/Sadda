//! Sonora fork fast path — P1 (dual-client).
//!
//! Side-by-side with legacy `ytmusic-rs 0.1` (`ytmusicapi`):
//!   - legacy still serves home/charts/moods/watch/lyrics (fork has none)
//!   - fork serves search/browse/radio/stream (typed, `&self` concurrent,
//!     resolve cache, parallel download, PO-token Minter).
//!
//! Fork API (rev d4ec8ad):
//!   `YtMusic::anonymous().cache_resolutions(p).cache_player(p)`
//!   `.mint_po_tokens(minter).persist_cookies(p).as_user(n)`
//!   `search_songs/albums/playlists`, `album/artist/playlist`,
//!   `best_audio/download/load_audio`, `track_radio`, `execute()`.

use std::sync::{Arc, LazyLock, OnceLock};
use std::time::Duration;

use crate::models::Track as SaddaTrack;
use crate::ytmusic::YtMusicSearchResult;

/// Sonora-style Minter wired to our non-blocking hand-off.
/// Mirrors Sonora `youtube/mod.rs`: `mint() -> potoken::token(binding)`.
struct SaddaMinter;

#[async_trait::async_trait]
impl ytmusic_fork::Minter for SaddaMinter {
    async fn mint(&self, binding: &str) -> Option<String> {
        crate::potoken::token(binding)
    }
}

static FORK: LazyLock<Arc<ytmusic_fork::YtMusic>> = LazyLock::new(|| {
    // Disk caches are wired later via `init_disk_caches()` when app_dir is
    // known; memory ResolveCache is already active by default.
    let client = ytmusic_fork::YtMusic::anonymous().mint_po_tokens(Arc::new(SaddaMinter));
    Arc::new(client)
});

/// Disk-cache root, recorded by `init_disk_caches()` once app_dir is known.
/// `resolved.json` (fork resolve cache) and `player.json` (deobf script) are
/// read at client build and flushed by the fork, mirroring Sonora's
/// `youtube/mod.rs` builder chain (`cache_resolutions` + `cache_player`).
static DISK_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();

/// Disk-backed fork client, built once from the registered app_dir.
/// Falls back to the memory-only `FORK` when `init_disk_caches` was never
/// called (e.g. tests or an early resolve before setup finished).
static DISK_CLIENT: OnceLock<Arc<ytmusic_fork::YtMusic>> = OnceLock::new();

/// The disk-backed fork client when the app dir is registered, else `None`.
pub fn disk_client() -> Option<Arc<ytmusic_fork::YtMusic>> {
    let dir = DISK_DIR.get()?;
    Some(DISK_CLIENT.get_or_init(|| client_with_disk(dir)).clone())
}

/// Shared fork client (`&self` methods → fully concurrent, no Mutex).
pub fn client() -> Arc<ytmusic_fork::YtMusic> {
    FORK.clone()
}

/// Map fork Track → Sadda `YtMusicSearchResult` (used by rank/match pipeline).
pub fn fork_track_to_search_result(t: &ytmusic_fork::Track) -> Option<YtMusicSearchResult> {
    let video_id = t.video_id.clone()?;
    let title = t.title.clone();
    if title.trim().is_empty() {
        return None;
    }
    let artist = if t.artists.is_empty() {
        "YouTube Music".to_string()
    } else {
        t.artists
            .iter()
            .map(|a| a.name.clone())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let album = t.album.as_ref().map(|a| a.name.clone());
    let duration_sec = t.duration.map(|d| d.as_secs() as u32);
    let cover_url = ytmusic_fork::best_thumbnail(&t.thumbnails)
        .map(|th| th.url.clone())
        .map(|u| crate::ytmusic::YtMusicEngine::upscale_thumbnail(&u))
        .or_else(|| Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")));
    Some(YtMusicSearchResult {
        video_id,
        title,
        artist,
        duration_sec,
        cover_url,
        album,
        artist_refs: fork_artist_refs(&t.artists),
        album_id: t.album.as_ref().and_then(|a| a.id.clone()),
    })
}

/// (name, channel id) for each fork artist ref; unlinked artists get "".
fn fork_artist_refs(artists: &[ytmusic_fork::ArtistRef]) -> Vec<(String, String)> {
    if !artists.iter().any(|a| a.id.is_some()) {
        return Vec::new();
    }
    artists
        .iter()
        .map(|a| (a.name.clone(), a.id.clone().unwrap_or_default()))
        .collect()
}

/// Map fork Track → Sadda frontend `Track`.
pub fn fork_track_to_track(
    t: &ytmusic_fork::Track,
    default_album: Option<&str>,
) -> Option<SaddaTrack> {
    let video_id = t.video_id.clone().unwrap_or_default();
    let title = if t.title.trim().is_empty() {
        format!("YouTube Track ({video_id})")
    } else {
        t.title.clone()
    };
    let artist = if t.artists.is_empty() {
        "YouTube Music".to_string()
    } else {
        t.artists
            .iter()
            .map(|a| a.name.clone())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let album = t
        .album
        .as_ref()
        .map(|a| a.name.clone())
        .or_else(|| default_album.map(str::to_string));
    let duration_sec = t.duration.map(|d| d.as_secs() as u32).unwrap_or(210);
    let duration_str = {
        let s = duration_sec;
        if s >= 3600 {
            format!("{}:{:02}:{:02}", s / 3600, (s % 3600) / 60, s % 60)
        } else {
            format!("{}:{:02}", s / 60, s % 60)
        }
    };
    let cover_url = ytmusic_fork::best_thumbnail(&t.thumbnails)
        .map(|th| th.url.clone())
        .map(|u| crate::ytmusic::YtMusicEngine::upscale_thumbnail(&u))
        .or_else(|| {
            if video_id.is_empty() {
                None
            } else {
                Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))
            }
        });
    let mut out = SaddaTrack {
        id: if video_id.is_empty() {
            None
        } else {
            Some(format!("yt_{video_id}"))
        },
        t: title,
        a: artist,
        d: duration_str,
        album,
        duration_sec: Some(duration_sec),
        cover_url,
        audio_url: None,
        date_added: None,
        played_at: t.views.clone(),
        ..Default::default()
    };
    crate::ytmusic::apply_link_ids(
        &mut out,
        &fork_artist_refs(&t.artists),
        t.album.as_ref().and_then(|a| a.id.clone()),
    );
    Some(out)
}

/// Fast typed search (concurrent, no Mutex). Returns empty vec on error
/// so callers fall through to legacy paths.
pub async fn search_songs_fast(query: &str) -> Vec<YtMusicSearchResult> {
    let api = client();
    // Sonora budget: 15s metadata patience.
    let fut = api.search_songs(query);
    let res = tokio::time::timeout(Duration::from_secs(15), fut).await;
    match res {
        Ok(Ok(tracks)) => tracks
            .iter()
            .filter_map(fork_track_to_search_result)
            .collect(),
        _ => Vec::new(),
    }
}

/// Artist page in ONE InnerTube browse (Sonora `api.artist()` parity).
/// Legacy path needs search + get_artist + 2x get_artist_albums (4 serial
/// calls through one Mutex); the fork returns header + top tracks + Albums /
/// Singles carousels together, fully concurrent (no lock).
pub async fn artist_page_fast(
    http: &reqwest::Client,
    query: &str,
) -> Option<crate::models::ArtistPageData> {
    use crate::models::{ArtistAlbumItem, ArtistDiscography};
    let clean = query.trim();
    if clean.is_empty() {
        return None;
    }
    // Reuse the battle-tested browse-id resolution (single search call).
    let browse_id = crate::ytmusic::YtMusicEngine::resolve_artist_browse_id(http, clean).await?;
    let detail = client().artist(&browse_id).await.ok()?;
    let upscale = crate::ytmusic::YtMusicEngine::upscale_thumbnail;
    let thumb = |ths: &[ytmusic_fork::Thumbnail]| {
        ytmusic_fork::best_thumbnail(ths)
            .map(|t| upscale(&t.url))
            .unwrap_or_default()
    };
    let join_artists = |list: &[ytmusic_fork::ArtistRef]| {
        if list.is_empty() {
            detail.name.clone()
        } else {
            list.iter()
                .map(|a| a.name.clone())
                .collect::<Vec<_>>()
                .join(", ")
        }
    };
    let popular_tracks: Vec<SaddaTrack> = detail
        .top_tracks
        .iter()
        .map(|tr| {
            let vid = tr.video_id.clone().unwrap_or_default();
            let secs = tr.duration.map(|d| d.as_secs() as u32).unwrap_or(210);
            let dur = if secs >= 3600 {
                format!("{}:{:02}:{:02}", secs / 3600, (secs % 3600) / 60, secs % 60)
            } else {
                format!("{}:{:02}", secs / 60, secs % 60)
            };
            SaddaTrack {
                id: if vid.is_empty() {
                    None
                } else {
                    Some(format!("yt_{vid}"))
                },
                t: if tr.title.is_empty() {
                    format!("YouTube Track ({vid})")
                } else {
                    tr.title.clone()
                },
                a: join_artists(&tr.artists),
                d: dur,
                album: tr.album.as_ref().map(|a| a.name.clone()),
                duration_sec: Some(secs),
                cover_url: ytmusic_fork::best_thumbnail(&tr.thumbnails)
                    .map(|t| upscale(&t.url))
                    .or_else(|| {
                        (!vid.is_empty())
                            .then(|| format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"))
                    }),
                audio_url: None,
                date_added: None,
                played_at: None,
                ..Default::default()
            }
        })
        .collect();
    let map_album = |al: &ytmusic_fork::Album, kind: &str| ArtistAlbumItem {
        id: al.browse_id.clone(),
        name: al.title.clone(),
        artist: join_artists(&al.artists),
        cover_url: thumb(&al.thumbnails),
        release_year: al.year.map(|y| y.to_string()),
        release_type: Some(kind.to_string()),
        track_count: al.track_count,
        playcount: None,
    };
    let albums: Vec<ArtistAlbumItem> = detail
        .albums
        .iter()
        .map(|al| {
            let kind = match al.kind {
                ytmusic_fork::AlbumKind::Single => "Single",
                ytmusic_fork::AlbumKind::Ep => "EP",
                ytmusic_fork::AlbumKind::Compilation => "Compilation",
                _ => "Album",
            };
            map_album(al, kind)
        })
        .collect();
    let singles: Vec<ArtistAlbumItem> = detail
        .singles
        .iter()
        .map(|al| map_album(al, "Single"))
        .collect();
    let mut all = albums.clone();
    all.extend(singles.clone());
    let popular: Vec<ArtistAlbumItem> = all.iter().take(6).cloned().collect();
    let image = thumb(&detail.thumbnails);
    Some(crate::models::ArtistPageData {
        shelves: Vec::new(),
        id: Some(browse_id.clone()),
        name: if detail.name.is_empty() {
            clean.to_string()
        } else {
            detail.name.clone()
        },
        bio: detail.description.clone().unwrap_or_default(),
        monthly_listeners: detail.subscribers.clone().unwrap_or_default(),
        playcount: String::new(),
        verified: false,
        header_image: image.clone(),
        avatar_image: image,
        tags: Vec::new(),
        popular_tracks,
        discography: ArtistDiscography {
            all,
            popular,
            albums,
            singles,
        },
        artist_playlists: Vec::new(),
        similar_artists: Vec::new(),
        appears_on: Vec::new(),
        discovered_on: Vec::new(),
    })
}

/// Fast radio (typed `RDAMVM` automix). Empty vec on error → legacy fallback.
pub async fn track_radio_fast(video_id: &str) -> Vec<SaddaTrack> {
    let clean = video_id.trim().trim_start_matches("yt_");
    if clean.is_empty() {
        return Vec::new();
    }
    let api = client();
    let fut = api.track_radio(clean);
    let res = tokio::time::timeout(Duration::from_secs(15), fut).await;
    match res {
        Ok(Ok(tracks)) => tracks
            .iter()
            .filter_map(|t| fork_track_to_track(t, Some("Radio")))
            .collect(),
        _ => Vec::new(),
    }
}

/// Fast stream resolve via fork `best_audio` + parallel `download`?
/// NOTE: we only need the URL here (playback stays in webview via proxy),
/// so return `(url, headers, loudness_db, bitrate)` for the proxy leg.
/// Sonora `attempt_fetch` budgets: 15s + 4s/MiB, 2 attempts, retry only on timeout.
///
/// Disk first: once `init_disk_caches()` has registered the app dir, the
/// disk-backed client is used so `player.json` (deobfuscator script) and
/// `resolved.json` (video→song resolve cache) are loaded from disk at build
/// and persisted by the fork — a restart skips the deobf fetch/decipher
/// warm-up and re-resolves nothing it already knows. The fork never persists
/// stream URLs themselves, so `best_audio` still hits the network; the disk
/// caches are what make that leg cheap.
pub struct ForkAudio {
    pub url: String,
    pub headers: std::collections::HashMap<String, String>,
    pub loudness_db: Option<f32>,
    pub bitrate: u32,
    pub itag: u32,
}

pub async fn best_audio_fast(video_id: &str) -> Option<ForkAudio> {
    let api = disk_client().unwrap_or_else(client);
    for _ in 0..2 {
        let fut = api.best_audio(video_id);
        // Allowance: 15s base (fork download is parallel 4x1MiB; URL resolve
        // itself is 1-2 InnerTube calls).
        let res = tokio::time::timeout(Duration::from_secs(15), fut).await;
        match res {
            Ok(Ok(fmt)) => {
                let mut headers = std::collections::HashMap::new();
                headers.insert("user-agent".to_string(), fmt.user_agent.to_string());
                headers.insert(
                    "referer".to_string(),
                    "https://music.youtube.com/".to_string(),
                );
                headers.insert(
                    "origin".to_string(),
                    "https://music.youtube.com".to_string(),
                );
                return Some(ForkAudio {
                    url: fmt.url,
                    headers,
                    loudness_db: fmt.loudness_db,
                    bitrate: fmt.bitrate,
                    itag: fmt.itag,
                });
            }
            Ok(Err(e)) => {
                log::debug!("[fork] best_audio failed for {video_id}: {e:#}");
                // Non-timeout errors (e.g. LOGIN_REQUIRED) are not retried
                // here — caller falls through to rustypipe/yt-dlp legs.
                return None;
            }
            Err(_) => {
                log::warn!("[fork] best_audio timeout for {video_id}, retrying once");
                continue;
            }
        }
    }
    None
}

/// Wire disk caches once app_dir is known (resolve + player JSON).
/// Mirrors Sonora `youtube/mod.rs` builder chain. Records the dir so the
/// live fast path (`best_audio_fast`) builds a disk-backed client instead of
/// the memory-only global `FORK`.
pub fn init_disk_caches(dir: &std::path::Path) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    // Touch cache files so `client_with_disk()` loads them cleanly on build.
    for name in ["resolved.json", "player.json"] {
        let p = dir.join(name);
        if !p.exists() {
            let _ = std::fs::write(&p, b"{}");
        }
    }
    let _ = DISK_DIR.set(dir.to_path_buf());
    log::info!("[fork] disk caches ready at {}", dir.display());
}

/// Build a disk-backed fork client (resolve + player JSON caches on disk).
/// Used by the live fast path via `disk_client()` once `init_disk_caches`
/// has registered the app dir; also usable standalone for signed-in flows.
pub fn client_with_disk(dir: &std::path::Path) -> Arc<ytmusic_fork::YtMusic> {
    let resolved = dir.join("resolved.json");
    let player = dir.join("player.json");
    // If a cookies file exists, prefer it (guest otherwise).
    let cookies = dir.join("cookies.json");
    // Our persist format is a JSON store, not the raw Cookie header the fork
    // expects — so stay guest until a signed-in flow lands.
    let _ = cookies;
    let base = ytmusic_fork::YtMusic::anonymous();
    Arc::new(
        base.cache_resolutions(resolved)
            .cache_player(player)
            .mint_po_tokens(Arc::new(SaddaMinter)),
    )
}
