use crate::models::Track;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use std::path::Path;
use walkdir::WalkDir;

/// Folder cover files probed when a file carries no embedded picture.
/// Sonora `local/wire.rs` COVER_NAMES, plus `front.*` (Sonora ARTIST_NAMES).
const COVER_NAMES: &[&str] = &[
    "cover.jpg",
    "cover.jpeg",
    "cover.png",
    "cover.webp",
    "folder.jpg",
    "folder.jpeg",
    "folder.png",
    "folder.webp",
    "front.jpg",
    "front.jpeg",
    "front.png",
    "front.webp",
];

pub struct LocalScanner;

impl LocalScanner {
    /// Scans `dir_path` for playable audio, reading tags via lofty.
    /// `cover_cache_dir` is where embedded pictures are written (e.g.
    /// `<app_data>/local-covers`); when `None`, only folder covers are used.
    /// Mirrors Sonora `local/wire.rs::track_from_file` (tag cascade + cover:
    /// embedded picture -> nearby cover file) and adds `mtime` for the
    /// incremental re-scan (Sonora `local/index.rs` Known.mtime).
    pub fn scan_directory(dir_path: &str, cover_cache_dir: Option<&Path>) -> Vec<Track> {
        let mut tracks = Vec::new();
        let supported_exts = [
            "mp3", "flac", "m4a", "wav", "ogg", "aac", "opus", "webm", "mp4",
        ];

        for entry in WalkDir::new(dir_path).into_iter().filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                    let ext_lc = ext.to_lowercase();
                    if supported_exts.contains(&ext_lc.as_str()) {
                        if let Some(track) = Self::parse_audio_file(path, cover_cache_dir) {
                            tracks.push(track);
                        }
                    }
                }
            }
        }

        tracks
    }

    fn parse_audio_file(path: &Path, cover_cache_dir: Option<&Path>) -> Option<Track> {
        let tagged_file = Probe::open(path).ok()?.read().ok()?;
        let tag = tagged_file
            .primary_tag()
            .or_else(|| tagged_file.first_tag())?;

        let title = tag.title().map(|s| s.to_string()).unwrap_or_else(|| {
            path.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "Unknown Track".to_string())
        });

        let artist = tag
            .artist()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "Unknown Artist".to_string());

        let album = tag.album().map(|s| s.to_string());

        // ── Sonora metadata cascade (lofty tag first, filename fallback) ──
        // album_artist is the real album grouping key (ALBUMARTIST/TPE2).
        let album_artist = clean(tag.get_string(&ItemKey::AlbumArtist));
        let genre = tag.genre().map(|s| s.to_string());
        let composer = clean(tag.get_string(&ItemKey::Composer));
        let year = tag.year();
        let track_no = tag.track();
        let disc_no = tag.disk();
        let track_total = tag.track_total();
        let disc_total = tag.disk_total();
        let publisher = clean(tag.get_string(&ItemKey::Publisher))
            .or_else(|| clean(tag.get_string(&ItemKey::Label)))
            .or_else(|| clean(tag.get_string(&ItemKey::CatalogNumber)));
        let isrc = clean(tag.get_string(&ItemKey::Isrc));
        let comment = tag
            .comment()
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        // ReplayGain values look like "-8.54 dB" / "0.980133" — keep the number.
        // Album gain/peak are the fallback when track values are absent.
        let replaygain_track_gain = float_prefix(tag.get_string(&ItemKey::ReplayGainTrackGain));
        let replaygain_track_peak = float_prefix(tag.get_string(&ItemKey::ReplayGainTrackPeak));
        let replaygain_album_gain = float_prefix(tag.get_string(&ItemKey::ReplayGainAlbumGain));
        let replaygain_album_peak = float_prefix(tag.get_string(&ItemKey::ReplayGainAlbumPeak));
        // Embedded unsynchronized lyrics (ID3 USLT / Vorbis LYRICS) else
        // adjacent `.lrc` sidecar (Sonora `local/lyrics.rs` parity).
        let embedded_lyrics = tag
            .get_string(&ItemKey::Lyrics)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| sidecar_lrc(path));

        let duration_sec = tagged_file.properties().duration().as_secs();
        let mins = duration_sec / 60;
        let secs = duration_sec % 60;
        let duration_str = format!("{}:{:02}", mins, secs);

        // Build a valid file:// URI for every OS: forward slashes, and a third
        // slash before the drive letter on Windows (file:///C:/... vs file:///home/...).
        let path_str = path.to_string_lossy().replace('\\', "/");
        let file_url = if path_str.starts_with('/') {
            format!("file://{}", path_str)
        } else {
            format!("file:///{}", path_str)
        };
        let date_added = std::fs::metadata(path)
            .and_then(|m| m.modified().or_else(|_| m.created()))
            .ok()
            .and_then(|t| {
                let dur = t.duration_since(std::time::SystemTime::UNIX_EPOCH).ok()?;
                Some(format!("{}", dur.as_millis()))
            });

        // ── Cover art (Sonora local/README §4): embedded picture first, then
        // a cover-like file in the same folder. Embedded pictures are written
        // to the cover cache dir so <img src=file://...> can load them.
        let cover_url = tag
            .pictures()
            .iter()
            .find(|p| p.pic_type() == PictureType::CoverFront)
            .or_else(|| tag.pictures().first())
            .and_then(|pic| cache_picture(pic, cover_cache_dir))
            .or_else(|| folder_cover(path.parent().unwrap_or(path)));

        Some(Track {
            id: Some(path.to_string_lossy().to_string()),
            t: title,
            a: artist,
            d: duration_str,
            album,
            duration_sec: Some(duration_sec as u32),
            cover_url,
            audio_url: Some(file_url),
            date_added,
            album_artist,
            track_no,
            disc_no,
            year,
            genre,
            composer,
            replaygain_track_gain,
            replaygain_track_peak,
            replaygain_album_gain,
            replaygain_album_peak,
            mtime: modified_at(path),
            file_size: file_size(path),
            track_total,
            disc_total,
            publisher,
            isrc,
            comment,
            embedded_lyrics,
            ..Default::default()
        })
    }
}

/// Adjacent `.lrc`/`.LRC` sidecar contents (BOM-trimmed), Sonora
/// `local/lyrics.rs` parity. Returns `None` when no sidecar exists.
fn sidecar_lrc(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_string_lossy();
    let dir = path.parent()?;
    for ext in ["lrc", "LRC"] {
        let candidate = dir.join(format!("{stem}.{ext}"));
        if let Ok(raw) = std::fs::read(&candidate) {
            let text = String::from_utf8_lossy(&raw);
            let trimmed = text.trim_start_matches('\u{FEFF}').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// File size in bytes — with mtime, the incremental skip key.
fn file_size(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len())
}

/// When a file last changed, in whole seconds since the epoch — the mtime an
/// incremental scan compares to skip unchanged files (Sonora `wire::modified_at`).
fn modified_at(path: &Path) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    match modified.duration_since(std::time::UNIX_EPOCH) {
        Ok(since) => i64::try_from(since.as_secs()).ok(),
        Err(before) => i64::try_from(before.duration().as_secs())
            .ok()
            .map(|seconds| -seconds),
    }
}

/// Writes an embedded picture to `<cache_dir>/local-covers/<hash>.<ext>` and
/// returns its file:// URI (Sonora `wire.rs::cache_picture`). Best-effort:
/// a missing cache dir or failing write degrades to the folder-cover probe.
fn cache_picture(picture: &lofty::picture::Picture, cache_dir: Option<&Path>) -> Option<String> {
    let cache_dir = cache_dir?;
    let data = picture.data();
    if data.is_empty() {
        return None;
    }
    let extension = match picture.mime_type() {
        Some(MimeType::Png) => "png",
        Some(MimeType::Gif) => "gif",
        Some(MimeType::Bmp) => "bmp",
        Some(MimeType::Tiff) => "tiff",
        Some(MimeType::Unknown(m)) if m.contains("png") => "png",
        _ => "jpg",
    };

    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    data.hash(&mut hasher);
    let hash = hasher.finish();

    let dir = cache_dir.join("local-covers");
    std::fs::create_dir_all(&dir).ok()?;
    let dest = dir.join(format!("{hash:016x}.{extension}"));
    if !dest.exists() {
        std::fs::write(&dest, data).ok()?;
    }
    Some(file_url(&dest))
}

/// A cover-like file (`cover.*`, `folder.*`, `front.*`) beside an audio file,
/// as a file:// URI. Sonora `wire.rs::folder_cover`.
fn folder_cover(dir: &Path) -> Option<String> {
    COVER_NAMES
        .iter()
        .map(|name| dir.join(name))
        .find(|candidate| candidate.is_file())
        .map(|candidate| file_url(&candidate))
}

fn file_url(path: &Path) -> String {
    let path_str = path.to_string_lossy().replace('\\', "/");
    if path_str.starts_with('/') {
        format!("file://{}", path_str)
    } else {
        format!("file:///{}", path_str)
    }
}

fn clean(value: Option<&str>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

/// Parses the leading float of a ReplayGain string ("-8.54 dB" → -8.54).
fn float_prefix(value: Option<&str>) -> Option<f32> {
    let s = value?.trim();
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')))
        .unwrap_or(s.len());
    s[..end].parse::<f32>().ok().filter(|f| f.is_finite())
}
