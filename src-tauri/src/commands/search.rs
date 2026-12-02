//! Search and metadata-resolution commands (unified search, YouTube Music web search, track identity).
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

#[tauri::command]
pub async fn search_tracks(query: String) -> Result<Vec<Track>, AppError> {
    let trimmed = query.trim();
    debug!("[search_tracks] query='{}'", trimmed);
    let result = search_tracks_inner(trimmed).await;
    match &result {
        Ok(tracks) => info!("[search_tracks] '{}' -> {} tracks", trimmed, tracks.len()),
        Err(e) => warn!("[search_tracks] '{}' failed: {}", trimmed, e),
    }
    result.app_err()
}

pub(crate) async fn search_tracks_inner(trimmed: &str) -> Result<Vec<Track>, String> {
    // Handle YouTube URLs
    if YtMusicEngine::is_youtube_url(trimmed) {
        if let Ok(tracks) = YtMusicEngine::resolve_youtube_url(&HTTP_CLIENT, trimmed).await {
            if !tracks.is_empty() {
                info!(
                    "[search_tracks] '{}' resolved via YouTube URL -> {} tracks",
                    trimmed,
                    tracks.len()
                );
                return Ok(tracks);
            }
        }
    }

    // Handle Spotify URLs — detect before hitting YTM search (avoids garbage results)
    let is_spotify_url = trimmed.contains("open.spotify.com/") || trimmed.starts_with("spotify:");
    if is_spotify_url {
        let is_single_track = trimmed.contains("/track/") || trimmed.contains("spotify:track:");
        if is_single_track {
            // Single track — resolve its metadata only
            if let Some(track) =
                SpotifyWebService::fetch_track_metadata(&HTTP_CLIENT, trimmed).await
            {
                info!(
                    "[search_tracks] '{}' resolved as Spotify single track",
                    trimmed
                );
                return Ok(vec![track]);
            }
        } else {
            // Playlist or album — resolve all tracks
            let result = SpotifyWebService::fetch_playlist_full(&HTTP_CLIENT, trimmed).await;
            if !result.tracks.is_empty() {
                info!(
                    "[search_tracks] '{}' resolved as Spotify playlist/album -> {} tracks",
                    trimmed,
                    result.tracks.len()
                );
                return Ok(result.tracks);
            }
        }
    }

    // 3 + 4. Spotify Catalog Search and YouTube Music run IN PARALLEL — Spotify
    //     provides pristine official metadata, YT Music provides playable
    //     streams; both are merged (frontend fuses cross-source duplicates).
    let sp_fut = SpotifyWebService::search_spotify_catalog(&HTTP_CLIENT, trimmed, Some("track"));
    let yt_fut = YtMusicEngine::search_youtube_music(&HTTP_CLIENT, trimmed, "", None);
    let (sp_res, yt_res) = tokio::join!(sp_fut, yt_fut);

    let mut combined: Vec<Track> = Vec::new();
    if let Ok(sp_results) = sp_res {
        if !sp_results.tracks.is_empty() {
            info!(
                "[search_tracks] '{}' resolved via Spotify Search -> {} tracks",
                trimmed,
                sp_results.tracks.len()
            );
            combined.extend(sp_results.tracks);
        }
    }

    if let Some(results) = yt_res {
        let yt_tracks = map_yt_music_results(results);
        if !yt_tracks.is_empty() {
            info!(
                "[search_tracks] '{}' YT Music -> {} tracks (merged)",
                trimmed,
                yt_tracks.len()
            );
            let mut seen = HashSet::new();
            seen.extend(combined.iter().filter_map(|t| t.id.clone()));
            for t in yt_tracks {
                if let Some(id) = &t.id {
                    if seen.insert(id.clone()) {
                        combined.push(t);
                    }
                } else {
                    combined.push(t);
                }
            }
        }
    }

    if !combined.is_empty() {
        return Ok(combined);
    }

    warn!(
        "[search_tracks] '{}' Spotify/YT Music empty, falling back to iTunes",
        trimmed
    );
    Ok(MetadataService::search_itunes(&HTTP_CLIENT, trimmed).await)
}

/// Maps YouTube Music search results into the app's `Track` shape.
pub(crate) fn map_yt_music_results(results: Vec<YtMusicSearchResult>) -> Vec<Track> {
    let mut seen = HashSet::new();
    results
        .into_iter()
        .filter(|r| seen.insert(r.video_id.clone()))
        .map(|r| {
            let cover = r
                .cover_url
                .clone()
                .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", r.video_id));
            let duration_sec = r.duration_sec.unwrap_or(210);
            let mins = duration_sec / 60;
            let secs = duration_sec % 60;

            let raw_artist = r.artist.trim();
            let raw_title = r.title.trim();

            let (clean_title, clean_artist) = if raw_title.contains(" - ") {
                let parts: Vec<&str> = raw_title.splitn(2, " - ").collect();
                let candidate_artist = parts[0].trim().to_string();
                let candidate_title = parts[1].trim().to_string();
                if raw_artist.is_empty()
                    || raw_artist.eq_ignore_ascii_case("YouTube Music")
                    || raw_artist.eq_ignore_ascii_case("YouTube")
                {
                    (candidate_title, candidate_artist)
                } else {
                    (candidate_title, raw_artist.to_string())
                }
            } else if raw_artist.is_empty()
                || raw_artist.eq_ignore_ascii_case("YouTube Music")
                || raw_artist.eq_ignore_ascii_case("YouTube")
            {
                (raw_title.to_string(), "Unknown Artist".to_string())
            } else {
                (raw_title.to_string(), raw_artist.to_string())
            };

            let mut track = Track {
                id: Some(format!("yt_{}", r.video_id)),
                t: clean_title,
                a: clean_artist,
                d: format!("{}:{:02}", mins, secs),
                album: r.album.clone(),
                duration_sec: Some(duration_sec),
                cover_url: Some(cover),
                audio_url: None,
                date_added: None,
                ..Default::default()
            };
            r.apply_ids(&mut track);
            track
        })
        .collect()
}

#[tauri::command]
pub async fn search_youtube_music_web(query: String) -> Result<Vec<Track>, AppError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    debug!("[search_youtube_music_web] query='{}'", trimmed);
    let rich_res: Option<(Vec<Track>, Vec<SearchArtist>, Vec<SearchAlbum>)> =
        YtMusicEngine::search_youtube_music_rich(&HTTP_CLIENT, trimmed).await;
    if let Some((tracks, _, _)) = rich_res {
        if !tracks.is_empty() {
            info!(
                "[search_youtube_music_web] '{}' -> {} rich tracks",
                trimmed,
                tracks.len()
            );
            return Ok(tracks);
        }
    }
    let results = YtMusicEngine::search_youtube_music(&HTTP_CLIENT, trimmed, "", None)
        .await
        .ok_or_else(|| "YouTube Music search returned no results".to_string())?;
    let tracks = map_yt_music_results(results);
    if tracks.is_empty() {
        warn!(
            "[search_youtube_music_web] '{}' returned no tracks",
            trimmed
        );
        Err(AppError::NotFound(
            "YouTube Music search returned no results".into(),
        ))
    } else {
        info!(
            "[search_youtube_music_web] '{}' -> {} tracks",
            trimmed,
            tracks.len()
        );
        Ok(tracks)
    }
}

#[tauri::command]
pub async fn search_spotify_tracks(
    state: tauri::State<'_, AppState>,
    query: String,
    client_id: String,
    client_secret: String,
) -> Result<Vec<Track>, AppError> {
    let trimmed = query.trim();
    debug!("[search_spotify_tracks] query='{}'", trimmed);
    // Empty args fall back to stored settings, then env (so the frontend can
    // call with "" after the user pastes credentials once in Spotify login).
    let (eff_id, eff_secret) = if client_id.trim().is_empty() && client_secret.trim().is_empty() {
        spotify_api_creds(&state.db)
    } else {
        (client_id, client_secret)
    };
    let result = search_spotify_tracks_inner(trimmed, &eff_id, &eff_secret).await;
    match &result {
        Ok(tracks) => info!(
            "[search_spotify_tracks] '{}' -> {} tracks",
            trimmed,
            tracks.len()
        ),
        Err(e) => warn!("[search_spotify_tracks] '{}' failed: {}", trimmed, e),
    }
    result.app_err()
}

pub(crate) async fn search_spotify_tracks_inner(
    trimmed: &str,
    client_id: &str,
    client_secret: &str,
) -> Result<Vec<Track>, String> {
    if YtMusicEngine::is_youtube_url(trimmed) {
        if let Ok(tracks) = YtMusicEngine::resolve_youtube_url(&HTTP_CLIENT, trimmed).await {
            if !tracks.is_empty() {
                return Ok(tracks);
            }
        }
    }
    let token = SpotifyService::get_access_token(&HTTP_CLIENT, client_id, client_secret).await?;
    SpotifyService::search_tracks(&HTTP_CLIENT, &token, trimmed).await
}

#[tauri::command]
pub async fn resolve_youtube_url(query: String) -> Result<Vec<Track>, AppError> {
    YtMusicEngine::resolve_youtube_url(&HTTP_CLIENT, &query)
        .await
        .app_err()
}

#[tauri::command]
pub fn resolve_track_metadata(
    raw_title: String,
    raw_uploader: String,
) -> artist_resolver::ResolvedTrackMetadata {
    artist_resolver::resolve_track_identity(&raw_title, &raw_uploader)
}

#[tauri::command]
pub fn resolve_tracks_identities(
    tracks: Vec<artist_resolver::RawTrackInput>,
) -> Vec<artist_resolver::CanonicalTrackEntity> {
    artist_resolver::resolve_tracks_identities(tracks)
}

#[tauri::command]
pub fn fuzzy_correct_query(query: String, history: Option<Vec<String>>) -> Option<FuzzyCorrection> {
    search_engine::find_fuzzy_correction(&query, history.as_deref())
}

#[tauri::command]
pub fn rank_and_section_search_results(
    query: String,
    raw_tracks: Vec<RawTrackInput>,
    artists: Vec<SearchArtist>,
    albums: Vec<SearchAlbum>,
    playlist: Option<SpotifyPlaylistResult>,
    history: Option<Vec<String>>,
) -> UnifiedSearchSectionedResponse {
    let fused = search_engine::deduplicate_and_fuse_candidates(raw_tracks, &query);
    search_engine::assemble_sectioned_search(
        &query,
        fused,
        artists,
        albums,
        playlist,
        history.as_deref(),
    )
}

/// Upper bound for one search source. `tokio::join!` waits for every branch, so
/// a single stalled source (a held YTM client lock, a hung spclient call, ...)
/// used to freeze the whole search. A source that blows the budget yields its
/// empty default and the others still render.
const SEARCH_SOURCE_BUDGET: std::time::Duration = std::time::Duration::from_secs(10);

async fn source_budget<T: Default>(name: &str, fut: impl std::future::Future<Output = T>) -> T {
    match tokio::time::timeout(SEARCH_SOURCE_BUDGET, fut).await {
        Ok(v) => v,
        Err(_) => {
            warn!(
                "[search_unified] {} timed out after {:?}; continuing without it",
                name, SEARCH_SOURCE_BUDGET
            );
            T::default()
        }
    }
}

#[tauri::command]
pub async fn search_unified(
    state: tauri::State<'_, AppState>,
    query: String,
    history: Option<Vec<String>>,
) -> Result<UnifiedSearchSectionedResponse, AppError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(UnifiedSearchSectionedResponse::default());
    }

    // Providers always get exactly what the user typed. Fuzzy correction is
    // only ever offered as a "Did you mean" (see assemble_sectioned_search);
    // auto-rewriting turned "pink floyd time" into "Pink Floyd" and
    // "adele hello" into a stale history prefix.
    let search_target = trimmed;

    let enable_spotify = state
        .db
        .get_setting("search_source_spotify")
        .unwrap_or_default()
        != "false";
    let enable_ytm = state
        .db
        .get_setting("search_source_youtube")
        .unwrap_or_default()
        != "false";
    let enable_soundcloud = state
        .db
        .get_setting("search_source_soundcloud")
        .unwrap_or_default()
        != "false";
    let enable_itunes = state
        .db
        .get_setting("search_source_itunes")
        .unwrap_or_default()
        != "false";
    let enable_subsonic = state
        .db
        .get_setting("search_source_subsonic")
        .unwrap_or_default()
        != "false";
    let enable_apple = state.db.get_setting("apple_enabled").as_deref() == Some("true");

    let hifi_url_opt = {
        let enabled = state.db.get_setting("hifi_enabled").unwrap_or_default() == "true";
        let mut url = state.db.get_setting("hifi_url").unwrap_or_default();
        // Legacy installs may carry a loopback URL pointing at the old external
        // Python sidecar. Normal users can't be expected to run that process,
        // so loopback overrides are ignored in favour of the embedded server.
        // Remote (non-loopback) URLs are honoured for advanced setups.
        if is_loopback_url(&url) {
            debug!(
                "[HiFi] ignoring legacy loopback hifi_url '{}' — using embedded server",
                url
            );
            url.clear();
        }
        if url.trim().is_empty() && enabled {
            url = hifi_embedded::base_url()
                .map(|s| s.to_string())
                .unwrap_or_default();
        }
        // R9: normalize scheme-less custom URLs (e.g. "my-hifi.workers.dev:8787")
        if !url.trim().is_empty() && !url.contains("://") {
            url = format!("http://{}", url.trim());
        }
        if enabled && !url.trim().is_empty() {
            Some(url)
        } else {
            if enabled {
                warn!("[HiFi] enabled but no endpoint (embedded server unavailable) — Hi-Fi search disabled for this query");
            }
            None
        }
    };

    // 2. Parallel multi-source dispatch: Spotify + YouTube Music + SoundCloud + iTunes + Tidal/HiFi
    // Spotify: Sonora-parity spclient first (Premium session), Web API fallback.
    let (spotify_res, ytm_res, sc_res, itunes_res, hifi_res, subsonic_res, apple_res) = tokio::join!(
        source_budget("spotify", async {
            if enable_spotify {
                // Try librespot spclient search when a Premium session is live.
                if let Some(session) = crate::spotify_sonora::session::current().await {
                    if !session.is_invalid() {
                        match crate::spotify_sonora::search::search(&session, search_target).await {
                            Ok(tracks) if !tracks.is_empty() => {
                                info!("[search_unified] Spotify spclient -> {} tracks for '{}'", tracks.len(), search_target);
                                return Some(crate::models::SpotifySearchResults {
                                    tracks,
                                    artists: Vec::new(),
                                    albums: Vec::new(),
                                    playlists: Vec::new(),
                                });
                            }
                            Ok(_) => debug!("[search_unified] Spotify spclient empty for '{}', falling back to Web API", search_target),
                            Err(e) => debug!("[search_unified] Spotify spclient failed for '{}': {:#}, falling back to Web API", search_target, e),
                        }
                    }
                }
                SpotifyWebService::search_spotify_catalog(&HTTP_CLIENT, search_target, None)
                    .await
                    .ok()
            } else {
                None
            }
        }),
        source_budget("youtube_music", async {
            if enable_ytm {
                YtMusicEngine::search_youtube_music_rich(&HTTP_CLIENT, search_target).await
            } else {
                None
            }
        }),
        source_budget("soundcloud", async {
            if enable_soundcloud {
                SoundCloudService::search_tracks(search_target).await.ok()
            } else {
                None
            }
        }),
        source_budget("itunes", async {
            if enable_itunes {
                MetadataService::search_itunes(&HTTP_CLIENT, search_target).await
            } else {
                Vec::new()
            }
        }),
        source_budget("hifi", async {
            if let Some(ref url) = hifi_url_opt {
                hifi_engine::HifiEngine::search_catalog(&HTTP_CLIENT, url, search_target).await
            } else {
                None
            }
        }),
        source_budget("subsonic", async {
            if enable_subsonic {
                if let Some((server, user, pass)) = subsonic::creds(&state.db) {
                    Some(
                        subsonic::SubsonicService::search(
                            &HTTP_CLIENT,
                            &server,
                            &user,
                            &pass,
                            search_target,
                        )
                        .await,
                    )
                } else {
                    Some(Vec::new())
                }
            } else {
                None
            }
        }),
        source_budget("apple_music", async {
            if enable_apple {
                if let Some(client) = crate::commands::apple::apple_client(&state).await {
                    client.search(search_target).await
                } else {
                    apple_music::AppleSearchResults::default()
                }
            } else {
                apple_music::AppleSearchResults::default()
            }
        }),
    );

    // R10: per-source failure isolation — each source logs independently so UI can show which is down (expired token vs no results)
    if enable_spotify && spotify_res.is_none() {
        warn!("[search_unified] Spotify catalog search returned None for '{}' (token expired or rate-limited?)", search_target);
    }
    if enable_ytm && ytm_res.is_none() {
        warn!(
            "[search_unified] YTM search returned None for '{}'",
            search_target
        );
    }
    if enable_soundcloud && sc_res.is_none() {
        warn!(
            "[search_unified] SoundCloud search returned None for '{}'",
            search_target
        );
    }
    if let Some(ref url) = hifi_url_opt {
        if hifi_res.is_none() {
            warn!(
                "[search_unified] Hi-Fi catalog search returned None for '{}' at {}",
                search_target, url
            );
        }
    }

    let mut raw_candidates: Vec<RawTrackInput> = Vec::new();
    let mut search_artists: Vec<SearchArtist> = Vec::new();
    let mut search_albums: Vec<SearchAlbum> = Vec::new();

    // Ingest Spotify
    if let Some(sp) = spotify_res {
        for t in sp.tracks {
            raw_candidates.push(RawTrackInput {
                links: crate::models::TrackLinks::from_track(&t),
                id: t.id,
                title: t.t,
                artist: t.a,
                album: t.album,
                cover_url: t.cover_url,
                audio_url: None,
                duration_sec: t.duration_sec,
                source_platform: Some("spotify".to_string()),
            });
        }
        for art in sp.artists {
            search_artists.push(SearchArtist {
                id: Some(art.id),
                name: art.name,
                image: art.image,
                listeners: art.listeners,
                followers: None,
                popularity: None,
                score: 0.0,
            });
        }
        for alb in sp.albums {
            search_albums.push(SearchAlbum {
                id: alb.id,
                name: alb.name,
                artist: alb.artist,
                cover_url: alb.cover_url,
                release_year: alb.release_year,
                release_type: alb.release_type,
                track_count: alb.track_count,
                score: 0.0,
            });
        }
    }

    // Ingest YouTube Music
    if let Some((yt_tracks, yt_artists, yt_albums)) = ytm_res {
        for t in yt_tracks {
            raw_candidates.push(RawTrackInput {
                links: crate::models::TrackLinks::from_track(&t),
                id: t.id,
                title: t.t,
                artist: t.a,
                album: t.album,
                cover_url: t.cover_url,
                audio_url: None,
                duration_sec: t.duration_sec,
                source_platform: Some("youtube".to_string()),
            });
        }
        for art in yt_artists {
            search_artists.push(art);
        }
        for alb in yt_albums {
            search_albums.push(alb);
        }
    }

    // Ingest SoundCloud
    if let Some(sc_tracks) = sc_res {
        for t in sc_tracks {
            raw_candidates.push(RawTrackInput {
                links: crate::models::TrackLinks::from_track(&t),
                id: t.id,
                title: t.t,
                artist: t.a,
                album: t.album,
                cover_url: t.cover_url,
                audio_url: t.audio_url,
                duration_sec: t.duration_sec,
                source_platform: Some("soundcloud".to_string()),
            });
        }
    }

    // Ingest iTunes
    for t in itunes_res {
        raw_candidates.push(RawTrackInput {
            links: crate::models::TrackLinks::from_track(&t),
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.cover_url,
            audio_url: None,
            duration_sec: t.duration_sec,
            source_platform: Some("itunes".to_string()),
        });
    }

    // Apple Music catalog is opt-in. Keep its official preview URL attached to
    // each candidate; it is never treated as a full subscription stream.
    for t in apple_res.songs {
        raw_candidates.push(RawTrackInput {
            links: crate::models::TrackLinks::from_track(&t),
            id: t.id,
            title: t.t,
            artist: t.a,
            album: t.album,
            cover_url: t.cover_url,
            audio_url: t.audio_url,
            duration_sec: t.duration_sec,
            source_platform: Some("apple_music".to_string()),
        });
    }
    for artist in apple_res.artists {
        search_artists.push(SearchArtist {
            id: Some(format!("apple_artist_{}", artist.id)),
            name: artist.name,
            image: artist.image_url.unwrap_or_default(),
            ..Default::default()
        });
    }
    for album in apple_res.albums {
        search_albums.push(SearchAlbum {
            id: format!("apple_album_{}", album.id),
            name: album.name,
            artist: album.artist,
            cover_url: album.cover_url.unwrap_or_default(),
            release_year: album
                .release_date
                .as_deref()
                .and_then(|d| d.get(..4))
                .map(str::to_string),
            track_count: album.track_count,
            ..Default::default()
        });
    }

    // Ingest Subsonic
    if let Some(sub_tracks) = subsonic_res {
        for t in sub_tracks {
            raw_candidates.push(RawTrackInput {
                links: crate::models::TrackLinks::from_track(&t),
                id: t.id,
                title: t.t,
                artist: t.a,
                album: t.album,
                cover_url: t.cover_url,
                audio_url: None,
                duration_sec: t.duration_sec,
                source_platform: Some("subsonic".to_string()),
            });
        }
    }

    // Ingest Tidal / Hi-Fi
    if let Some((hifi_tracks, hifi_artists, hifi_albums)) = hifi_res {
        for t in hifi_tracks {
            raw_candidates.push(t);
        }
        for art in hifi_artists {
            search_artists.push(art);
        }
        for alb in hifi_albums {
            search_albums.push(alb);
        }
    }

    let fused = search_engine::deduplicate_and_fuse_candidates(raw_candidates, trimmed);
    Ok(search_engine::assemble_sectioned_search(
        trimmed,
        fused,
        search_artists,
        search_albums,
        None,
        history.as_deref(),
    ))
}

#[tauri::command]
pub async fn resolve_youtube_playlist(url: String) -> Result<Vec<Track>, AppError> {
    debug!("[resolve_youtube_playlist] url='{}'", url);
    let result = ytmusic::YtMusicEngine::resolve_youtube_url(&HTTP_CLIENT, &url).await;
    match &result {
        Ok(tracks) => info!("[resolve_youtube_playlist] -> {} tracks", tracks.len()),
        Err(e) => warn!("[resolve_youtube_playlist] failed: {}", e),
    }
    result.app_err()
}

#[tauri::command]
pub async fn search_spotify(
    query: String,
    search_type: Option<String>,
) -> Result<models::SpotifySearchResults, AppError> {
    debug!("[search_spotify] query='{}'", query);
    SpotifyWebService::search_spotify_catalog(&HTTP_CLIENT, &query, search_type.as_deref())
        .await
        .app_err()
}

#[tauri::command]
pub async fn fetch_deezer_api(endpoint: String) -> Result<serde_json::Value, AppError> {
    // R2 hardening: Deezer proxy only — relative endpoint paths under
    // https://api.deezer.com/. Absolute URLs are refused (previously they
    // were fetched as-is, making this an open HTTP proxy). All legit
    // callers pass relative paths (see fetchDeezerApiSafe call sites).
    let ep = endpoint.trim();
    if ep.is_empty() || ep.len() > 500 {
        return Err(AppError::InvalidInput("invalid deezer endpoint".into()));
    }
    let lower = ep.to_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("//")
        || ep.contains('@')
        || ep.contains("..")
    {
        return Err(AppError::InvalidInput(
            "refused non-relative deezer endpoint".into(),
        ));
    }
    let url = format!("https://api.deezer.com/{}", ep.trim_start_matches('/'));
    debug!("[fetch_deezer_api] url='{}'", url);
    let res = HTTP_CLIENT
        .get(&url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Deezer request error: {}", e))?;

    let json = res
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Deezer JSON parse error: {}", e))?;

    Ok(json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(id: &str, title: &str, artist: &str) -> YtMusicSearchResult {
        YtMusicSearchResult {
            video_id: id.into(),
            title: title.into(),
            artist: artist.into(),
            duration_sec: Some(185),
            cover_url: None,
            album: None,
            ..Default::default()
        }
    }

    #[test]
    fn duplicate_video_ids_collapse_to_one_track() {
        let tracks = map_yt_music_results(vec![
            hit("aaaaaaaaaaa", "Song", "Artist"),
            hit("aaaaaaaaaaa", "Song (again)", "Artist"),
            hit("bbbbbbbbbbb", "Other", "Artist"),
        ]);
        assert_eq!(tracks.len(), 2);
    }

    #[test]
    fn artist_dash_title_is_split_when_the_channel_is_generic() {
        let tracks =
            map_yt_music_results(vec![hit("ccccccccccc", "Adele - Hello", "YouTube Music")]);
        assert_eq!(tracks[0].a, "Adele");
        assert_eq!(tracks[0].t, "Hello");
    }

    #[test]
    fn missing_cover_falls_back_to_the_video_thumbnail() {
        let tracks = map_yt_music_results(vec![hit("ddddddddddd", "Song", "Artist")]);
        assert_eq!(
            tracks[0].cover_url.as_deref(),
            Some("https://i.ytimg.com/vi/ddddddddddd/hqdefault.jpg")
        );
    }
}
