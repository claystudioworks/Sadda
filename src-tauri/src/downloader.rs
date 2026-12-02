use id3::TagLike;
use lofty::tag::TagExt;
use log::{info, warn};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Emitter;
use tokio::io::AsyncWriteExt;

use crate::db::DatabaseManager;
use crate::models::{AlbumPageData, ResolvedTrack, Track};
use crate::sourced_track::SourcedTrackEngine;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DownloadProgressPayload {
    #[serde(rename = "trackId")]
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub progress: f64,  // 0.0 to 100.0
    pub status: String, // "starting", "downloading", "tagging", "completed", "error"
    #[serde(rename = "filePath")]
    pub file_path: Option<String>,
    pub error: Option<String>,
}

pub struct DownloaderEngine;

impl DownloaderEngine {
    /// Sanitizes file and directory names for Windows / Unix filesystems.
    ///
    /// The result is always a single, valid path component: no separators,
    /// no control characters, no trailing dots or spaces (Windows strips
    /// them, so the folder we create and the path we later write to could
    /// differ), never `.` or `..` (an artist or album called `..` used to
    /// resolve outside the download folder), and never a reserved Windows
    /// device name such as `CON` or `NUL`.
    pub fn sanitize_filename(name: &str) -> String {
        let invalid_chars = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
        let clean: String = name
            .chars()
            .map(|c| {
                if invalid_chars.contains(&c) || c.is_control() {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let clean = clean.trim().trim_end_matches(['.', ' ']).to_string();
        if clean.is_empty() || clean.chars().all(|c| c == '.') {
            return "Unknown".to_string();
        }
        let stem = clean
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        let is_device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.ends_with(|c: char| c.is_ascii_digit()));
        if is_device {
            format!("_{clean}")
        } else {
            clean
        }
    }

    /// Resolves the default Music directory on the system
    pub fn get_default_download_dir() -> PathBuf {
        // USERPROFILE exists on Windows; HOME on macOS/Linux. Fall back to cwd.
        let mut path = PathBuf::from(
            std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_else(|_| ".".to_string()),
        );
        path.push("Music");
        path.push("Sadda");
        path
    }

    /// Downloads a single track and embeds metadata tags + cover artwork
    pub async fn download_single_track(
        app_handle: &tauri::AppHandle,
        client: &Client,
        db: Option<&DatabaseManager>,
        app_dir: &Path,
        track: &Track,
        album_name_override: Option<&str>,
        track_number: Option<u32>,
        target_dir: Option<PathBuf>,
    ) -> Result<String, String> {
        let track_id = track
            .id
            .clone()
            .unwrap_or_else(|| format!("{}_{}", track.t, track.a));
        let title = track.t.clone();
        let artist = track.a.clone();
        let album = album_name_override.or(track.album.as_deref());

        // Emit starting progress
        let _ = app_handle.emit(
            "download_progress",
            DownloadProgressPayload {
                track_id: track_id.clone(),
                title: title.clone(),
                artist: artist.clone(),
                progress: 5.0,
                status: "starting".to_string(),
                file_path: None,
                error: None,
            },
        );

        // 1. Resolve Audio Stream
        let resolved_track: ResolvedTrack = if let Some(ref tid) = track.id {
            if tid.starts_with("yt_") {
                // Video ids can contain `_`: never split the track id on it.
                let vid = crate::sourced_track::video_id_from_yt_track_id(tid)
                    .unwrap_or_else(|| tid.trim_start_matches("yt_"));
                SourcedTrackEngine::resolve_by_video_id(
                    db,
                    app_dir,
                    vid,
                    &title,
                    &artist,
                    track.id.as_deref(),
                )
                .await
                .ok_or_else(|| format!("Failed to resolve audio stream for video ID: {}", vid))?
            } else {
                SourcedTrackEngine::resolve_audio_stream(
                    client,
                    db,
                    app_dir,
                    &title,
                    &artist,
                    album,
                    track.duration_sec,
                    track.id.as_deref(),
                )
                .await
                .ok_or_else(|| {
                    format!(
                        "Failed to resolve audio stream for '{}' by '{}'",
                        title, artist
                    )
                })?
            }
        } else {
            SourcedTrackEngine::resolve_audio_stream(
                client,
                db,
                app_dir,
                &title,
                &artist,
                album,
                track.duration_sec,
                None,
            )
            .await
            .ok_or_else(|| {
                format!(
                    "Failed to resolve audio stream for '{}' by '{}'",
                    title, artist
                )
            })?
        };

        // 2. Prepare Destination File Path
        let base_dir = target_dir.unwrap_or_else(Self::get_default_download_dir);
        let artist_clean = Self::sanitize_filename(&artist);
        let album_clean = Self::sanitize_filename(album.unwrap_or("Singles"));
        let title_clean = Self::sanitize_filename(&title);

        let dest_folder = base_dir.join(&artist_clean).join(&album_clean);
        tokio::fs::create_dir_all(&dest_folder).await.map_err(|e| {
            format!(
                "Failed to create destination folder {:?}: {}",
                dest_folder, e
            )
        })?;

        let file_prefix = if let Some(num) = track_number {
            format!("{:02} - ", num)
        } else {
            String::new()
        };

        // Determine extension (MP3 or M4A)
        let ext = if resolved_track.stream_url.contains("mime=audio%2Fmp4")
            || resolved_track.stream_url.contains(".m4a")
        {
            "m4a"
        } else if resolved_track.stream_url.contains(".mp3") {
            "mp3"
        } else {
            "mp3"
        };

        let file_name = format!("{}{}.{}", file_prefix, title_clean, ext);
        let dest_file_path = dest_folder.join(&file_name);

        info!(
            "[Downloader] Downloading '{}' to {:?}",
            title, dest_file_path
        );

        let _ = app_handle.emit(
            "download_progress",
            DownloadProgressPayload {
                track_id: track_id.clone(),
                title: title.clone(),
                artist: artist.clone(),
                progress: 15.0,
                status: "downloading".to_string(),
                file_path: Some(dest_file_path.to_string_lossy().to_string()),
                error: None,
            },
        );

        // 3. Download Stream Chunks. A track already in the progressive
        // stream cache resolves to a local file path: copy it instead.
        let stream_is_remote = resolved_track.stream_url.starts_with("http://")
            || resolved_track.stream_url.starts_with("https://");
        if !stream_is_remote {
            tokio::fs::copy(&resolved_track.stream_url, &dest_file_path)
                .await
                .map_err(|e| format!("Failed to copy cached stream file: {}", e))?;
        } else {
            let mut request_builder = client.get(&resolved_track.stream_url);
            for (k, v) in &resolved_track.headers {
                request_builder = request_builder.header(k, v);
            }

            let mut res = request_builder
                .send()
                .await
                .map_err(|e| format!("Failed to fetch stream URL: {}", e))?;

            if !res.status().is_success() {
                return Err(format!("Stream download HTTP status: {}", res.status()));
            }

            let total_size = res.content_length().unwrap_or(0);
            let mut downloaded: u64 = 0;

            let mut file = tokio::fs::File::create(&dest_file_path)
                .await
                .map_err(|e| format!("Failed to create destination file: {}", e))?;

            while let Some(chunk) = res
                .chunk()
                .await
                .map_err(|e| format!("Error downloading chunk: {}", e))?
            {
                downloaded += chunk.len() as u64;
                file.write_all(&chunk)
                    .await
                    .map_err(|e| format!("Failed writing chunk to file: {}", e))?;

                if total_size > 0 {
                    let progress_percent = 15.0 + (downloaded as f64 / total_size as f64) * 70.0;
                    let _ = app_handle.emit(
                        "download_progress",
                        DownloadProgressPayload {
                            track_id: track_id.clone(),
                            title: title.clone(),
                            artist: artist.clone(),
                            progress: progress_percent.min(85.0),
                            status: "downloading".to_string(),
                            file_path: Some(dest_file_path.to_string_lossy().to_string()),
                            error: None,
                        },
                    );
                }
            }

            file.flush()
                .await
                .map_err(|e| format!("Failed to flush file: {}", e))?;
            drop(file);
        }

        // 4. Download Cover Artwork for ID3 / MP4 Tagging
        let _ = app_handle.emit(
            "download_progress",
            DownloadProgressPayload {
                track_id: track_id.clone(),
                title: title.clone(),
                artist: artist.clone(),
                progress: 88.0,
                status: "tagging".to_string(),
                file_path: Some(dest_file_path.to_string_lossy().to_string()),
                error: None,
            },
        );

        let cover_url = track
            .cover_url
            .as_deref()
            .or(resolved_track.thumbnail.as_deref());
        let mut cover_bytes: Option<Vec<u8>> = None;

        if let Some(curl) = cover_url {
            if let Ok(c_res) = client.get(curl).send().await {
                if c_res.status().is_success() {
                    if let Ok(bytes) = c_res.bytes().await {
                        cover_bytes = Some(bytes.to_vec());
                    }
                }
            }
        }

        // 5. Write Tags using Lofty / ID3
        Self::apply_metadata_tags(
            &dest_file_path,
            &title,
            &artist,
            album,
            track_number,
            cover_bytes,
        );

        let final_path_str = dest_file_path.to_string_lossy().to_string();
        info!(
            "[Downloader] Download & Tagging complete: {}",
            final_path_str
        );

        let _ = app_handle.emit(
            "download_progress",
            DownloadProgressPayload {
                track_id: track_id.clone(),
                title: title.clone(),
                artist: artist.clone(),
                progress: 100.0,
                status: "completed".to_string(),
                file_path: Some(final_path_str.clone()),
                error: None,
            },
        );

        Ok(final_path_str)
    }

    /// Writes ID3 / MP4 metadata tags & embeds artwork
    fn apply_metadata_tags(
        path: &Path,
        title: &str,
        artist: &str,
        album: Option<&str>,
        track_number: Option<u32>,
        cover_data: Option<Vec<u8>>,
    ) {
        // 1. Try ID3 tagging (for MP3 files)
        let mut id3_tag = id3::Tag::new();
        id3_tag.set_title(title);
        id3_tag.set_artist(artist);
        if let Some(alb) = album {
            id3_tag.set_album(alb);
        }
        if let Some(num) = track_number {
            id3_tag.set_track(num);
        }
        if let Some(ref cover) = cover_data {
            id3_tag.add_frame(id3::frame::Picture {
                mime_type: "image/jpeg".to_string(),
                picture_type: id3::frame::PictureType::CoverFront,
                description: "Front Cover".to_string(),
                data: cover.clone(),
            });
        }
        let _ = id3_tag.write_to_path(path, id3::Version::Id3v24);

        // 2. Try Lofty tagging (for M4A / FLAC / MP3 multi-container support)
        if let Ok(mut tagged_file) = lofty::probe::Probe::open(path).and_then(|p| p.read()) {
            use lofty::file::TaggedFileExt;
            use lofty::tag::Accessor;

            let tag = match tagged_file.primary_tag_mut() {
                Some(primary_tag) => primary_tag,
                None => {
                    if let Some(first_tag) = tagged_file.first_tag_mut() {
                        first_tag
                    } else {
                        let tag_type = tagged_file.primary_tag_type();
                        tagged_file.insert_tag(lofty::tag::Tag::new(tag_type));
                        tagged_file.primary_tag_mut().unwrap()
                    }
                }
            };

            tag.set_title(title.to_string());
            tag.set_artist(artist.to_string());
            if let Some(alb) = album {
                tag.set_album(alb.to_string());
            }
            if let Some(num) = track_number {
                tag.set_track(num);
            }
            if let Some(cover) = cover_data {
                let pic = lofty::picture::Picture::new_unchecked(
                    lofty::picture::PictureType::CoverFront,
                    Some(lofty::picture::MimeType::Jpeg),
                    None,
                    cover,
                );
                tag.push_picture(pic);
            }

            let _ = tag.save_to_path(path, lofty::config::WriteOptions::default());
        }
    }

    /// Downloads an entire album sequentially with track numbers and embedded tags
    pub async fn download_album(
        app_handle: &tauri::AppHandle,
        client: &Client,
        db: Option<&DatabaseManager>,
        app_dir: &Path,
        album_data: &AlbumPageData,
        target_dir: Option<PathBuf>,
    ) -> Result<Vec<String>, String> {
        let mut downloaded_files = Vec::new();
        let total_tracks = album_data.tracks.len();

        info!(
            "[Downloader] Starting full album download: '{}' by '{}' ({} tracks)",
            album_data.name, album_data.artist, total_tracks
        );

        for (idx, tr) in album_data.tracks.iter().enumerate() {
            let track_num = (idx + 1) as u32;
            let mut track_with_cover = tr.clone();
            if track_with_cover.cover_url.is_none() {
                track_with_cover.cover_url = Some(album_data.cover_url.clone());
            }

            match Self::download_single_track(
                app_handle,
                client,
                db,
                app_dir,
                &track_with_cover,
                Some(&album_data.name),
                Some(track_num),
                target_dir.clone(),
            )
            .await
            {
                Ok(path) => {
                    downloaded_files.push(path);
                }
                Err(err) => {
                    warn!(
                        "[Downloader] Failed to download track #{}: {}: {}",
                        track_num, tr.t, err
                    );
                }
            }
        }

        if downloaded_files.is_empty() {
            Err("No tracks could be downloaded from this album".to_string())
        } else {
            Ok(downloaded_files)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::DownloaderEngine;

    #[test]
    fn sanitize_filename_keeps_ordinary_names() {
        assert_eq!(DownloaderEngine::sanitize_filename("Adele"), "Adele");
        assert_eq!(DownloaderEngine::sanitize_filename("Vol. 2"), "Vol. 2");
        assert_eq!(DownloaderEngine::sanitize_filename("فيروز"), "فيروز");
        assert_eq!(DownloaderEngine::sanitize_filename("Concerto"), "Concerto");
    }

    #[test]
    fn sanitize_filename_replaces_separators_and_control_chars() {
        assert_eq!(DownloaderEngine::sanitize_filename("AC/DC"), "AC_DC");
        assert_eq!(DownloaderEngine::sanitize_filename("a\\b:c"), "a_b_c");
        assert_eq!(
            DownloaderEngine::sanitize_filename("line\nbreak"),
            "line_break"
        );
    }

    #[test]
    fn sanitize_filename_never_yields_dot_components() {
        assert_eq!(DownloaderEngine::sanitize_filename(".."), "Unknown");
        assert_eq!(DownloaderEngine::sanitize_filename("."), "Unknown");
        assert_eq!(DownloaderEngine::sanitize_filename("   "), "Unknown");
        assert_eq!(
            DownloaderEngine::sanitize_filename("Greatest Hits..."),
            "Greatest Hits"
        );
    }

    #[test]
    fn sanitize_filename_escapes_windows_device_names() {
        assert_eq!(DownloaderEngine::sanitize_filename("CON"), "_CON");
        assert_eq!(DownloaderEngine::sanitize_filename("nul.mp3"), "_nul.mp3");
        assert_eq!(DownloaderEngine::sanitize_filename("COM1"), "_COM1");
        assert_eq!(DownloaderEngine::sanitize_filename("COMA"), "COMA");
    }
}
