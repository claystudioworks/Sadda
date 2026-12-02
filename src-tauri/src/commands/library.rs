//! Library commands: local scan, downloads, lyrics, play events, recommendation shelves and mixes.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

#[tauri::command]
pub async fn fetch_lyrics(
    title: String,
    artist: String,
    duration_sec: Option<u32>,
    video_id: Option<String>,
) -> Result<LyricsResult, AppError> {
    debug!("[fetch_lyrics] '{}' by '{}'", title, artist);
    // Lyrics for the audio that plays: a music-video id is swapped for the
    // album audio (same memoized decision as playback), and its duration is
    // the one synced lyrics are timed to. The frontend may send a legacy
    // `<vid>_<idx>_<ts>` id; take the real 11-char video id out of it.
    let mut video_id = video_id.and_then(|v| {
        crate::sourced_track::video_id_from_yt_track_id(&format!("yt_{}", v.trim()))
            .map(str::to_string)
    });
    let mut duration_sec = duration_sec;
    if let Some(vid) = video_id.clone() {
        if let Some(c) = crate::sourced_track::song_counterpart(
            &HTTP_CLIENT,
            &vid,
            &title,
            &artist,
            None,
            duration_sec,
        )
        .await
        {
            video_id = Some(c.video_id);
            duration_sec = c.duration_sec.or(duration_sec);
        }
    }
    let result = MetadataService::fetch_lyrics(
        &HTTP_CLIENT,
        &title,
        &artist,
        duration_sec,
        video_id.as_deref(),
    )
    .await;
    let line_count = result
        .synced_lyrics
        .as_ref()
        .map(|l: &Vec<LyricLine>| l.len())
        .unwrap_or(0);
    info!("[fetch_lyrics] '{}' -> {} synced lines", title, line_count);
    Ok(result)
}

#[tauri::command]
pub async fn download_track(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    track: Track,
    album_name: Option<String>,
    track_number: Option<u32>,
    target_dir: Option<String>,
) -> Result<String, AppError> {
    debug!("[download_track] '{}' by '{}'", track.t, track.a);
    let target_path = target_dir.map(std::path::PathBuf::from);
    // Downloads must stay playable from a user-chosen folder.
    if let Some(dir) = &target_path {
        allow_asset_dir(&app, &state.db, dir);
    }
    DownloaderEngine::download_single_track(
        &app,
        &HTTP_CLIENT,
        Some(&state.db),
        &state.app_dir,
        &track,
        album_name.as_deref(),
        track_number,
        target_path,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn download_album(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    album: AlbumPageData,
    target_dir: Option<String>,
) -> Result<Vec<String>, AppError> {
    debug!("[download_album] '{}' by '{}'", album.name, album.artist);
    let target_path = target_dir.map(std::path::PathBuf::from);
    DownloaderEngine::download_album(
        &app,
        &HTTP_CLIENT,
        Some(&state.db),
        &state.app_dir,
        &album,
        target_path,
    )
    .await
    .app_err()
}

#[tauri::command]
pub async fn scan_local_music_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    folder_path: String,
) -> Result<Vec<Track>, AppError> {
    debug!("[scan_local_music_folder] folder='{}'", folder_path);
    allow_asset_dir(&app, &state.db, std::path::Path::new(&folder_path));
    // Embedded pictures are written under <app_data>/local-covers and served
    // as file:// URIs (Sonora local/wire.rs cover cache).
    let cover_cache = Some(state.app_dir.join("local-covers"));
    let tracks = LocalScanner::scan_directory(&folder_path, cover_cache.as_deref());
    info!(
        "[scan_local_music_folder] '{}' -> {} tracks",
        folder_path,
        tracks.len()
    );
    Ok(tracks)
}

// ──────────────────────────────────────────────────────────────────────────
// Recommendation Engine — Tauri commands (§2–§7)
// ──────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn log_play_event(
    state: tauri::State<'_, AppState>,
    event: db::PlayEventRow,
) -> Result<(), AppError> {
    state.db.log_play_event(event)?;
    // Invalidate aggregation shelves so home page refreshes live
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("jump_back_in"));
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("favourite_artists"));
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("recents"));
    Ok(())
}

/// Batched play-event insert (perf F7): one IPC + one SQLite transaction.
/// Shelf invalidation runs once per batch, not per event.
#[tauri::command]
pub fn log_play_events(
    state: tauri::State<'_, AppState>,
    events: Vec<db::PlayEventRow>,
) -> Result<(), AppError> {
    state.db.log_play_events(&events)?;
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("jump_back_in"));
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("favourite_artists"));
    state
        .db
        .invalidate_shelf_cache(&"local_user".to_string(), Some("recents"));
    Ok(())
}

#[tauri::command]
pub fn get_play_events(
    state: tauri::State<'_, AppState>,
    user_id: String,
    days: i64,
    limit: i64,
) -> Result<Vec<db::PlayEventRow>, AppError> {
    Ok(state.db.get_play_events(&user_id, days, limit))
}

#[tauri::command]
#[allow(non_snake_case)] // D3(audit): camelCase args are the JS invoke contract.
pub fn get_jump_back_in(
    state: tauri::State<'_, AppState>,
    user_id: Option<String>,
    userId: Option<String>,
    days: i64,
    limit: i64,
) -> Result<Vec<db::JumpBackInRow>, AppError> {
    // Accept both snake_case and camelCase keys (frontend/backend drift
    // produced "missing required key" errors in the wild).
    let user_id = user_id.or(userId).unwrap_or_default();
    Ok(state.db.get_jump_back_in(&user_id, days, limit))
}

#[tauri::command]
#[allow(non_snake_case)] // D3(audit): camelCase args are the JS invoke contract.
pub fn get_favourite_artists_recs(
    state: tauri::State<'_, AppState>,
    user_id: Option<String>,
    userId: Option<String>,
    days: i64,
    limit: i64,
) -> Result<Vec<db::ArtistScoreRow>, AppError> {
    let user_id = user_id.or(userId).unwrap_or_default();
    Ok(state.db.get_favourite_artists(&user_id, days, limit))
}

#[tauri::command]
#[allow(non_snake_case)] // D3(audit): camelCase args are the JS invoke contract.
pub fn get_recents_recs(
    state: tauri::State<'_, AppState>,
    user_id: Option<String>,
    userId: Option<String>,
    limit: i64,
) -> Result<Vec<db::PlayEventRow>, AppError> {
    let user_id = user_id.or(userId).unwrap_or_default();
    Ok(state.db.get_recents(&user_id, limit))
}

#[tauri::command]
pub fn get_shelf_cache(
    state: tauri::State<'_, AppState>,
    user_id: String,
    shelf_type: String,
) -> Result<Option<serde_json::Value>, AppError> {
    if let Some((payload, _gen, _exp)) = state.db.get_shelf_cache(&user_id, &shelf_type) {
        let v: serde_json::Value =
            serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null);
        Ok(Some(v))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn set_shelf_cache(
    state: tauri::State<'_, AppState>,
    user_id: String,
    shelf_type: String,
    payload: serde_json::Value,
    ttl_hours: i64,
) -> Result<(), AppError> {
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    state
        .db
        .set_shelf_cache(&user_id, &shelf_type, &json, ttl_hours);
    Ok(())
}

#[tauri::command]
pub fn invalidate_shelf_cache(
    state: tauri::State<'_, AppState>,
    user_id: String,
    shelf_type: Option<String>,
) -> Result<(), AppError> {
    state
        .db
        .invalidate_shelf_cache(&user_id, shelf_type.as_deref());
    Ok(())
}

// ── Shelf snapshots (Sonora state/src/snapshot.rs parity) ──────────────────
// A provider's shelf as its last successful load left it: restore on startup
// and re-save after each load, so an offline run still shows the old shelf.

#[tauri::command]
pub fn save_shelf_snapshot(
    state: tauri::State<'_, AppState>,
    provider: String,
    kind: String,
    part: String,
    data: serde_json::Value,
) -> Result<(), AppError> {
    let json = serde_json::to_string(&data).map_err(|e| e.to_string())?;
    state.db.save_shelf_snapshot(&provider, &kind, &part, &json);
    Ok(())
}

#[tauri::command]
pub fn get_shelf_snapshot(
    state: tauri::State<'_, AppState>,
    provider: String,
    kind: String,
    part: String,
) -> Result<Option<serde_json::Value>, AppError> {
    match state.db.get_shelf_snapshot(&provider, &kind, &part) {
        Some((data, _updated_at)) => Ok(Some(serde_json::from_str(&data).map_err(|e| {
            AppError::Storage(format!("stored shelf snapshot is not valid JSON: {e}"))
        })?)),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn forget_provider_snapshots(
    state: tauri::State<'_, AppState>,
    provider: String,
) -> Result<(), AppError> {
    state.db.forget_provider_snapshots(&provider);
    Ok(())
}

#[tauri::command]
pub fn compute_signal_weight(
    ms_played: i64,
    duration_ms: i64,
    skipped: bool,
    liked: bool,
    added_to_playlist: bool,
    followed: bool,
    repeat_count: i64,
) -> f64 {
    recommendation::signal_weight(
        ms_played,
        duration_ms,
        skipped,
        liked,
        added_to_playlist,
        followed,
        repeat_count,
    )
}

#[tauri::command]
#[allow(non_snake_case)] // D3(audit): camelCase args are the JS invoke contract.
pub fn build_top_mixes_cmd(
    track_ids: Option<Vec<String>>,
    trackIds: Option<Vec<String>>,
    embeddings_json: Option<Vec<String>>,
    embeddingsJson: Option<Vec<String>>,
    genre_tags: Option<Vec<Option<String>>>,
    genreTags: Option<Vec<Option<String>>>,
    candidate_pool: Option<Vec<String>>,
    candidatePool: Option<Vec<String>>,
    candidate_embeddings_json: Option<Vec<String>>,
    candidateEmbeddingsJson: Option<Vec<String>>,
    k: usize,
) -> Result<Vec<recommendation::TopMix>, AppError> {
    let track_ids = track_ids.or(trackIds).unwrap_or_default();
    let embeddings_json = embeddings_json.or(embeddingsJson).unwrap_or_default();
    let genre_tags = genre_tags.or(genreTags).unwrap_or_default();
    let candidate_pool = candidate_pool.or(candidatePool).unwrap_or_default();
    let candidate_embeddings_json = candidate_embeddings_json
        .or(candidateEmbeddingsJson)
        .unwrap_or_default();
    let embeddings: Vec<Vec<f32>> = embeddings_json
        .iter()
        .map(|s| serde_json::from_str(s).unwrap_or_else(|_| recommendation::text_embedding(s, 128)))
        .collect();
    let cand_emb: Vec<Vec<f32>> = candidate_embeddings_json
        .iter()
        .map(|s| serde_json::from_str(s).unwrap_or_else(|_| recommendation::text_embedding(s, 128)))
        .collect();
    Ok(recommendation::build_top_mixes(
        track_ids,
        embeddings,
        genre_tags,
        candidate_pool,
        cand_emb,
        k,
    ))
}

#[tauri::command]
#[allow(non_snake_case)] // D3(audit): camelCase args are the JS invoke contract.
pub fn build_station_queue_cmd(
    seed_artist: Option<String>,
    seedArtist: Option<String>,
    cbf: Vec<(String, String, String, f64)>,
    cf: Vec<(String, String, String, f64)>,
    taste: Vec<(String, String, String, f64)>,
    alpha: f64,
) -> Result<Vec<recommendation::StationQueueItem>, AppError> {
    let seed_artist = seed_artist.or(seedArtist).unwrap_or_default();
    Ok(recommendation::build_station_queue(
        &seed_artist,
        cbf,
        cf,
        taste,
        alpha,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_listen_outweighs_a_skip_and_a_like_outweighs_a_plain_listen() {
        let full = compute_signal_weight(200_000, 200_000, false, false, false, false, 0);
        let skipped = compute_signal_weight(5_000, 200_000, true, false, false, false, 0);
        let liked = compute_signal_weight(200_000, 200_000, false, true, false, false, 0);
        assert!(full > skipped, "full {full} should beat skipped {skipped}");
        assert!(
            liked >= full,
            "liked {liked} should not rank below plain {full}"
        );
    }
}
