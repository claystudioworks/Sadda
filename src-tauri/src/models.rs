use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct Track {
    pub id: Option<String>,
    pub t: String, // Title
    pub a: String, // Artist
    pub d: String, // Duration string e.g. "3:42"
    pub album: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u32>,
    #[serde(rename = "coverUrl")]
    pub cover_url: Option<String>,
    #[serde(rename = "audioUrl")]
    pub audio_url: Option<String>,
    #[serde(rename = "dateAdded", default)]
    pub date_added: Option<String>,
    #[serde(rename = "playedAt", default)]
    pub played_at: Option<String>,
    #[serde(rename = "playCount", default)]
    pub play_count: Option<u64>,
    #[serde(default)]
    pub confidence: Option<String>,
    #[serde(rename = "originalUploader", default)]
    pub original_uploader: Option<String>,
    #[serde(rename = "uploaderName", default)]
    pub uploader_name: Option<String>,
    #[serde(rename = "uploaderUrl", default)]
    pub uploader_url: Option<String>,
    /// Human-facing permalink on the source platform (e.g.
    /// https://soundcloud.com/artist/track). Used for copy-link actions;
    /// never an API URL.
    #[serde(rename = "externalUrl", default)]
    pub external_url: Option<String>,
    #[serde(rename = "artistSource", default)]
    pub artist_source: Option<String>,
    #[serde(default)]
    pub artists: Option<Vec<String>>,
    /// Platform id of the primary artist (YT Music channel `UC…`), so the app
    /// opens/follows/links the artist by id instead of re-searching the name.
    #[serde(rename = "artistId", default, skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    /// Ids aligned with `artists` (empty string where an artist has no link).
    #[serde(rename = "artistIds", default, skip_serializing_if = "Option::is_none")]
    pub artist_ids: Option<Vec<String>>,
    /// Platform album id (YT Music `MPREb_…`).
    #[serde(rename = "albumId", default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    // ── Sonora local parity (crates/music/src/local/wire.rs) ────────────
    /// The album grouping key from ALBUMARTIST — not the per-track artist.
    #[serde(rename = "albumArtist", default)]
    pub album_artist: Option<String>,
    #[serde(rename = "trackNo", default)]
    pub track_no: Option<u32>,
    #[serde(rename = "discNo", default)]
    pub disc_no: Option<u32>,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub composer: Option<String>,
    #[serde(rename = "replayGainTrackGain", default)]
    pub replaygain_track_gain: Option<f32>,
    #[serde(rename = "replayGainTrackPeak", default)]
    pub replaygain_track_peak: Option<f32>,
    /// Album-gain fallback when track gain is absent (Sonora tags cascade).
    #[serde(rename = "replayGainAlbumGain", default)]
    pub replaygain_album_gain: Option<f32>,
    #[serde(rename = "replayGainAlbumPeak", default)]
    pub replaygain_album_peak: Option<f32>,
    /// Last write time in whole seconds since the epoch (Sonora `wire::modified_at`),
    /// so an incremental scan can skip files whose mtime+size are unchanged.
    #[serde(default)]
    pub mtime: Option<i64>,
    /// File size in bytes (with mtime, the incremental skip key).
    #[serde(rename = "fileSize", default)]
    pub file_size: Option<u64>,
    #[serde(rename = "trackTotal", default)]
    pub track_total: Option<u32>,
    #[serde(rename = "discTotal", default)]
    pub disc_total: Option<u32>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub isrc: Option<String>,
    #[serde(default)]
    pub comment: Option<String>,
    /// Embedded unsynchronized lyrics (ID3 USLT / Vorbis LYRICS) or adjacent
    /// `.lrc` sidecar contents (Sonora `local/lyrics.rs` parity).
    #[serde(rename = "embeddedLyrics", default)]
    pub embedded_lyrics: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamSource {
    #[serde(alias = "youtube_music", rename = "rustypipe")]
    RustyPipe, // RustyPipe Native Player API / Tier 1a
    #[serde(rename = "fork")]
    Fork, // Sonora fork best_audio (guest→signed, PO tokens) / Tier 1a-fast
    #[serde(rename = "progressive")]
    Progressive, // Local progressive file cache (P4b) — Range-served temp file
    #[serde(rename = "subsonic")]
    SubsonicServer, // Self-hosted Subsonic/Navidrome stream
    #[serde(rename = "ytdlp_direct")]
    YtDlpDirect, // Tier 1b (yt-dlp + PO Token Sidecar)
    #[serde(rename = "ytdlp_search")]
    YtDlpSearch, // Tier 1c (yt-dlp search query + PO Token)
    #[serde(rename = "hifi")]
    HiFi, // Lossless FLAC / Tidal
    #[serde(rename = "cache")]
    Cache, // SQLite Cache (Tier 0)
    #[serde(rename = "soundcloud")]
    SoundCloud,
    #[serde(rename = "spotify")]
    Spotify,
    #[serde(rename = "bandcamp")]
    Bandcamp,
    #[serde(rename = "local")]
    Local,
    #[serde(rename = "other")]
    Other,
}

impl Default for StreamSource {
    fn default() -> Self {
        StreamSource::Other
    }
}

impl StreamSource {
    /// Stable machine key (used for cache persistence & frontend badges).
    pub fn key(&self) -> &'static str {
        match self {
            Self::RustyPipe => "rustypipe",
            Self::Fork => "fork",
            Self::Progressive => "progressive",
            Self::SubsonicServer => "subsonic",
            Self::YtDlpDirect => "ytdlp_direct",
            Self::YtDlpSearch => "ytdlp_search",
            Self::HiFi => "hifi",
            Self::Cache => "cache",
            Self::SoundCloud => "soundcloud",
            Self::Spotify => "spotify",
            Self::Bandcamp => "bandcamp",
            Self::Local => "local",
            Self::Other => "other",
        }
    }

    /// Inverse of [`key`](Self::key), for source labels read back from the
    /// stream cache. Unknown keys are `Other`.
    pub fn from_key(key: &str) -> Self {
        match key {
            "rustypipe" => Self::RustyPipe,
            "fork" => Self::Fork,
            "progressive" => Self::Progressive,
            "subsonic" => Self::SubsonicServer,
            "ytdlp_direct" => Self::YtDlpDirect,
            "ytdlp_search" => Self::YtDlpSearch,
            "hifi" => Self::HiFi,
            "cache" => Self::Cache,
            "soundcloud" => Self::SoundCloud,
            "spotify" => Self::Spotify,
            "bandcamp" => Self::Bandcamp,
            "local" => Self::Local,
            _ => Self::Other,
        }
    }

    /// Human-facing quality label for the Now-Playing badge.
    pub fn quality_label(&self) -> &'static str {
        match self {
            Self::HiFi => "FLAC \u{b7} Lossless",
            Self::RustyPipe
            | Self::Fork
            | Self::Progressive
            | Self::YtDlpDirect
            | Self::YtDlpSearch => "AAC \u{b7} ~128kbps",
            Self::SoundCloud => "SC \u{b7} Streaming",
            Self::SubsonicServer => "Subsonic \u{b7} Streaming",
            Self::Local => "Local File",
            _ => "",
        }
    }
}

impl std::fmt::Display for StreamSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let s = match self {
            Self::RustyPipe => "RustyPipe",
            Self::Fork => "Fork",
            Self::Progressive => "Progressive",
            Self::SubsonicServer => "Subsonic",
            Self::YtDlpDirect => "yt-dlp Direct",
            Self::YtDlpSearch => "yt-dlp Search",
            Self::HiFi => "Hi-Fi FLAC",
            Self::Cache => "Cache",
            Self::SoundCloud => "SoundCloud",
            Self::Spotify => "Spotify",
            Self::Bandcamp => "Bandcamp",
            Self::Local => "Local File",
            Self::Other => "Other",
        };
        write!(f, "{s}")
    }
}

impl StreamSource {
    pub fn colored_tag(&self) -> String {
        use colored::*;
        match self {
            // Pink / Bright Magenta
            Self::RustyPipe => "RustyPipe".truecolor(255, 105, 180).bold().to_string(),
            // Sonora fork (Teal)
            Self::Fork => "Fork".truecolor(45, 212, 191).bold().to_string(),
            Self::Progressive => "Progressive".truecolor(52, 211, 153).bold().to_string(),
            Self::SubsonicServer => "Subsonic".truecolor(34, 211, 238).bold().to_string(),
            // Red-Orange
            Self::YtDlpDirect => "yt-dlp Direct".truecolor(255, 75, 20).bold().to_string(),
            // Dark / Black Red
            Self::YtDlpSearch => "yt-dlp Search".truecolor(185, 28, 28).bold().to_string(),
            // Cyan bold
            Self::HiFi => "Hi-Fi FLAC".truecolor(6, 182, 212).bold().to_string(),
            // Cache (Purple)
            Self::Cache => "Cache".truecolor(168, 85, 247).bold().to_string(),
            // SoundCloud (Orange bold)
            Self::SoundCloud => "SoundCloud".truecolor(255, 107, 0).bold().to_string(),
            // Spotify (Green bold)
            Self::Spotify => "Spotify".truecolor(34, 197, 94).bold().to_string(),
            // Bandcamp (Cyan/Blue)
            Self::Bandcamp => "Bandcamp".truecolor(59, 130, 246).bold().to_string(),
            Self::Local => "Local".white().dimmed().to_string(),
            Self::Other => "Other".white().dimmed().to_string(),
        }
    }
}

/// Normalized result of a single yt-dlp extraction. `stream_url` is an opaque
/// direct media URL (googlevideo/bcbits) that must be fed to the player and
/// HTTP client whole — never string-mangled, shell-interpolated, or re-encoded.
/// `headers` carries the request headers yt-dlp used (User-Agent / Referer /
/// Origin), required to play IP/UA-bound googlevideo URLs.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ResolvedTrack {
    #[serde(rename = "streamUrl")]
    pub stream_url: String,
    pub title: String,
    pub artist: String,
    pub thumbnail: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<f64>,
    pub source: String,
    #[serde(rename = "sourceType", default)]
    pub source_type: Option<StreamSource>,
    pub headers: HashMap<String, String>,
    /// Per-track loudness from stream metadata (YouTube `loudness_db`).
    /// Sonora `Fetch::loudness` → engine `normalisation()`; frontend applies
    /// `10^(−loudness_db/20)` gain via WebAudio (YouTube `loudnessDb` is relative to −14 LUFS). `None` = unity gain.
    #[serde(default)]
    pub loudness_db: Option<f32>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct AudioStreamSource {
    pub url: String,
    pub quality: Option<String>,
    pub bitrate: Option<u32>,
    pub container: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LyricWord {
    /// Seconds, absolute (Sonora word-timing: Kugou KRC `<at,len>` is
    /// line-relative, NetEase YRC `(at,len)` is absolute).
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
    /// Word-level karaoke timing; empty when the source is line-synced only.
    #[serde(default)]
    pub words: Vec<LyricWord>,
    /// Line end in seconds — populates the lyric highlight window and the
    /// word-karaoke clamp (`w.start <= at < w.end`, Sonora
    /// `lyrics/mod.rs::active_word`). `None` when the source carries no end
    /// (last line, or line-synced LRC whose next line is unknown).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    /// Background / echo / harmony vocal lane text (Sonora `LyricsLane`
    /// parity): untimed YRC "（la）" parens, LRC "(Echo)" groups, TTML
    /// `x-bg` spans, KRC/Kugou `~` alt lines. Rendered dimmed by the
    /// frontend; `None` when the line is single-voice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct LyricsResult {
    #[serde(rename = "plainLyrics")]
    pub plain_lyrics: Option<String>,
    #[serde(rename = "syncedLyrics")]
    pub synced_lyrics: Option<Vec<LyricLine>>,
    /// Which provider won (`lrclib`, `netease`, `kugou`, `youtube`, `genius`).
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub instrumental: bool,
    /// Songwriters when the source exposes them: NetEase `作词/作曲` credit
    /// headers (YRC `{…}` JSON lines), Musixmatch `Writer(s):` copyright
    /// (Sonora `netease::writers` / `musixmatch::credited` parity).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub writers: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpotifyPlaylistResult {
    pub title: String,
    pub description: Option<String>,
    #[serde(rename = "coverUrl")]
    pub cover_url: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpotifyUserProfile {
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    #[serde(rename = "avatarUrl")]
    pub avatar_url: Option<String>,
    pub followers: Option<u64>,
    #[serde(default)]
    pub product: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpotifyUserLibraryData {
    pub profile: Option<SpotifyUserProfile>,
    pub likes: Vec<Track>,
    pub playlists: Vec<SpotifyPlaylistResult>,
    #[serde(rename = "savedAlbums", default)]
    pub saved_albums: Vec<SpotifyPlaylistResult>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct SpotifySearchResults {
    pub tracks: Vec<Track>,
    pub albums: Vec<ArtistAlbumItem>,
    pub artists: Vec<SimilarArtistItem>,
    pub playlists: Vec<ArtistPlaylistInfo>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ArtistAlbumItem {
    pub id: String,
    pub name: String,
    pub artist: String,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
    #[serde(rename = "releaseYear")]
    pub release_year: Option<String>,
    #[serde(rename = "type")]
    pub release_type: Option<String>,
    #[serde(rename = "trackCount")]
    pub track_count: Option<u32>,
    pub playcount: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ArtistDiscography {
    pub all: Vec<ArtistAlbumItem>,
    pub popular: Vec<ArtistAlbumItem>,
    pub albums: Vec<ArtistAlbumItem>,
    pub singles: Vec<ArtistAlbumItem>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SimilarArtistItem {
    pub id: String,
    pub name: String,
    pub image: String,
    pub listeners: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ArtistPlaylistInfo {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
}

/// One item of a YT Music artist-page carousel.
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct ArtistShelfItem {
    /// "album" | "playlist" | "artist" | "video" | "other"
    pub kind: String,
    pub title: String,
    /// YT's own subtitle line, e.g. "Single • 2025", "Playlist • Deftones • 1.2M views".
    pub subtitle: String,
    #[serde(rename = "browseId", default)]
    pub browse_id: Option<String>,
    #[serde(rename = "videoId", default)]
    pub video_id: Option<String>,
    #[serde(rename = "playlistId", default)]
    pub playlist_id: Option<String>,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
    #[serde(default)]
    pub explicit: bool,
}

/// An artist-page carousel with YT Music's own title ("Albums", "Featured on",
/// "Playlists by X", "Fans might also like", ...), in page order.
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct ArtistShelf {
    pub title: String,
    /// Browse id + params of the shelf's "More" page, when YT links one.
    #[serde(rename = "moreId", default)]
    pub more_id: Option<String>,
    #[serde(rename = "moreParams", default)]
    pub more_params: Option<String>,
    pub items: Vec<ArtistShelfItem>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ArtistPageData {
    /// Platform artist id (YT Music channel `UC…`) the page was built from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// YT Music carousels in page order (empty for non-YT sources).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shelves: Vec<ArtistShelf>,
    pub name: String,
    pub bio: String,
    #[serde(rename = "monthlyListeners")]
    pub monthly_listeners: String,
    pub playcount: String,
    pub verified: bool,
    #[serde(rename = "headerImage")]
    pub header_image: String,
    #[serde(rename = "avatarImage")]
    pub avatar_image: String,
    pub tags: Vec<String>,
    #[serde(rename = "popularTracks")]
    pub popular_tracks: Vec<Track>,
    pub discography: ArtistDiscography,
    #[serde(rename = "artistPlaylists")]
    pub artist_playlists: Vec<ArtistPlaylistInfo>,
    #[serde(rename = "similarArtists")]
    pub similar_artists: Vec<SimilarArtistItem>,
    #[serde(rename = "appearsOn")]
    pub appears_on: Vec<ArtistAlbumItem>,
    #[serde(rename = "discoveredOn")]
    pub discovered_on: Vec<ArtistPlaylistInfo>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AlbumPageData {
    pub name: String,
    pub artist: String,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
    #[serde(rename = "artistAvatar")]
    pub artist_avatar: Option<String>,
    #[serde(rename = "releaseDate")]
    pub release_date: String,
    #[serde(rename = "releaseYear")]
    pub release_year: String,
    #[serde(rename = "totalTracks")]
    pub total_tracks: u32,
    #[serde(rename = "totalDuration")]
    pub total_duration: String,
    #[serde(rename = "type")]
    pub album_type: Option<String>,
    pub label: Option<String>,
    pub copyright: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    pub tracks: Vec<Track>,
    #[serde(rename = "moreByArtist")]
    pub more_by_artist: Vec<ArtistAlbumItem>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ChartItem {
    pub name: String,
    pub artist: Option<String>,
    pub image: String,
    pub listeners: Option<String>,
    pub playcount: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ExploreChartsData {
    #[serde(rename = "topArtists")]
    pub top_artists: Vec<ChartItem>,
    #[serde(rename = "topTracks")]
    pub top_tracks: Vec<Track>,
    #[serde(rename = "topAlbums")]
    pub top_albums: Vec<ArtistAlbumItem>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct SearchStreamOption {
    pub platform: String,
    #[serde(rename = "audioUrl")]
    pub audio_url: Option<String>,
    pub id: Option<String>,
}

/// Platform ids that travel with a track through search fusion, so results
/// keep their real artist/album ids (YT Music `UC…` / `MPREb_…`).
#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq)]
pub struct TrackLinks {
    #[serde(rename = "artistId", default, skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
    #[serde(rename = "artistIds", default, skip_serializing_if = "Option::is_none")]
    pub artist_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artists: Option<Vec<String>>,
    #[serde(rename = "albumId", default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
}

impl TrackLinks {
    pub fn from_track(t: &Track) -> Self {
        Self {
            artist_id: t.artist_id.clone(),
            artist_ids: t.artist_ids.clone(),
            artists: t.artists.clone(),
            album_id: t.album_id.clone(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.artist_id.is_none() && self.artist_ids.is_none() && self.album_id.is_none()
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct FusedTrack {
    pub id: Option<String>,
    pub t: String,
    pub a: String,
    pub d: String,
    pub album: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u32>,
    #[serde(rename = "coverUrl")]
    pub cover_url: Option<String>,
    #[serde(rename = "audioUrl")]
    pub audio_url: Option<String>,
    #[serde(rename = "canonicalArtist")]
    pub canonical_artist: String,
    #[serde(rename = "canonicalTitle")]
    pub canonical_title: String,
    #[serde(rename = "artistConfidence")]
    pub artist_confidence: f32,
    #[serde(rename = "confidenceScore")]
    pub confidence_score: f32,
    pub confidence: Option<String>,
    #[serde(rename = "artistSource")]
    pub artist_source: Option<String>,
    #[serde(rename = "sourcePlatform")]
    pub source_platform: Option<String>,
    #[serde(rename = "sourceStreams", default)]
    pub source_streams: Vec<SearchStreamOption>,
    pub popularity: Option<u32>,
    #[serde(rename = "relevanceScore", default)]
    pub relevance_score: f32,
    #[serde(default)]
    pub lyrics: Option<String>,
    #[serde(flatten, default)]
    pub links: TrackLinks,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct SearchArtist {
    pub id: Option<String>,
    pub name: String,
    pub image: String,
    pub listeners: Option<String>,
    pub followers: Option<u64>,
    pub popularity: Option<u32>,
    #[serde(default)]
    pub score: f32,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct SearchAlbum {
    pub id: String,
    pub name: String,
    pub artist: String,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
    #[serde(rename = "releaseYear")]
    pub release_year: Option<String>,
    #[serde(rename = "type")]
    pub release_type: Option<String>,
    #[serde(rename = "trackCount")]
    pub track_count: Option<u32>,
    #[serde(default)]
    pub score: f32,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "type", content = "item")]
pub enum TopResultEntity {
    #[serde(rename = "artist")]
    Artist(SearchArtist),
    #[serde(rename = "album")]
    Album(SearchAlbum),
    #[serde(rename = "track")]
    Track(FusedTrack),
    #[serde(rename = "playlist")]
    Playlist(SpotifyPlaylistResult),
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FuzzyCorrection {
    #[serde(rename = "originalQuery")]
    pub original_query: String,
    #[serde(rename = "correctedQuery")]
    pub corrected_query: String,
    pub similarity: f32,
    pub confidence: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct UnifiedSearchSectionedResponse {
    pub query: String,
    #[serde(rename = "normalizedQuery")]
    pub normalized_query: String,
    #[serde(rename = "topResult")]
    pub top_result: Option<TopResultEntity>,
    pub artists: Vec<SearchArtist>,
    pub tracks: Vec<FusedTrack>,
    pub albums: Vec<SearchAlbum>,
    #[serde(rename = "didYouMean")]
    pub did_you_mean: Option<FuzzyCorrection>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct PodcastEpisode {
    pub id: String,
    pub title: String,
    pub author: String,
    pub description: Option<String>,
    #[serde(rename = "durationSec")]
    pub duration_sec: Option<u32>,
    #[serde(rename = "durationStr")]
    pub duration_str: String,
    #[serde(rename = "coverUrl")]
    pub cover_url: Option<String>,
    #[serde(rename = "audioUrl")]
    pub audio_url: Option<String>,
    #[serde(rename = "publishedDate")]
    pub published_date: Option<String>,
    #[serde(rename = "showTitle")]
    pub show_title: Option<String>,
    #[serde(rename = "showId")]
    pub show_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct PodcastShow {
    pub id: String,
    pub title: String,
    pub author: String,
    pub description: Option<String>,
    #[serde(rename = "coverUrl")]
    pub cover_url: String,
    #[serde(rename = "episodeCount")]
    pub episode_count: Option<u32>,
    pub episodes: Vec<PodcastEpisode>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct PodcastCategory {
    pub id: String,
    pub title: String,
    pub shows: Vec<PodcastShow>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct PodcastsHomeData {
    #[serde(rename = "featuredShows")]
    pub featured_shows: Vec<PodcastShow>,
    #[serde(rename = "topEpisodes")]
    pub top_episodes: Vec<PodcastEpisode>,
    pub categories: Vec<PodcastCategory>,
}

#[cfg(test)]
mod stream_source_key_tests {
    use super::StreamSource::{self, *};

    const ALL: [StreamSource; 13] = [
        RustyPipe, Fork, Progressive, SubsonicServer, YtDlpDirect, YtDlpSearch, HiFi, Cache,
        SoundCloud, Spotify, Bandcamp, Local, Other,
    ];

    #[test]
    fn from_key_reads_back_every_key() {
        for s in ALL {
            assert_eq!(StreamSource::from_key(s.key()), s, "{}", s.key());
        }
        assert_eq!(StreamSource::from_key("nonsense"), Other);
    }

    // The cache fast path had its own key→label table that missed fork,
    // progressive and subsonic, so those cached streams showed no badge.
    #[test]
    fn cached_fork_and_progressive_rows_get_a_quality_label() {
        assert_eq!(StreamSource::from_key("fork").quality_label(), "AAC \u{b7} ~128kbps");
        assert_eq!(StreamSource::from_key("progressive").quality_label(), "AAC \u{b7} ~128kbps");
        assert_eq!(StreamSource::from_key("subsonic").quality_label(), "Subsonic \u{b7} Streaming");
        assert_eq!(StreamSource::from_key("hifi").quality_label(), "FLAC \u{b7} Lossless");
    }
}
