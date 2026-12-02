use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;

use log::{debug, info, warn};
use reqwest::Client;

use crate::db::DatabaseManager;
use crate::hifi_engine::HifiEngine;
use crate::models::{ResolvedTrack, StreamSource};
use crate::ytdlp_stream::YtDlpStreamExtractor;
use crate::ytmusic::YtMusicEngine;

// ── Shared probe client (Sonora-port P4a): pooled, keep-alive. Previously a
// brand-new client was built per probe, doubling connection setup per play.
static PROBE_CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .pool_max_idle_per_host(8)
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .tcp_nodelay(true)
        .build()
        .unwrap_or_default()
});

// ── Sonora-port playback budgets (youtube/playback.rs `attempt_fetch`):
// metadata patience 15s, body budget 15s + 4s/MiB, 2 attempts, retry only on timeout.
/// Prefix of a stream URL for probe logs. Char-based: a byte slice at 96
/// can land inside a multi-byte character (non-ASCII URLs) and panic inside
/// a warn! call while handling an already-failing probe.
fn probe_log_prefix(url: &str) -> String {
    url.chars().take(96).collect()
}

const PROBE_TIMEOUT_SECS: u64 = 10;
#[allow(dead_code)]
const RESOLVE_ATTEMPTS: usize = 2;
/// Global resolution deadline: the full tier chain (HiFi ~22s + fork 30s +
/// yt-dlp 75s + retries) can otherwise exceed 2 minutes of silence. Cap the
/// whole resolve at 30s so the player always fails fast to preview/skip.
const GLOBAL_RESOLVE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(30);

/// "- 2011 Remaster" / "(Remastered 2009)" suffixes (compiled once: this runs
/// on every resolve, prefetch and album-audio check).
static REMASTER_SUFFIX_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)\s*-\s*.*remaster.*|\s*\([^\)]*remaster[^\)]*\)")
        .expect("valid remaster regex")
});
/// Any "(…)" or "[…]" group, for the transliteration retry.
static BRACKETED_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"\([^)]*\)|\[[^\]]*\]").expect("valid bracket regex"));

fn sanitize_track_title(raw_title: &str) -> String {
    let mut cleaned = raw_title.to_string();
    if cleaned.contains('*') {
        cleaned = cleaned
            .replace("F***ing", "Fucking")
            .replace("f***ing", "fucking")
            .replace("F***", "Fuck")
            .replace("f***", "fuck")
            .replace("Sh*t", "Shit")
            .replace("sh*t", "shit")
            .replace('*', "");
    }
    let lower = cleaned.to_lowercase();
    if !lower.contains("live") {
        cleaned = REMASTER_SUFFIX_RE.replace_all(&cleaned, "").to_string();
    }
    cleaned.trim().to_string()
}

/// Verify a stream URL is actually playable with a cheap ranged GET.
///
/// Dead URLs are the #1 cause of instant track skips:
///   - googlevideo URLs frequently 403 (expired signature, IP-bound tokens,
///     missing PO token on some InnerTube clients)
///   - Hi-Fi proxy URLs (`/stream/{id}`) 404 whenever the upstream session or
///     route changed since the URL was cached
/// If that URL came from the SQLite cache, every retry re-serves the same
/// dead link forever — so all remote URLs are probed here.
pub(crate) async fn probe_stream_url(url: &str, headers: &HashMap<String, String>) -> bool {
    // A URL that passed a probe moments ago (usually by the queue prefetch)
    // is served without another round trip, so skipping to a prefetched
    // track starts at once. A URL that later fails to play is dropped from
    // this set by `evict_stream_cache`, so recovery always re-probes.
    if recently_verified(url) {
        return true;
    }
    match probe_stream_url_outcome(url, headers).await {
        Ok(()) => {
            mark_verified(url);
            true
        }
        Err(failure) => {
            VERIFIED_STREAMS.invalidate(url);
            if po_token_suspect(url, failure, unix_now()) {
                // Failure class: PO token expiry. googlevideo refused a URL
                // that has not passed its own `expire=`, so the token it was
                // minted with is the likely cause. Drop it; the next resolve
                // mints a new one instead of reusing the rejected token.
                warn!(
                    "[AudioEngine] googlevideo 403 on an unexpired URL — dropping cached PO tokens"
                );
                crate::pot_sidecar::PotSidecar::invalidate().await;
            }
            false
        }
    }
}

/// How long a successful probe vouches for a URL. Short against the hours a
/// googlevideo signature lives, so an IP-bound or PO-token rejection that
/// appears after the probe is rare, and the player's error recovery evicts it.
const VERIFIED_STREAM_TTL_SECS: u64 = 10 * 60;

static VERIFIED_STREAMS: LazyLock<moka::sync::Cache<String, ()>> = LazyLock::new(|| {
    moka::sync::Cache::builder()
        .max_capacity(1024)
        .time_to_live(std::time::Duration::from_secs(VERIFIED_STREAM_TTL_SECS))
        .build()
});

fn is_remote_url(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

fn recently_verified(url: &str) -> bool {
    is_remote_url(url) && VERIFIED_STREAMS.contains_key(url)
}

fn mark_verified(url: &str) {
    if is_remote_url(url) {
        VERIFIED_STREAMS.insert(url.to_string(), ());
    }
}

/// Forget every recently probed URL. Called when the player reports a stream
/// it could not play: that URL must be probed again before it is reused.
pub(crate) fn forget_verified_streams() {
    VERIFIED_STREAMS.invalidate_all();
}

/// Why a stream probe failed. The Rust half of the playback failure
/// taxonomy in `docs/PLAYBACK_FAILURES.md`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // status payloads are read through Debug in the log
pub(crate) enum ProbeFailure {
    /// 401/403: expired signature, rejected PO token or revoked client id.
    Rejected(u16),
    /// 404/410: the URL (usually a cached one) no longer exists.
    Gone(u16),
    /// Any other non-success status (429, 5xx, ...).
    Http(u16),
    /// No response headers within `PROBE_TIMEOUT_SECS`.
    Timeout,
    /// DNS, connect or TLS failure.
    Network,
    /// Headers arrived but the first body chunk failed.
    BodyStalled,
}

/// Map an HTTP status from the probe to a failure (`None` = playable).
pub(crate) fn classify_probe_status(status: u16) -> Option<ProbeFailure> {
    match status {
        200..=299 => None,
        401 | 403 => Some(ProbeFailure::Rejected(status)),
        404 | 410 => Some(ProbeFailure::Gone(status)),
        other => Some(ProbeFailure::Http(other)),
    }
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn is_googlevideo_url(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.split(':').next().unwrap_or(host);
    host == "googlevideo.com" || host.ends_with(".googlevideo.com")
}

/// True when a probe failure points at a stale PO token rather than plain
/// URL expiry: googlevideo answered 403 although the URL's own `expire=`
/// is still in the future (or absent). An expired URL is just old and is
/// fixed by re-resolving; it says nothing about the token.
pub(crate) fn po_token_suspect(url: &str, failure: ProbeFailure, now: i64) -> bool {
    if failure != ProbeFailure::Rejected(403) || !is_googlevideo_url(url) {
        return false;
    }
    match parse_url_expire(url) {
        Some(expire) => expire > now,
        None => true,
    }
}

/// Probe with the reason it failed. See `probe_stream_url`.
pub(crate) async fn probe_stream_url_outcome(
    url: &str,
    headers: &HashMap<String, String>,
) -> Result<(), ProbeFailure> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Ok(()); // local file path
    }
    // Sonora-port P4a: shared pooled client (was per-probe builder).
    // Timeout with Sonora budget: single cheap ranged GET, 10s cap.
    let fut = async {
        let mut req = PROBE_CLIENT
            .get(url)
            .header("Range", "bytes=0-1023")
            .header("Accept", "*/*")
            .header("Referer", "https://www.youtube.com/")
            .header("Origin", "https://www.youtube.com");
        for (k, v) in headers {
            req = req.header(k, v);
        }
        req.send().await
    };
    let resp_res =
        tokio::time::timeout(std::time::Duration::from_secs(PROBE_TIMEOUT_SECS), fut).await;
    let resp_res = match resp_res {
        Ok(r) => r,
        Err(_) => {
            warn!(
                "[AudioEngine] stream probe timeout ({}s) for '{}'",
                PROBE_TIMEOUT_SECS,
                probe_log_prefix(url)
            );
            return Err(ProbeFailure::Timeout);
        }
    };
    match resp_res {
        Ok(mut resp) => {
            if let Some(failure) = classify_probe_status(resp.status().as_u16()) {
                warn!(
                    "[AudioEngine] stream probe FAILED ({}, {:?}) — url starts with '{}'",
                    resp.status(),
                    failure,
                    probe_log_prefix(url)
                );
                return Err(failure);
            }
            // Confirm bytes actually flow; some CDNs return 200 then stall
            // or error mid-stream.
            if resp.chunk().await.is_err() {
                warn!(
                    "[AudioEngine] stream probe: body stalled/error on first chunk for '{}'",
                    probe_log_prefix(url)
                );
                return Err(ProbeFailure::BodyStalled);
            }
            Ok(())
        }
        Err(e) => {
            warn!("[AudioEngine] stream probe network error: {}", e);
            Err(ProbeFailure::Network)
        }
    }
}

/// Direct stream URL via the Sonora fork `best_audio` (guest→signed fallback,
/// serves-check, PO tokens). No subprocess. Probe-guarded like any remote URL.
/// Perf F3: expiry-aware cache trust (flagged, default OFF).
/// googlevideo URLs carry an absolute `expire=` (unix seconds). Inside
/// validity minus a 10-minute margin the URL is served WITHOUT a probe;
/// anything else (no `expire=`, expired, flag off) keeps probe+evict.
/// The error -> evict -> re-resolve path is unchanged.
const URL_EXPIRY_MARGIN_SECS: i64 = 600;

pub(crate) fn parse_url_expire(url: &str) -> Option<i64> {
    url.split('&')
        .filter_map(|part| {
            part.rsplit('?')
                .next()
                .unwrap_or(part)
                .strip_prefix("expire=")
        })
        .next()?
        .parse()
        .ok()
}

pub(crate) fn url_trusted_without_probe(url: &str) -> bool {
    match parse_url_expire(url) {
        Some(expire) => {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            now + URL_EXPIRY_MARGIN_SECS < expire
        }
        None => false,
    }
}

/// (Replaces the removed rustypipe 6-client player API — same rquickjs C
/// symbols as the fork caused Windows LNK2005, so rustypipe is gone.)
async fn direct_resolve(video_id: &str) -> Option<ResolvedTrack> {
    let fork = crate::ytm_fork::best_audio_fast(video_id).await?;
    // Probe fork URL like any other remote URL (dead googlevideo guard).
    if probe_stream_url(&fork.url, &fork.headers).await {
        info!(
            "[AudioEngine:fork] resolved {} → itag={} bitrate={} loudness={:?}",
            video_id, fork.itag, fork.bitrate, fork.loudness_db
        );
        return Some(ResolvedTrack {
            stream_url: fork.url,
            title: String::new(),
            artist: String::new(),
            thumbnail: None,
            duration_sec: None,
            source: "fork".to_string(),
            source_type: Some(StreamSource::Fork),
            headers: fork.headers,
            loudness_db: fork.loudness_db,
        });
    }
    warn!("[AudioEngine:fork] URL for '{}' failed probe", video_id);
    None
}

/// Race resolution between the fork direct API (Tier 1a) and yt-dlp (Tier 1b).
/// Both launch concurrently; whichever resolves first (and passes the stream
/// probe) wins. Preserves the app's tier order: Hi-Fi → Fork → yt-dlp.
async fn race_resolve_video(
    app_dir: &Path,
    vid: &str,
    start_time: std::time::Instant,
    track_key: &str,
) -> Option<(ResolvedTrack, StreamSource)> {
    let video_url = format!("https://www.youtube.com/watch?v={}", vid);
    let app_dir_buf = app_dir.to_path_buf();
    let vid_string = vid.to_string();

    let rp_fut = async { direct_resolve(&vid_string).await };
    let ytdlp_fut = async move {
        YtDlpStreamExtractor::resolve_stream_url(&app_dir_buf, &video_url, None)
            .await
            .ok()
    };

    tokio::pin!(rp_fut);
    tokio::pin!(ytdlp_fut);

    let mut rp_done = false;
    let mut ytdlp_done = false;

    while !rp_done || !ytdlp_done {
        tokio::select! {
            rp_res = &mut rp_fut, if !rp_done => {
                rp_done = true;
                if let Some(mut resolved) = rp_res {
                    // Validate before winning the race so a dead URL doesn't
                    // get cached and re-served on every retry.
                    // direct_resolve always returns Fork-typed tracks.
                    if probe_stream_url(&resolved.stream_url, &resolved.headers).await {
                        let src = resolved.source_type.unwrap_or(StreamSource::Fork);
                        resolved.source = src.key().to_string();
                        resolved.source_type = Some(src);
                        info!(
                            "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                            track_key, src.colored_tag(), start_time.elapsed().as_millis()
                        );
                        // P4b: background progressive prefetch for next play.
                        crate::progressive::prefetch(app_dir.to_path_buf(), vid.to_string(), resolved.stream_url.clone(), resolved.headers.clone());
                        return Some((resolved, src));
                    }
                    warn!(
                        "[AudioEngine] fork URL for '{}' failed probe — waiting for yt-dlp leg",
                        vid_string
                    );
                }
            }
            ytdlp_res = &mut ytdlp_fut, if !ytdlp_done => {
                ytdlp_done = true;
                if let Some(mut resolved) = ytdlp_res {
                    // Same guard as the fork leg. The yt-dlp URL used to win
                    // unprobed, so a URL signed with a stale PO token was
                    // cached (SQLite + hot cache) and handed to the player,
                    // which got a 403 at play time and every re-resolve.
                    if probe_stream_url(&resolved.stream_url, &resolved.headers).await {
                        let src = StreamSource::YtDlpDirect;
                        resolved.source = "ytdlp_direct".to_string();
                        resolved.source_type = Some(src);
                        info!(
                            "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                            track_key, src.colored_tag(), start_time.elapsed().as_millis()
                        );
                        crate::progressive::prefetch(app_dir.to_path_buf(), vid.to_string(), resolved.stream_url.clone(), resolved.headers.clone());
                        return Some((resolved, src));
                    }
                    warn!(
                        "[AudioEngine] yt-dlp URL for '{}' failed probe",
                        vid_string
                    );
                }
            }
        }
    }

    None
}

/// Persist a resolution to both SQLite (durable) and hot moka (0-request
/// replay). Sonora-port P3: mirrors `cache_resolutions` semantics.
async fn persist_resolve(
    db: Option<&DatabaseManager>,
    track_key: &str,
    title: &str,
    artist: &str,
    resolved: &ResolvedTrack,
    src_key: &str,
) {
    if let Some(db_mgr) = db {
        let hj = serde_json::to_string(&resolved.headers).unwrap_or_default();
        db_mgr.save_stream_match_with_source(
            track_key,
            title,
            artist,
            &resolved.stream_url,
            &hj,
            src_key,
        );
    }
    if let Ok(json) = serde_json::to_string(resolved) {
        crate::cache_hot::stream_insert(track_key.to_string(), json).await;
    }
}

/// Extract `video_id` from `yt_<id>` track ids (P4b prefetch + file hit).
pub(crate) fn vid_from_track_id(track_id: Option<&str>) -> Option<String> {
    video_id_from_yt_track_id(track_id?.trim()).map(str::to_string)
}

/// The YouTube video id inside a `yt_<id>[_suffix]` track id.
///
/// Video ids are exactly 11 characters of `[A-Za-z0-9_-]`, so they can
/// contain `_` themselves. Splitting at the first `_` cut `yt_w3E_6WFdUdg`
/// down to `w3E` and every tier then failed on a truncated id. Take the 11
/// characters after the prefix instead; anything after them is a suffix.
/// Canonical stream-cache key (perf F2), the one key the commands, the
/// engine, prefetch and eviction all use. SPEC shared with TS
/// `makeStreamCacheKey` (src/utils/streamKey.ts) — keep identical;
/// `stream_key_vectors` pins the SAME vectors as `streamKey.test.ts`.
pub(crate) fn make_inflight_key(title: &str, artist: &str, track_id: Option<&str>) -> String {
    if let Some(tid) = track_id.filter(|s| !s.trim().is_empty()) {
        return format!("id::{}", tid.to_lowercase());
    }
    format!("{}::{}", artist.to_lowercase(), title.to_lowercase())
}

pub(crate) fn video_id_from_yt_track_id(track_id: &str) -> Option<&str> {
    let rest = track_id.strip_prefix("yt_")?;
    let vid = rest.get(..11)?;
    let valid = vid
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let boundary_ok = rest.len() == 11 || rest.as_bytes()[11] == b'_';
    (valid && boundary_ok).then_some(vid)
}

// ── Album audio over music videos ───────────────────────────────────────────
//
// YT Music artist pages, albums and searches often hand out the *music video*
// id of a song (e.g. "björk: lionsong" on the björk channel) instead of its
// album-audio upload ("Lionsong" on "Björk - Topic"). Those ids were played
// as-is, so the track was another version (intros, skits, other edits) and
// synced lyrics, timed to the album audio, drifted. Spotify-sourced tracks
// never had this: they are matched with a songs-only search. Since the
// Spotify token started failing (403) every artist page / search comes from
// YT Music, so most tracks now carry these ids. Before a `yt_` id is played,
// the same songs-only search decides whether it is the song upload.

/// Album-audio replacement chosen for a video id.
#[derive(Debug, Clone)]
pub(crate) struct SongCounterpart {
    pub video_id: String,
    pub duration_sec: Option<u32>,
}

/// Decision per video id (`None` = keep the id). 6 h like the hot stream cache.
static SONG_COUNTERPARTS: LazyLock<moka::future::Cache<String, Option<SongCounterpart>>> =
    LazyLock::new(|| {
        moka::future::Cache::builder()
            .max_capacity(4096)
            .time_to_live(std::time::Duration::from_secs(6 * 3600))
            .build()
    });

/// The search is cached for 5 min and usually answers in ~200-400 ms; a slow
/// one must not hold up playback, so past this the original id plays.
const COUNTERPART_SEARCH_BUDGET: std::time::Duration = std::time::Duration::from_secs(4);

/// The songs-search result to play instead of `vid`, or `None` to keep `vid`.
///
/// Keeps `vid` when it is itself a song result, when the title or artist is
/// unknown, or when no result passes `rank_matches` (same title, same artist,
/// duration within its >90 s hard gate), so live cuts, long performances and
/// uploads with no album version stay what the user picked.
pub(crate) fn pick_song_counterpart<'a>(
    vid: &str,
    results: &'a [crate::ytmusic::YtMusicSearchResult],
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_sec: Option<u32>,
) -> Option<&'a crate::ytmusic::YtMusicSearchResult> {
    let clean_t = sanitize_track_title(title);
    if clean_t.is_empty() || artist.trim().is_empty() {
        return None;
    }
    if results.iter().any(|r| r.video_id == vid) {
        return None;
    }
    let best = YtMusicEngine::rank_matches(results, &clean_t, artist, album, duration_sec)?;
    (best.video_id != vid).then_some(best)
}

/// Album-audio counterpart of video `vid` for this song, if it should be swapped.
pub(crate) async fn song_counterpart(
    client: &Client,
    vid: &str,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_sec: Option<u32>,
) -> Option<SongCounterpart> {
    if let Some(decided) = SONG_COUNTERPARTS.get(vid).await {
        return decided;
    }
    let clean_t = sanitize_track_title(title);
    if clean_t.is_empty() || artist.trim().is_empty() {
        return None;
    }
    let search = tokio::time::timeout(
        COUNTERPART_SEARCH_BUDGET,
        YtMusicEngine::search_youtube_music(client, &clean_t, artist, album),
    )
    .await;
    // Timeout or failed search: play the id as-is and ask again next time.
    let Ok(Some(results)) = search else {
        return None;
    };
    let decided = pick_song_counterpart(vid, &results, title, artist, album, duration_sec).map(|r| {
        SongCounterpart {
            video_id: r.video_id.clone(),
            duration_sec: r.duration_sec,
        }
    });
    if let Some(c) = &decided {
        info!(
            "[AudioEngine] '{}' by '{}': yt_{} is not the song upload → album audio yt_{}",
            title, artist, vid, c.video_id
        );
    }
    SONG_COUNTERPARTS.insert(vid.to_string(), decided.clone()).await;
    decided
}

/// `track_id` with a `yt_<music video>` id replaced by its album audio
/// (`yt_<song>`). Any other id, or a video that is already the song, is
/// returned unchanged. Callers apply it before building the stream-cache key,
/// so the album audio gets its own cache rows and old rows for the music
/// video are never served for the track again.
pub(crate) async fn song_track_id(
    client: &Client,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_sec: Option<u32>,
    track_id: Option<String>,
) -> Option<String> {
    let tid = track_id?;
    let Some(vid) = video_id_from_yt_track_id(tid.trim()) else {
        return Some(tid);
    };
    match song_counterpart(client, vid, title, artist, album, duration_sec).await {
        Some(c) => Some(format!("yt_{}", c.video_id)),
        None => Some(tid),
    }
}

/// Watch URL (`youtube.com/watch?v=` / `youtu.be/` / `music.youtube.com`)
/// → its 11-char video id.
pub(crate) fn video_id_from_watch_url(url: &str) -> Option<&str> {
    let rest = url
        .split_once("watch?v=")
        .map(|(_, r)| r)
        .or_else(|| url.split_once("youtu.be/").map(|(_, r)| r))?;
    let vid = rest.get(..11)?;
    let valid = vid
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let boundary_ok = rest
        .as_bytes()
        .get(11)
        .is_none_or(|b| matches!(b, b'&' | b'?' | b'#' | b'/'));
    (valid && boundary_ok).then_some(vid)
}

pub struct SourcedTrackEngine;

impl SourcedTrackEngine {
    /// Resolves a direct audio stream URL.
    ///
    /// Resolution order (fastest → slowest):
    ///   1. SQLite DB cache (sub-ms, TTL-guarded)
    ///   2. Direct video ID resolution (when track_id is yt_*)
    ///   3. Parallel Speculative Race: fork direct API vs yt-dlp direct video
    ///   4. yt-dlp search query fallback (~8–15 s, last resort, validated)
    ///
    /// Wrapped in a 30s global deadline so the worst-case tier chain can
    /// never stall playback for 2+ minutes.
    pub async fn resolve_audio_stream(
        client: &Client,
        db: Option<&DatabaseManager>,
        app_dir: &Path,
        title: &str,
        artist: &str,
        album: Option<&str>,
        duration_sec: Option<u32>,
        track_id: Option<&str>,
    ) -> Option<ResolvedTrack> {
        // Clone owned inputs so the inner future is 'static-safe under timeout.
        let title_o = title.to_string();
        let artist_o = artist.to_string();
        let album_o = album.map(|s| s.to_string());
        let track_id_o = track_id.map(|s| s.to_string());
        // DatabaseManager / Client are shared refs; copy the refs into the future.
        // app_dir is a Path ref — copy its owned PathBuf.
        let app_dir_o = app_dir.to_path_buf();
        let fut = Self::resolve_audio_stream_inner(
            client,
            db,
            &app_dir_o,
            &title_o,
            &artist_o,
            album_o.as_deref(),
            duration_sec,
            track_id_o.as_deref(),
        );
        match tokio::time::timeout(GLOBAL_RESOLVE_DEADLINE, fut).await {
            Ok(res) => res,
            Err(_) => {
                warn!(
                    "[AudioEngine] global resolve deadline ({}s) exceeded for '{}' by '{}' — failing fast",
                    GLOBAL_RESOLVE_DEADLINE.as_secs(),
                    title_o,
                    artist_o
                );
                None
            }
        }
    }

    async fn resolve_audio_stream_inner(
        client: &Client,
        db: Option<&DatabaseManager>,
        app_dir: &Path,
        title: &str,
        artist: &str,
        album: Option<&str>,
        duration_sec: Option<u32>,
        track_id: Option<&str>,
    ) -> Option<ResolvedTrack> {
        let start_time = std::time::Instant::now();
        let track_key = make_inflight_key(title, artist, track_id);

        // ── Tier -1.5: progressive file hit (Sonora-port P4b) ───────────────
        // Checked before the hot cache: a prefetched track whose download
        // finished plays from disk, not from the remote URL the hot cache
        // remembers for it.
        // Completed `.m4a` in `stream_cache/` plays via proxy `local` branch
        // with full Range — no network at all. File path is returned; lib.rs
        // maps it to `get_proxied_local_url`.
        if let Some(vid) = vid_from_track_id(track_id) {
            if let Some(path) = crate::progressive::cached_file(app_dir, &vid) {
                let src = StreamSource::Progressive;
                info!(
                    "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                    track_key,
                    src.colored_tag(),
                    start_time.elapsed().as_millis()
                );
                return Some(ResolvedTrack {
                    stream_url: path.to_string_lossy().to_string(),
                    title: title.to_string(),
                    artist: artist.to_string(),
                    thumbnail: None,
                    duration_sec: None,
                    source: "progressive".to_string(),
                    source_type: Some(src),
                    headers: HashMap::new(),

                    loudness_db: None,
                });
            }
        }

        // ── Tier -1: hot moka cache (Sonora-port P3, 0-request replay) ──────
        // Sonora's `cache_resolutions` makes repeat plays need no lookup at
        // all. moka TTL (6h) is the expiry; no probe here — SQLite Tier 0
        // below still probes + evicts, so a dead googlevideo URL can't stick.
        if let Some(hit) = crate::cache_hot::stream_get(&track_key).await {
            if let Some(cached) = serde_json::from_str::<ResolvedTrack>(&hit)
                .ok()
                .filter(|c| crate::db::cached_title_matches(&c.title, title))
            {
                info!(
                    "[AudioEngine:Telemetry] track='{}' source=hot-cache latency_ms={}",
                    track_key,
                    start_time.elapsed().as_millis()
                );
                return Some(cached);
            }
        }

        // ── Tier 0: SQLite cache (instant) ──────────────────────────────────
        if let Some(db_mgr) = db {
            if let Some((cached_url, headers_json)) = db_mgr.get_cached_stream(&track_key, title) {
                let headers: HashMap<String, String> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                // Probe before trusting the cached URL — a dead googlevideo
                // link would make the player skip the track on every retry.
                // Perf F3: unexpired expire= skips the probe (flagged, default OFF).
                if db_mgr.stream_cache_trusted(&cached_url)
                    || probe_stream_url(&cached_url, &headers).await
                {
                    let src = StreamSource::Cache;
                    info!(
                        "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                        track_key,
                        src.colored_tag(),
                        start_time.elapsed().as_millis()
                    );
                    let resolved = ResolvedTrack {
                        stream_url: cached_url,
                        title: title.to_string(),
                        artist: artist.to_string(),
                        thumbnail: None,
                        duration_sec: None,
                        source: "cache".to_string(),
                        source_type: Some(src),
                        headers,
                        loudness_db: None,
                    };
                    if let Ok(json) = serde_json::to_string(&resolved) {
                        crate::cache_hot::stream_insert(track_key.clone(), json).await;
                    }
                    return Some(resolved);
                }
                warn!(
                    "[AudioEngine] cached stream for '{}' is dead — evicting and re-resolving",
                    track_key
                );
                db_mgr.evict_stream_match(&track_key);
                crate::cache_hot::stream_invalidate(&track_key).await;
            }
        }

        // ── Tier 0.05: Subsonic exact ID (`sub_<id>`) — signed stream URL,
        // no search. Mirrors the yt_ direct branch above.
        if let Some(tid) = track_id {
            if tid.starts_with("sub_") {
                let sid = tid.trim_start_matches("sub_");
                if !sid.is_empty() {
                    if let Some(db_mgr) = db {
                        if let Some((server, user, pass)) = crate::subsonic::creds(db_mgr) {
                            let url = crate::subsonic::stream_url(&server, &user, &pass, sid);
                            let mut headers = HashMap::new();
                            headers.insert("user-agent".to_string(), "Sadda/1.0".to_string());
                            if probe_stream_url(&url, &headers).await {
                                let src = StreamSource::SubsonicServer;
                                info!(
                                    "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                                    track_key,
                                    src.colored_tag(),
                                    start_time.elapsed().as_millis()
                                );
                                let resolved = ResolvedTrack {
                                    stream_url: url.clone(),
                                    title: title.to_string(),
                                    artist: artist.to_string(),
                                    thumbnail: None,
                                    duration_sec: duration_sec.map(|d| d as f64),
                                    source: "subsonic".to_string(),
                                    source_type: Some(src),
                                    headers: headers.clone(),
                                    loudness_db: None,
                                };
                                persist_resolve(
                                    db,
                                    &track_key,
                                    title,
                                    artist,
                                    &resolved,
                                    src.key(),
                                )
                                .await;
                                crate::progressive::prefetch(
                                    app_dir.to_path_buf(),
                                    sid.to_string(),
                                    url,
                                    headers,
                                );
                                return Some(resolved);
                            }
                            warn!("[AudioEngine] Subsonic stream for '{}' failed probe", sid);
                        }
                    }
                }
            }
        }
        // ── Tier 0.1: Direct video ID resolution (skip search entirely) ─────
        // When the caller provides a yt_ track ID, resolve that exact video
        // instead of searching by title/artist (which may return a wrong match).
        if let Some(tid) = track_id {
            if let Some(vid) = video_id_from_yt_track_id(tid) {
                {
                    info!(
                        "[AudioEngine] track_id='{}' → resolving exact video '{}' (skipping search)",
                        tid, vid
                    );
                    if let Some((resolved, src)) =
                        race_resolve_video(app_dir, vid, start_time, &track_key).await
                    {
                        persist_resolve(db, &track_key, title, artist, &resolved, src.key()).await;
                        debug!(
                            "[AudioEngine] Direct video ID resolved via source {}",
                            src.colored_tag()
                        );
                        return Some(resolved);
                    }
                    // If direct resolution fails, fall through to search path
                    warn!("[AudioEngine] Direct video ID '{}' resolution failed, falling through to search", vid);
                }
            }
        }

        debug!("[AudioEngine] no cache for '{}', resolving…", track_key);
        let clean_t = sanitize_track_title(title);
        let is_punctuation_title =
            clean_t.chars().all(|c| !c.is_alphanumeric()) || clean_t.len() <= 2;

        info!(
            "[Latency] stage=tidal_start elapsed_ms={}",
            start_time.elapsed().as_millis()
        );
        // ── Tier 0.5: Optional Hi-Fi / Lossless FLAC Stream ─────────────────
        if let Some(db_mgr) = db {
            let hifi_enabled = db_mgr.get_setting("hifi_enabled").unwrap_or_default() == "true";
            let mut hifi_url = db_mgr.get_setting("hifi_url").unwrap_or_default();
            let hifi_quality = db_mgr
                .get_setting("hifi_quality")
                .unwrap_or_else(|| "LOSSLESS".to_string());
            // Ignore loopback overrides (legacy external Python sidecar);
            // the embedded in-process server replaces them.
            if crate::is_loopback_url(&hifi_url) {
                hifi_url.clear();
            }
            if hifi_enabled && hifi_url.trim().is_empty() {
                hifi_url = crate::hifi_embedded::base_url()
                    .map(|s| s.to_string())
                    .unwrap_or_default();
            }
            // R9: normalize scheme-less hifi_url (e.g. "127.0.0.1:8787" or "my-hifi.workers.dev") so reqwest doesn't fail
            if !hifi_url.trim().is_empty() && !hifi_url.contains("://") {
                hifi_url = format!("http://{}", hifi_url.trim());
            }

            if hifi_enabled && !hifi_url.trim().is_empty() {
                debug!(
                    "[AudioEngine] Hi-Fi enabled → querying proxy at {}",
                    hifi_url
                );
                if let Some(mut resolved) = HifiEngine::resolve_hifi_stream(
                    client,
                    &hifi_url,
                    &hifi_quality,
                    &clean_t,
                    artist,
                    album,
                )
                .await
                {
                    let src = StreamSource::HiFi;
                    resolved.source_type = Some(src);
                    info!(
                        "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                        track_key,
                        src.colored_tag(),
                        start_time.elapsed().as_millis()
                    );
                    let hj = serde_json::to_string(&resolved.headers).unwrap_or_default();
                    db_mgr.save_stream_match_with_source(
                        &track_key,
                        title,
                        artist,
                        &resolved.stream_url,
                        &hj,
                        src.key(),
                    );
                    if let Ok(json) = serde_json::to_string(&resolved) {
                        crate::cache_hot::stream_insert(track_key.clone(), json).await;
                    }
                    return Some(resolved);
                } else {
                    debug!("[AudioEngine] Hi-Fi match failed/skipped → falling back to YouTube/RustyPipe");
                }
            } else if hifi_enabled {
                // R3: enabled but no URL and embedded server down — surface instead of silent fallthrough
                warn!("[AudioEngine] Hi-Fi enabled but no endpoint (embedded server unavailable and no custom URL) — falling back to YouTube/RustyPipe. Check Hi-Fi settings.");
            }
        }

        info!(
            "[Latency] stage=tidal_miss elapsed_ms={}",
            start_time.elapsed().as_millis()
        );
        // ── Tier 1a/1b: YTM search + Parallel Race (RustyPipe vs yt-dlp Direct) ───
        if let Some(results) =
            YtMusicEngine::search_youtube_music(client, &clean_t, artist, album).await
        {
            if let Some(best) =
                YtMusicEngine::rank_matches(&results, &clean_t, artist, album, duration_sec)
            {
                let vid = best.video_id.clone();
                info!(
                    "[AudioEngine] YTM matched '{}' (id: {}) → launching parallel Tier 1a/1b race",
                    best.title, vid
                );

                if let Some((resolved, src)) =
                    race_resolve_video(app_dir, &vid, start_time, &track_key).await
                {
                    persist_resolve(db, &track_key, title, artist, &resolved, src.key()).await;
                    debug!("[AudioEngine] Saved match via source {}", src.colored_tag());
                    return Some(resolved);
                }
            }
        }

        info!(
            "[Latency] stage=ytm_search_race_miss elapsed_ms={}",
            start_time.elapsed().as_millis()
        );
        // ── Tier 1a/b retry: only strip parentheticals that look like transliterations
        // (Latin inside non-Latin context) to avoid nuking legitimate "(Reprise)" etc (V12).
        // Widened from Arabic-only to any non-Latin script: Cyrillic, Greek, Hebrew, CJK, etc.
        let stripped_t = {
            let has_non_latin = clean_t.chars().any(|c| {
                let cp = c as u32;
                // Beyond Latin Extended-B (U+024F) and is alphabetic → Greek/Cyrillic/Hebrew/Arabic/CJK/Korean/…
                cp > 0x024F && c.is_alphabetic()
            });
            if has_non_latin {
                BRACKETED_RE.replace_all(&clean_t, " ").trim().to_string()
            } else {
                clean_t.clone()
            }
        };
        if !stripped_t.is_empty() && stripped_t.chars().count() > 2 && stripped_t != clean_t {
            debug!(
                "[AudioEngine] Retrying YTM match with stripped title: '{}'",
                stripped_t
            );
            if let Some(results) =
                YtMusicEngine::search_youtube_music(client, &stripped_t, artist, album).await
            {
                if let Some(best) =
                    YtMusicEngine::rank_matches(&results, &stripped_t, artist, album, duration_sec)
                {
                    let vid = best.video_id.clone();
                    info!(
                        "[AudioEngine] YTM matched (stripped) '{}' (id: {}) → launching parallel Tier 1a/1b race",
                        best.title, vid
                    );

                    if let Some((resolved, src)) =
                        race_resolve_video(app_dir, &vid, start_time, &track_key).await
                    {
                        persist_resolve(db, &track_key, title, artist, &resolved, src.key()).await;
                        debug!("[AudioEngine] Saved match via source {}", src.colored_tag());
                        return Some(resolved);
                    }
                }
            }
        }

        info!(
            "[Latency] stage=stripped_retry_miss elapsed_ms={}",
            start_time.elapsed().as_millis()
        );
        // ── Tier 1c: Direct yt-dlp search query (last resort, validated) ────
        let query = if is_punctuation_title && album.is_some() && !album.unwrap().trim().is_empty()
        {
            format!(
                "ytsearch1:{} {} Official Audio",
                artist,
                album.unwrap().trim()
            )
        } else {
            format!("ytsearch1:{} {} Official Audio", artist, clean_t)
        };
        info!(
            "[AudioEngine] YTM unmatched / race failed — yt-dlp search fallback: '{}'",
            query
        );
        match YtDlpStreamExtractor::resolve_stream_url(app_dir, &query, None).await {
            Ok(mut resolved) => {
                // Validate Tier 1c result: ensure the returned title has at least
                // some word overlap with the requested title to prevent completely
                // wrong songs from being played.
                let returned_title_words = YtMusicEngine::tokenize_words(&resolved.title);
                let target_title_words = YtMusicEngine::tokenize_words(&clean_t);
                let target_artist_words = YtMusicEngine::tokenize_words(artist);

                let title_coverage =
                    YtMusicEngine::word_coverage(&target_title_words, &returned_title_words);
                let artist_in_title =
                    YtMusicEngine::word_coverage(&target_artist_words, &returned_title_words);
                let artist_in_artist = YtMusicEngine::word_coverage(
                    &target_artist_words,
                    &YtMusicEngine::tokenize_words(&resolved.artist),
                );

                // R8: instrumentals / unknown artist: require stronger title (0.60) since artist gate is vacuous.
                let has_title_match = if target_title_words.is_empty() {
                    false
                } else if target_artist_words.is_empty() {
                    title_coverage >= 0.60
                } else {
                    title_coverage >= 0.40
                };
                let has_artist_match = target_artist_words.is_empty()
                    || artist_in_artist >= 0.5
                    || artist_in_title >= 0.5;

                // HARD GATE: BOTH title AND artist must agree. Previously an
                // OR let a totally different song through whenever the artist
                // matched — e.g. query 'Andra Dare Korai' returning 'Andra
                // Dare - Dacryphilia' (artist 1.0, title 0.0) and playing it.
                if has_title_match && has_artist_match {
                    let src = StreamSource::YtDlpSearch;
                    resolved.source = "ytdlp_search".to_string();
                    resolved.source_type = Some(src);
                    info!(
                        "[AudioEngine:Telemetry] track='{}' source={} latency_ms={} returned_title='{}'",
                        track_key,
                        src.colored_tag(),
                        start_time.elapsed().as_millis(),
                        resolved.title,
                    );
                    if let Some(db_mgr) = db {
                        let hj = serde_json::to_string(&resolved.headers).unwrap_or_default();
                        db_mgr.save_stream_match_with_source(
                            &track_key,
                            title,
                            artist,
                            &resolved.stream_url,
                            &hj,
                            src.key(),
                        );
                        if let Ok(json) = serde_json::to_string(&resolved) {
                            crate::cache_hot::stream_insert(track_key.clone(), json).await;
                        }
                    }
                    Some(resolved)
                } else {
                    warn!(
                        "[AudioEngine:Telemetry] track='{}' source={} REJECTED (title_cov={:.2}, artist_match={:.2}) returned='{}' by '{}' total_latency_ms={}",
                        track_key, StreamSource::YtDlpSearch.colored_tag(), title_coverage, artist_in_artist.max(artist_in_title),
                        resolved.title, resolved.artist,
                        start_time.elapsed().as_millis()
                    );
                    None
                }
            }
            Err(e) => {
                warn!(
                    "[AudioEngine:Telemetry] track='{}' ALL TIERS FAILED total_latency_ms={} error: {}",
                    track_key,
                    start_time.elapsed().as_millis(),
                    e
                );
                None
            }
        }
    }

    /// Resolve a stream by YouTube video ID directly (no YTM search step).
    /// Used by `prefetch_audio_stream` and direct YouTube URLs.
    pub async fn resolve_by_video_id(
        db: Option<&DatabaseManager>,
        app_dir: &Path,
        video_id: &str,
        title: &str,
        artist: &str,
        track_id: Option<&str>,
    ) -> Option<ResolvedTrack> {
        let start_time = std::time::Instant::now();
        let track_key = make_inflight_key(title, artist, track_id);

        // Hot moka fast path (Sonora-port P3).
        if let Some(hit) = crate::cache_hot::stream_get(&track_key).await {
            if let Some(cached) = serde_json::from_str::<ResolvedTrack>(&hit)
                .ok()
                .filter(|c| crate::db::cached_title_matches(&c.title, title))
            {
                return Some(cached);
            }
        }

        // Check cache first
        if let Some(db_mgr) = db {
            if let Some((cached_url, headers_json)) = db_mgr.get_cached_stream(&track_key, title) {
                let headers = serde_json::from_str(&headers_json).unwrap_or_default();
                // Probe before trusting the cached URL — a dead googlevideo
                // link would make the player skip the track on every retry.
                // Perf F3: unexpired expire= skips the probe (flagged, default OFF).
                if db_mgr.stream_cache_trusted(&cached_url)
                    || probe_stream_url(&cached_url, &headers).await
                {
                    let src = StreamSource::Cache;
                    info!(
                        "[AudioEngine:Telemetry] track='{}' source={} latency_ms={}",
                        track_key,
                        src.colored_tag(),
                        start_time.elapsed().as_millis()
                    );
                    let resolved = ResolvedTrack {
                        stream_url: cached_url,
                        title: title.to_string(),
                        artist: artist.to_string(),
                        thumbnail: None,
                        duration_sec: None,
                        source: "cache".to_string(),
                        source_type: Some(src),
                        headers,
                        loudness_db: None,
                    };
                    if let Ok(json) = serde_json::to_string(&resolved) {
                        crate::cache_hot::stream_insert(track_key.clone(), json).await;
                    }
                    return Some(resolved);
                }
                warn!(
                    "[AudioEngine] cached stream for '{}' is dead — evicting and re-resolving",
                    track_key
                );
                db_mgr.evict_stream_match(&track_key);
                crate::cache_hot::stream_invalidate(&track_key).await;
            }
        }

        // Parallel race for direct video ID
        if let Some((resolved, src)) =
            race_resolve_video(app_dir, video_id, start_time, &track_key).await
        {
            if let Some(db_mgr) = db {
                let hj = serde_json::to_string(&resolved.headers).unwrap_or_default();
                db_mgr.save_stream_match_with_source(
                    &track_key,
                    title,
                    artist,
                    &resolved.stream_url,
                    &hj,
                    src.key(),
                );
                if let Ok(json) = serde_json::to_string(&resolved) {
                    crate::cache_hot::stream_insert(track_key.clone(), json).await;
                }
            }
            debug!(
                "[AudioEngine] resolve_by_video_id saved match via source {}",
                src.colored_tag()
            );
            return Some(resolved);
        }

        warn!(
            "[AudioEngine:Telemetry] track='{}' video_id='{}' ALL TIERS FAILED total_latency_ms={}",
            track_key,
            video_id,
            start_time.elapsed().as_millis()
        );
        None
    }
}

impl SourcedTrackEngine {
    /// Background warm-up: exercises the fork search path (visitor id +
    /// connection pool) so the first real playback doesn't pay the cold-start
    /// cost. Fire-and-forget from app setup.
    pub async fn warmup() {
        let start = std::time::Instant::now();
        // A minimal music search exercises the full InnerTube client path.
        let _ = crate::ytm_fork::search_songs_fast("warmup").await;
        log::info!(
            "[SourcedTrack] fork warm-up complete in {:?}",
            start.elapsed()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Perf F3: expiry-trust predicate. prove the fallback rule with a stale
    // URL: expired/missing expire= must NOT trust (probe path preserved).
    #[test]
    fn parse_url_expire_vectors() {
        assert_eq!(
            parse_url_expire(
                "https://r1---sn.googlevideo.com/videoplayback?expire=1899999999&ei=x&ip=y"
            ),
            Some(1899999999)
        );
        assert_eq!(parse_url_expire("https://x.test/v?a=1&expire=42"), Some(42));
        assert_eq!(parse_url_expire("https://x.test/v?expire=0"), Some(0));
        assert_eq!(parse_url_expire("https://x.test/v?expire=abc"), None);
        assert_eq!(parse_url_expire("https://x.test/v?n=1"), None);
        assert_eq!(parse_url_expire("not a url"), None);
        assert_eq!(parse_url_expire(""), None);
    }

    #[test]
    fn url_trust_boundaries() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let url = |exp: i64| format!("https://r1---sn.googlevideo.com/v?expire={exp}&x=1");
        // Fresh with margin -> trusted (probe skipped).
        assert!(url_trusted_without_probe(&url(now + 3600)));
        // Inside the 10-minute margin -> NOT trusted (probe preserved).
        assert!(!url_trusted_without_probe(&url(now + 599)));
        // Stale URL -> NOT trusted: the error -> evict -> re-resolve fallback
        // from the audit still runs.
        assert!(!url_trusted_without_probe(&url(now - 10)));
        assert!(!url_trusted_without_probe(&url(0)));
        // No expire= -> never trusted (current TTL+probe path).
        assert!(!url_trusted_without_probe("https://x.test/stream.m3u8"));
    }

    #[tokio::test]
    #[ignore = "needs network access to YouTube; run with `cargo test -- --ignored`"]
    async fn test_race_resolve_video() {
        let app_dir = std::env::var("APPDATA")
            .map(|a| std::path::PathBuf::from(a).join("com.sadda.desktop"))
            .unwrap_or_else(|_| std::env::temp_dir().join("com.sadda.desktop"));
        let _ = std::fs::create_dir_all(&app_dir);

        crate::pot_sidecar::PotSidecar::start(&app_dir).await;

        let res = SourcedTrackEngine::resolve_by_video_id(
            None,
            &app_dir,
            "A0mPgF2LEi0",
            "Abdel Kader",
            "Rachid Taha",
            None,
        )
        .await;

        assert!(res.is_some(), "resolve_by_video_id must resolve");
        let track = res.unwrap();
        assert!(!track.stream_url.is_empty());
        println!(
            "Resolved video directly: '{}' -> {}",
            track.title, track.stream_url
        );
    }
}

#[cfg(test)]
mod probe_log_tests {
    use super::probe_log_prefix;

    #[test]
    fn probe_log_prefix_never_panics_on_multibyte_urls() {
        // 95 ASCII bytes, then a 3-byte CJK char spanning bytes 95..98:
        // the old byte slice at 96 landed inside it and panicked the probe
        // error handler.
        let url = format!("{}{}", "a".repeat(95), "漢字/path");
        let prefix = probe_log_prefix(&url);
        assert!(prefix.starts_with(&"a".repeat(95)));
        assert!(prefix.chars().count() <= 96);
    }

    #[test]
    fn probe_log_prefix_truncates_ascii_urls() {
        let url = "b".repeat(200);
        assert_eq!(probe_log_prefix(&url).len(), 96);
        assert_eq!(probe_log_prefix("short").len(), 5);
    }
}

/// Regression tests for the playback failure taxonomy
/// (docs/PLAYBACK_FAILURES.md), Rust side of the probe.
#[cfg(test)]
mod failure_taxonomy_tests {
    use super::{classify_probe_status, po_token_suspect, video_id_from_yt_track_id, ProbeFailure};

    #[test]
    fn yt_track_ids_keep_underscores_inside_the_video_id() {
        assert_eq!(
            video_id_from_yt_track_id("yt_w3E_6WFdUdg"),
            Some("w3E_6WFdUdg")
        );
        assert_eq!(
            video_id_from_yt_track_id("yt_g4liKAawbvc"),
            Some("g4liKAawbvc")
        );
        assert_eq!(
            video_id_from_yt_track_id("yt_a-b_c-d_e-f"),
            Some("a-b_c-d_e-f")
        );
        // A suffix after the 11-char id is dropped.
        assert_eq!(
            video_id_from_yt_track_id("yt_g4liKAawbvc_3"),
            Some("g4liKAawbvc")
        );
        // Not a video id: too short, bad chars, wrong prefix, no boundary.
        assert_eq!(video_id_from_yt_track_id("yt_w3E"), None);
        assert_eq!(video_id_from_yt_track_id("yt_g4li KAawbv"), None);
        assert_eq!(video_id_from_yt_track_id("sc_12345678901"), None);
        assert_eq!(video_id_from_yt_track_id("yt_g4liKAawbvcX"), None);
    }

    const NOW: i64 = 1_800_000_000;

    #[test]
    fn probe_status_classes() {
        assert_eq!(classify_probe_status(200), None);
        assert_eq!(classify_probe_status(206), None);
        assert_eq!(
            classify_probe_status(403),
            Some(ProbeFailure::Rejected(403))
        );
        assert_eq!(
            classify_probe_status(401),
            Some(ProbeFailure::Rejected(401))
        );
        assert_eq!(classify_probe_status(404), Some(ProbeFailure::Gone(404)));
        assert_eq!(classify_probe_status(410), Some(ProbeFailure::Gone(410)));
        // Failure class: network. Server-side trouble is not a dead URL.
        assert_eq!(classify_probe_status(503), Some(ProbeFailure::Http(503)));
        assert_eq!(classify_probe_status(429), Some(ProbeFailure::Http(429)));
    }

    // Failure class: PO token expiry. A 403 on an unexpired googlevideo URL
    // is blamed on the token, so the token gets dropped and re-minted.
    #[test]
    fn unexpired_googlevideo_403_is_a_po_token_suspect() {
        let url = format!(
            "https://rr1---sn-abc.googlevideo.com/videoplayback?expire={}&itag=251",
            NOW + 3600
        );
        assert!(po_token_suspect(&url, ProbeFailure::Rejected(403), NOW));
        // No expire= at all: the token is still the best explanation.
        assert!(po_token_suspect(
            "https://rr1---sn-abc.googlevideo.com/videoplayback?itag=251",
            ProbeFailure::Rejected(403),
            NOW
        ));
    }

    // Failure class: cache staleness. An expired URL is just old; it must
    // not throw away a good token.
    #[test]
    fn expired_url_403_is_not_blamed_on_the_token() {
        let url = format!(
            "https://rr1---sn-abc.googlevideo.com/videoplayback?expire={}&itag=251",
            NOW - 60
        );
        assert!(!po_token_suspect(&url, ProbeFailure::Rejected(403), NOW));
    }

    #[test]
    fn non_youtube_or_non_403_failures_keep_the_token() {
        let url = "https://cf-media.sndcdn.com/abc.128.mp3?Policy=x";
        assert!(!po_token_suspect(url, ProbeFailure::Rejected(403), NOW));
        // A look-alike host must not match.
        assert!(!po_token_suspect(
            "https://googlevideo.com.evil.test/videoplayback",
            ProbeFailure::Rejected(403),
            NOW
        ));
        let gv = "https://rr1---sn-abc.googlevideo.com/videoplayback";
        assert!(!po_token_suspect(gv, ProbeFailure::Gone(404), NOW));
        assert!(!po_token_suspect(gv, ProbeFailure::Timeout, NOW));
        assert!(!po_token_suspect(gv, ProbeFailure::Network, NOW));
    }
}

#[cfg(test)]
mod verified_stream_tests {
    use super::*;

    #[test]
    fn verified_set_skips_reprobe_until_forgotten() {
        let url = "https://example.invalid/verified-stream-test?expire=1";
        assert!(!recently_verified(url));
        mark_verified(url);
        assert!(recently_verified(url));
        forget_verified_streams();
        VERIFIED_STREAMS.run_pending_tasks();
        assert!(!recently_verified(url));
    }

    #[test]
    fn local_paths_are_never_recorded() {
        mark_verified("C:/music/song.flac");
        assert!(!recently_verified("C:/music/song.flac"));
    }
}

#[cfg(test)]
mod song_counterpart_tests {
    use super::pick_song_counterpart;
    use crate::ytmusic::YtMusicSearchResult;

    fn song(vid: &str, title: &str, artist: &str, dur: u32) -> YtMusicSearchResult {
        YtMusicSearchResult {
            video_id: vid.into(),
            title: title.into(),
            artist: artist.into(),
            duration_sec: Some(dur),
            ..Default::default()
        }
    }

    // Lionsong from the log: the track carried the music video id
    // (MWHpoJT3qK4, "björk: lionsong" on the björk channel); the song search
    // has the album audio. Play the album audio, like Spotify-sourced tracks.
    #[test]
    fn music_video_id_is_swapped_for_the_album_audio() {
        let results = vec![
            song("ATVlionsong", "Lionsong", "Björk", 361),
            song("ATVblacklak", "Black Lake", "Björk", 607),
        ];
        let got = pick_song_counterpart("MWHpoJT3qK4", &results, "Lionsong", "Björk", None, Some(365));
        assert_eq!(got.map(|r| r.video_id.as_str()), Some("ATVlionsong"));
    }

    #[test]
    fn an_id_that_is_already_a_song_result_is_kept() {
        let results = vec![song("6qmcN-N8Amk", "Stonemilker", "Björk", 409)];
        assert!(pick_song_counterpart("6qmcN-N8Amk", &results, "Stonemilker", "Björk", None, Some(409)).is_none());
    }

    #[test]
    fn no_confident_song_match_keeps_the_original_video() {
        // A different song by the same artist is not a counterpart.
        let results = vec![song("ATVother0001", "Hyperballad", "Björk", 321)];
        assert!(pick_song_counterpart("MWHpoJT3qK4", &results, "Lionsong", "Björk", None, Some(365)).is_none());
        assert!(pick_song_counterpart("MWHpoJT3qK4", &[], "Lionsong", "Björk", None, Some(365)).is_none());
    }

    #[test]
    fn a_far_longer_video_keeps_the_original() {
        // >90 s apart is never the same recording (rank_matches hard gate):
        // a long-form performance stays what the user picked.
        let results = vec![song("ATVlionsong", "Lionsong", "Björk", 361)];
        assert!(pick_song_counterpart("MWHpoJT3qK4", &results, "Lionsong", "Björk", None, Some(900)).is_none());
    }

    // Live check against YT Music with the ids from the bug report.
    #[tokio::test]
    #[ignore = "needs network access to YouTube Music; run with `cargo test -- --ignored`"]
    async fn live_music_videos_map_to_album_audio() {
        let client = reqwest::Client::new();
        for (vid, title) in [("MWHpoJT3qK4", "Lionsong"), ("loB0kmz_0MM", "Jóga")] {
            let got = super::song_counterpart(&client, vid, title, "Björk", None, None).await;
            println!("{title}: yt_{vid} -> {got:?}");
            assert!(got.is_some_and(|c| c.video_id != vid), "{title} kept the music video");
        }
        // Already the album audio (Björk - Topic): kept.
        let kept = super::song_counterpart(&client, "6qmcN-N8Amk", "Stonemilker", "Björk", None, None).await;
        println!("Stonemilker: yt_6qmcN-N8Amk -> {kept:?}");
        assert!(kept.is_none());
    }

    #[test]
    fn watch_urls_yield_their_video_id() {
        use super::video_id_from_watch_url as v;
        assert_eq!(v("https://www.youtube.com/watch?v=MWHpoJT3qK4"), Some("MWHpoJT3qK4"));
        assert_eq!(v("https://music.youtube.com/watch?v=h9_38TR_ICI&list=x"), Some("h9_38TR_ICI"));
        assert_eq!(v("https://youtu.be/loB0kmz_0MM?t=3"), Some("loB0kmz_0MM"));
        assert_eq!(v("https://www.youtube.com/watch?v=short"), None);
        assert_eq!(v("https://artist.bandcamp.com/track/x"), None);
    }

    #[test]
    fn missing_title_or_artist_never_swaps() {
        let results = vec![song("ATVlionsong", "Lionsong", "Björk", 361)];
        assert!(pick_song_counterpart("MWHpoJT3qK4", &results, "", "Björk", None, None).is_none());
        assert!(pick_song_counterpart("MWHpoJT3qK4", &results, "Lionsong", "", None, None).is_none());
    }
}

#[cfg(test)]
mod stream_key_tests {
    use super::make_inflight_key;

    // Perf F2: MIRRORED vectors (see src/utils/streamKey.test.ts).
    // Change both together — drift fails a test.
    #[test]
    fn stream_key_vectors() {
        assert_eq!(
            make_inflight_key("Song", "Artist", Some("yt_ABC123")),
            "id::yt_abc123"
        );
        // sourceTrackId wins: TS resolves the id before calling.
        assert_eq!(
            make_inflight_key("Song", "Artist", Some("yt_Z9")),
            "id::yt_z9"
        );
        assert_eq!(
            make_inflight_key("Song", "Artist", Some("  ")),
            "artist::song"
        );
        assert_eq!(make_inflight_key("Song", "Artist", None), "artist::song");
        assert_eq!(make_inflight_key("", "", None), "::");
    }
}
