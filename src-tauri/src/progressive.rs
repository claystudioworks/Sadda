//! Progressive file cache — Sonora-port P4b (Tauri adaptation).
//!
//! Sonora `music/src/stream.rs` semantics adapted to a webview player:
//! instead of decoding in-process from a `Stream<B>`/`Reader` with 256 KiB
//! preroll, we download the upstream audio to a temp file in the background
//! while playback starts immediately from the upstream URL. The next play of
//! the same video hits the file (0-request, no probe) via `cached_file()`.
//!
//! Budgets mirror Sonora: `PREROLL = 256 KiB` (file is servable after this
//! many bytes), `CEILING = 256 MiB`, per-chunk timeout 20s.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use log::{debug, warn};

pub const PREROLL_BYTES: u64 = 256 * 1024;
pub const CEILING_BYTES: u64 = 256 * 1024 * 1024;

static PREFETCH_SEEN: LazyLock<tokio::sync::Mutex<std::collections::HashSet<String>>> =
    LazyLock::new(|| tokio::sync::Mutex::new(std::collections::HashSet::new()));

fn cache_dir(app_dir: &Path) -> PathBuf {
    app_dir.join("stream_cache")
}

fn file_for(app_dir: &Path, video_id: &str) -> PathBuf {
    let safe: String = video_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    cache_dir(app_dir).join(format!("{safe}.m4a"))
}

/// File URL hit (completed download only — `.part` files are in-flight).
pub fn cached_file(app_dir: &Path, video_id: &str) -> Option<PathBuf> {
    let p = file_for(app_dir, video_id);
    match std::fs::metadata(&p) {
        Ok(m) if m.len() >= PREROLL_BYTES => Some(p),
        _ => None,
    }
}

/// Delete a cached file the player could not play (truncated, corrupt or
/// a container the webview cannot decode). `cached_file()` serves files
/// with no probe, so without this a bad file played (and failed) on every
/// future play of that video. Also forgets the id in `PREFETCH_SEEN` so a
/// later resolve may download a good copy. Returns whether a file was
/// removed.
pub async fn evict(app_dir: &Path, video_id: &str) -> bool {
    let p = file_for(app_dir, video_id);
    let removed = std::fs::remove_file(&p).is_ok();
    if removed {
        warn!(
            "[progressive] evicted unplayable cache file for {}",
            video_id
        );
    }
    PREFETCH_SEEN.lock().await.remove(video_id);
    removed
}

/// MIME type for a cached file, from its first bytes. Files are always
/// named `.m4a`, but the yt-dlp format order prefers itag 251 (Opus in
/// WebM), so a fixed `audio/mp4` mislabelled most of them. Chromium
/// usually sniffs past a wrong type; WebKitGTK/GStreamer is stricter.
pub fn sniff_audio_mime(head: &[u8]) -> &'static str {
    if head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        "audio/webm"
    } else if head.starts_with(b"OggS") {
        "audio/ogg"
    } else if head.starts_with(b"fLaC") {
        "audio/flac"
    } else if head.starts_with(b"ID3") || head.starts_with(&[0xFF, 0xFB]) {
        "audio/mpeg"
    } else {
        "audio/mp4"
    }
}

/// Whether a finished `.part` download may be renamed to the final cache
/// file. `cached_file()` serves promoted files with no probe and no network,
/// so an incomplete transfer must never be promoted here. `ended_cleanly` is
/// true when the loop ended by server EOF or the size cap — false when it
/// stalled (read/write timeout), which means the file is truncated.
fn download_is_complete(written: u64, ended_cleanly: bool) -> bool {
    ended_cleanly && written >= PREROLL_BYTES
}

/// Spawn background download; returns immediately (never blocks playback).
/// Dedupes per video_id per process. Writes to `.part` then renames.
/// A failed attempt is made retriable: the id is dropped from PREFETCH_SEEN
/// so the next resolve (which carries a fresh URL) can prefetch again.
pub fn prefetch(
    app_dir: PathBuf,
    video_id: String,
    url: String,
    headers: std::collections::HashMap<String, String>,
) {
    tauri::async_runtime::spawn(async move {
        {
            let mut seen = PREFETCH_SEEN.lock().await;
            if !seen.insert(video_id.clone()) {
                return;
            }
        }
        let succeeded = run_prefetch(&app_dir, &video_id, &url, &headers).await;
        if !succeeded {
            PREFETCH_SEEN.lock().await.remove(&video_id);
        }
    });
}

/// One prefetch attempt. `false` = nothing usable was cached (HTTP error,
/// network error, stalled transfer), so the caller should re-enable the
/// video for future prefetches.
async fn run_prefetch(
    app_dir: &Path,
    video_id: &str,
    url: &str,
    headers: &std::collections::HashMap<String, String>,
) -> bool {
    let dir = cache_dir(app_dir);
    let _ = std::fs::create_dir_all(&dir);
    let dest = file_for(app_dir, video_id);
    if let Ok(m) = std::fs::metadata(&dest) {
        if m.len() >= PREROLL_BYTES {
            return true; // already cached — nothing to do
        }
    }
    let part = dest.with_extension("m4a.part");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(4)
        .tcp_nodelay(true)
        .build()
        .unwrap_or_default();
    let mut req = client
        .get(url)
        .header("Accept", "*/*")
        .header("Referer", "https://music.youtube.com/")
        .header("Origin", "https://music.youtube.com");
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let mut resp = match req.send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            warn!("[progressive] prefetch {} → HTTP {}", video_id, r.status());
            return false;
        }
        Err(e) => {
            warn!("[progressive] prefetch {} network error: {e}", video_id);
            return false;
        }
    };
    let mut file = match tokio::fs::File::create(&part).await {
        Ok(f) => f,
        Err(e) => {
            warn!("[progressive] cannot create {}: {e}", part.display());
            return false;
        }
    };
    use tokio::io::AsyncWriteExt;
    let mut written: u64 = 0;
    // Clean end = server EOF or the size cap; a stall (read/write
    // timeout) means the transfer never finished and the `.part` must
    // not be promoted — the truncated file would be served forever.
    let mut ended_cleanly = false;
    loop {
        if written >= CEILING_BYTES {
            ended_cleanly = true;
            break;
        }
        let chunk = match tokio::time::timeout(Duration::from_secs(20), resp.chunk()).await {
            Ok(Ok(Some(c))) => c,
            Ok(Ok(None)) => {
                ended_cleanly = true;
                break;
            }
            _ => {
                warn!(
                    "[progressive] prefetch {} stalled at {written} bytes",
                    video_id
                );
                break;
            }
        };
        if tokio::time::timeout(Duration::from_secs(20), file.write_all(&chunk))
            .await
            .is_err()
        {
            warn!("[progressive] prefetch {} write timeout", video_id);
            break;
        }
        written += chunk.len() as u64;
    }
    drop(file);
    if download_is_complete(written, ended_cleanly) {
        let _ = std::fs::rename(&part, &dest);
        debug!("[progressive] cached {} ({} bytes)", video_id, written);
        true
    } else {
        let _ = std::fs::remove_file(&part);
        if !ended_cleanly && written >= PREROLL_BYTES {
            debug!(
                "[progressive] dropped stalled partial {} ({} bytes)",
                video_id, written
            );
        }
        false
    }
}

/// Best-effort prune: keep newest ~500 files, drop `.part` older than 1h.
pub fn prune(app_dir: &Path) {
    let dir = cache_dir(app_dir);
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if path.extension().and_then(|e| e.to_str()) == Some("part") {
            if let Ok(mtime) = meta.modified() {
                if mtime.elapsed().map(|e| e.as_secs() > 3600).unwrap_or(false) {
                    let _ = std::fs::remove_file(&path);
                }
            }
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("m4a") {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        files.push((mtime, path, meta.len()));
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path, _) in files.into_iter().skip(500) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stalled transfer (read/write timeout) never finished: promoting the
    /// `.part` would cache a truncated track that `cached_file()` then serves
    /// on every future play — no probe, no re-download.
    #[test]
    fn a_stalled_download_is_not_complete() {
        assert!(!download_is_complete(PREROLL_BYTES + 1, false));
    }

    #[test]
    fn a_clean_eof_download_is_complete() {
        assert!(download_is_complete(PREROLL_BYTES + 1, true));
    }

    #[test]
    fn a_short_clean_download_is_not_complete() {
        assert!(!download_is_complete(PREROLL_BYTES - 1, true));
    }

    #[tokio::test]
    async fn a_failed_prefetch_does_not_block_the_video_for_the_process() {
        // Port 1 on loopback: connection refused immediately, no external
        // network needed. A prefetch that fails must be retriable later in
        // the same process (the next resolve brings a fresh URL); leaving
        // the id in PREFETCH_SEEN used to disable prefetch for that video
        // until the app restarted.
        let dir = std::env::temp_dir().join("sadda_prefetch_retry_test");
        let vid = format!("retry-test-{}", std::process::id());
        prefetch(
            dir,
            vid.clone(),
            "http://127.0.0.1:1/nothing".to_string(),
            Default::default(),
        );
        let mut removed = false;
        for _ in 0..100 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let seen = PREFETCH_SEEN.lock().await;
            if !seen.contains(&vid) {
                removed = true;
                break;
            }
        }
        assert!(
            removed,
            "a failed prefetch must not stay in PREFETCH_SEEN for the whole process"
        );
    }

    // Failure class: cache corruption. A cached file the player rejected
    // must be gone afterwards, so the next resolve goes to the network.
    #[tokio::test]
    async fn evict_removes_an_unplayable_cached_file() {
        let dir = std::env::temp_dir().join(format!("sadda_evict_test_{}", std::process::id()));
        let vid = "evict-test-vid";
        std::fs::create_dir_all(cache_dir(&dir)).unwrap();
        std::fs::write(file_for(&dir, vid), vec![0u8; PREROLL_BYTES as usize]).unwrap();
        PREFETCH_SEEN.lock().await.insert(vid.to_string());
        assert!(cached_file(&dir, vid).is_some());

        assert!(evict(&dir, vid).await);
        assert!(cached_file(&dir, vid).is_none());
        assert!(!PREFETCH_SEEN.lock().await.contains(vid));
        // Evicting again is a harmless no-op.
        assert!(!evict(&dir, vid).await);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Failure class: codec / decoder. The proxy labels cached files by
    // content, not by the `.m4a` name.
    #[test]
    fn sniff_audio_mime_reads_the_container() {
        assert_eq!(
            sniff_audio_mime(&[0x1A, 0x45, 0xDF, 0xA3, 0x01]),
            "audio/webm"
        );
        assert_eq!(sniff_audio_mime(b"OggS\0"), "audio/ogg");
        assert_eq!(sniff_audio_mime(b"fLaC\0"), "audio/flac");
        assert_eq!(sniff_audio_mime(b"ID3\x04"), "audio/mpeg");
        assert_eq!(sniff_audio_mime(b"\0\0\0\x20ftypdash"), "audio/mp4");
        assert_eq!(sniff_audio_mime(b""), "audio/mp4");
    }
}
