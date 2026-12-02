//! Search (fork → crate → legacy walker) and the match-ranking helpers.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    /// Searches YouTube Music (fork typed search → crate → direct InnerTube).
    /// Falls back through legacy paths so streaming/resolution never fail.
    pub async fn search_youtube_music(
        client: &Client,
        title: &str,
        artist: &str,
        album: Option<&str>,
    ) -> Option<Vec<YtMusicSearchResult>> {
        let canonical_artist = artist.trim();
        let title_clean = title.trim();
        let is_punctuation_title =
            title_clean.chars().all(|c| !c.is_alphanumeric()) || title_clean.len() <= 2;

        let query = if is_punctuation_title && album.is_some() && !album.unwrap().trim().is_empty()
        {
            if canonical_artist.is_empty() {
                format!("{} {}", album.unwrap().trim(), title_clean)
            } else {
                format!(
                    "{} {} {}",
                    canonical_artist,
                    album.unwrap().trim(),
                    title_clean
                )
            }
        } else if canonical_artist.is_empty()
            || canonical_artist.eq_ignore_ascii_case("spotify")
            || canonical_artist.eq_ignore_ascii_case("various artists")
        {
            title_clean.to_string()
        } else {
            format!("{} {}", canonical_artist, title_clean)
        };

        // Sonora-port P3: hot search cache (5 min TTL, key = query + songs).
        let cache_key = crate::cache_hot::search_key(&query, "songs");
        if let Some(hit) = crate::cache_hot::search_get(&cache_key).await {
            if let Ok(cached) = serde_json::from_str::<Vec<YtMusicSearchResult>>(&hit) {
                if !cached.is_empty() {
                    return Some(cached);
                }
            }
        }

        // 0. Sonora fork fast path (P1): typed search_songs, &self concurrent,
        // no Mutex, no continuation fetches. Falls through on empty/error.
        let fork_hits = crate::ytm_fork::search_songs_fast(&query).await;
        if !fork_hits.is_empty() {
            if let Ok(json) = serde_json::to_string(&fork_hits) {
                crate::cache_hot::search_insert(cache_key.clone(), json).await;
            }
            return Some(fork_hits);
        }

        // 1. Primary path: song-filtered search
        let guard = crate::ytm_client::client().await;
        let search = guard
            .search(
                &query,
                Some(crate::ytm_client::FILTER_SONGS),
                None,
                20,
                false,
            )
            .await;
        drop(guard);
        if let Ok(results) = search {
            let mapped: Vec<YtMusicSearchResult> = results
                .iter()
                .filter_map(crate::ytm_client::json_to_search_result)
                .collect();
            if !mapped.is_empty() {
                if let Ok(json) = serde_json::to_string(&mapped) {
                    crate::cache_hot::search_insert(cache_key.clone(), json).await;
                }
                return Some(mapped);
            }
        }

        // 2. Secondary path: general search (handles podcasts, episodes, and music videos)
        let guard = crate::ytm_client::client().await;
        let search_all = guard.search(&query, None, None, 20, false).await;
        drop(guard);
        if let Ok(results) = search_all {
            let mapped: Vec<YtMusicSearchResult> = results
                .iter()
                .filter_map(crate::ytm_client::json_to_search_result)
                .collect();
            if !mapped.is_empty() {
                return Some(mapped);
            }
        }

        // 3. Fallback: legacy RustyPipe + direct InnerTube search
        Self::search_youtube_music_legacy(client, &query).await
    }

    /// Performs a rich multi-category search on YouTube Music, returning tracks (songs + episodes + videos),
    /// artists/creators, and albums/podcast shows.
    pub async fn search_youtube_music_rich(
        client: &Client,
        query: &str,
    ) -> Option<(Vec<Track>, Vec<SearchArtist>, Vec<SearchAlbum>)> {
        let clean_q = query.trim();
        if clean_q.is_empty() {
            return None;
        }

        let is_podcast_query = {
            let lower = clean_q.to_lowercase();
            lower.contains("podcast")
                || lower.contains("بودكاست")
                || lower.contains("حلقة")
                || lower.contains("episode")
        };

        let mut tracks: Vec<Track> = Vec::new();
        let mut artists: Vec<SearchArtist> = Vec::new();
        let mut albums: Vec<SearchAlbum> = Vec::new();

        let guard = crate::ytm_client::client().await;

        // 1. General search without filter (returns mixed results with Top Result, songs, episodes, shows, artists)
        if let Ok(res) = guard.search(clean_q, None, None, 25, false).await {
            for item in &res {
                let r_type = item
                    .get("resultType")
                    .and_then(|r| r.as_str())
                    .unwrap_or("");
                if r_type == "artist" {
                    if let Some(art) = crate::ytm_client::json_to_search_artist(item) {
                        artists.push(art);
                    }
                } else if r_type == "album" || r_type == "podcast" {
                    if let Some(alb) = crate::ytm_client::json_to_search_album(item) {
                        albums.push(alb);
                    }
                } else {
                    if let Some(tr) = crate::ytm_client::json_to_track(item, None) {
                        tracks.push(tr);
                    }
                }
            }
        }

        // 2. If podcast query or if fewer than 3 tracks found, also query podcasts & episodes explicitly
        if is_podcast_query || tracks.len() < 3 {
            if let Ok(pod_res) = guard
                .search(
                    clean_q,
                    Some(ytmusicapi::SearchFilter::Podcasts),
                    None,
                    15,
                    false,
                )
                .await
            {
                for item in &pod_res {
                    if let Some(alb) = crate::ytm_client::json_to_search_album(item) {
                        albums.push(alb);
                    }
                    if let Some(art) = crate::ytm_client::json_to_search_artist(item) {
                        artists.push(art);
                    }
                }
            }
            if let Ok(ep_res) = guard
                .search(
                    clean_q,
                    Some(ytmusicapi::SearchFilter::Episodes),
                    None,
                    20,
                    false,
                )
                .await
            {
                for item in &ep_res {
                    if let Some(tr) = crate::ytm_client::json_to_track(item, Some("Podcast")) {
                        tracks.push(tr);
                    }
                }
            }
        }
        drop(guard);

        // Fallback: If still empty, try legacy search
        if tracks.is_empty() && artists.is_empty() && albums.is_empty() {
            if let Some(legacy) = Self::search_youtube_music_legacy(client, clean_q).await {
                for r in legacy {
                    let (refs, album_id) = (r.artist_refs.clone(), r.album_id.clone());
                    let mut tr = Track {
                        id: Some(format!("yt_{}", r.video_id)),
                        t: r.title,
                        a: r.artist,
                        d: format!(
                            "{}:{:02}",
                            r.duration_sec.unwrap_or(210) / 60,
                            r.duration_sec.unwrap_or(210) % 60
                        ),
                        album: r.album,
                        duration_sec: r.duration_sec,
                        cover_url: r.cover_url,
                        ..Default::default()
                    };
                    super::apply_link_ids(&mut tr, &refs, album_id);
                    tracks.push(tr);
                }
            }
        }

        if tracks.is_empty() && artists.is_empty() && albums.is_empty() {
            None
        } else {
            Some((tracks, artists, albums))
        }
    }

    /// Legacy implementation (direct InnerTube shelf walker) kept as fallback
    /// for `search_youtube_music`.
    pub(super) async fn search_youtube_music_legacy(
        client: &Client,
        query: &str,
    ) -> Option<Vec<YtMusicSearchResult>> {
        // Direct InnerTube search fallback
        let search_body = serde_json::json!({
            "context": Self::innertube_context(),
            "query": query,
            "params": "EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D"
        });

        if let Some(json) = Self::innertube_post(client, "search", &search_body).await {
            let mut results = Vec::new();
            let contents = json
                .pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
                .or_else(|| json.pointer("/contents/sectionListRenderer/contents"));

            if let Some(sections) = contents.and_then(|c: &Value| c.as_array()) {
                for section in sections {
                    let items = section
                        .pointer("/musicShelfRenderer/contents")
                        .or_else(|| section.pointer("/musicCardShelfRenderer/contents"))
                        .or_else(|| section.pointer("/itemSectionRenderer/contents"));

                    if let Some(item_arr) = items.and_then(|i: &Value| i.as_array()) {
                        for item in item_arr {
                            if let Some(row) = item.get("musicResponsiveListItemRenderer") {
                                let video_id = row.pointer("/playlistItemData/videoId")
                                    .or_else(|| row.pointer("/doubleTapCommand/watchEndpoint/videoId"))
                                    .or_else(|| row.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId"))
                                    .and_then(|v: &Value| v.as_str());

                                let track_title = row.pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text")
                                    .and_then(|t: &Value| Self::extract_text_from_val(t))
                                    .unwrap_or_default();

                                let (track_artist, track_album, _) = row
                                    .pointer(
                                        "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer",
                                    )
                                    .map(|c| Self::extract_artist_and_album_runs(c))
                                    .unwrap_or_else(|| (String::new(), None, None));
                                let (artist_refs, album_id) = row
                                    .pointer(
                                        "/flexColumns/1/musicResponsiveListItemFlexColumnRenderer",
                                    )
                                    .map(|c| Self::extract_link_ids(c))
                                    .unwrap_or_default();

                                let duration_str = row.pointer("/fixedColumns/0/musicResponsiveListItemFixedColumnRenderer/text")
                                    .and_then(|t: &Value| Self::extract_text_from_val(t));

                                let duration_sec = duration_str.and_then(|d: String| {
                                    let parts: Vec<&str> = d.split(':').collect();
                                    if parts.len() == 2 {
                                        let min: u32 = parts[0].parse().unwrap_or(0);
                                        let sec: u32 = parts[1].parse().unwrap_or(0);
                                        Some(min * 60 + sec)
                                    } else {
                                        None
                                    }
                                });

                                let cover_url = row
                                    .pointer(
                                        "/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails",
                                    )
                                    .and_then(|arr: &Value| arr.as_array())
                                    .and_then(|arr: &Vec<Value>| arr.last())
                                    .and_then(|t: &Value| t.get("url"))
                                    .and_then(|u: &Value| u.as_str())
                                    .map(|u: &str| Self::upscale_thumbnail(u));

                                if let Some(vid) = video_id {
                                    results.push(YtMusicSearchResult {
                                        video_id: vid.to_string(),
                                        title: track_title,
                                        artist: track_artist,
                                        duration_sec,
                                        cover_url,
                                        album: track_album,
                                        artist_refs,
                                        album_id,
                                    });
                                }
                            }
                        }
                    }
                }
            }

            if !results.is_empty() {
                return Some(results);
            }
        }

        None
    }

    /// Tokenizes a string into lowercase alphanumeric words (2+ chars).
    /// Used for word-level Jaccard similarity instead of substring matching.
    pub fn tokenize_words(s: &str) -> Vec<String> {
        s.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() >= 2)
            .map(|w| w.to_string())
            .collect()
    }

    /// Computes word-level Jaccard similarity (intersection / union) between two
    /// word sets. Returns 0.0–1.0. This prevents partial-word false positives
    /// like "Love" matching "Lovely".
    pub(super) fn word_jaccard(a_words: &[String], b_words: &[String]) -> f32 {
        if a_words.is_empty() && b_words.is_empty() {
            return 1.0;
        }
        if a_words.is_empty() || b_words.is_empty() {
            return 0.0;
        }
        let set_a: std::collections::HashSet<&str> = a_words.iter().map(|s| s.as_str()).collect();
        let set_b: std::collections::HashSet<&str> = b_words.iter().map(|s| s.as_str()).collect();
        let intersection = set_a.intersection(&set_b).count() as f32;
        let union = set_a.union(&set_b).count() as f32;
        if union == 0.0 {
            0.0
        } else {
            intersection / union
        }
    }

    /// Computes what fraction of words in `needle` appear in `haystack`.
    /// Unlike Jaccard, this is directional: how much of the target is covered.
    pub fn word_coverage(needle_words: &[String], haystack_words: &[String]) -> f32 {
        if needle_words.is_empty() {
            return 1.0;
        }
        let haystack_set: std::collections::HashSet<&str> =
            haystack_words.iter().map(|s| s.as_str()).collect();
        let matched = needle_words
            .iter()
            .filter(|w| haystack_set.contains(w.as_str()))
            .count();
        matched as f32 / needle_words.len() as f32
    }

    pub(super) fn contains_arabic(s: &str) -> bool {
        s.chars().any(|c| matches!(c, '\u{0600}'..='\u{06FF}' | '\u{0750}'..='\u{077F}' | '\u{08A0}'..='\u{08FF}' | '\u{FB50}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}'))
    }

    pub(super) fn is_cross_script(a: &str, b: &str) -> bool {
        Self::contains_arabic(a) != Self::contains_arabic(b)
    }

    /// Ranks YouTube Music search candidates matching title and artist.
    /// Uses word-level Jaccard similarity, duration cross-validation, exact
    /// title matching, and album cross-checking to avoid wrong-song playback.
    pub fn rank_matches<'a>(
        items: &'a [YtMusicSearchResult],
        target_title: &str,
        target_artist: &str,
        target_album: Option<&str>,
        target_duration_sec: Option<u32>,
    ) -> Option<&'a YtMusicSearchResult> {
        let title_lc = target_title.to_lowercase();
        let artist_lc = target_artist.to_lowercase();
        let album_lc = target_album.map(|a| a.to_lowercase());
        let canonical_artist = target_artist.trim();
        let canonical_artist_lc = canonical_artist.to_lowercase();

        // Word-level tokenization for precise matching
        let title_words = Self::tokenize_words(&title_lc);
        let artist_words = Self::tokenize_words(&artist_lc);
        let canonical_artist_words = Self::tokenize_words(&canonical_artist_lc);

        let is_punctuation_title = title_words.is_empty();

        // Fail-closed floor: a match must clear this score AND the hard
        // identity gates below (artist agreement, duration sanity). A bare
        // title-overlap result (~score 4-10) previously slipped through and
        // played covers by unrelated artists. Raised from 14 to 22: scores in
        // the old 14–21 "low-confidence" band were logged-and-played anyway;
        // they now reject cleanly and fall through to the title-validated
        // yt-dlp search tier instead.
        const MIN_ACCEPT_SCORE: i32 = 22;
        let mut best: Option<&'a YtMusicSearchResult> = None;
        let mut best_score: i32 = MIN_ACCEPT_SCORE;

        for item in items {
            let item_title_lc = item.title.to_lowercase();
            let item_artist_lc = item.artist.to_lowercase();
            let item_album_lc = item.album.as_deref().map(|a| a.to_lowercase());
            let item_title_words = Self::tokenize_words(&item_title_lc);
            let item_artist_words = Self::tokenize_words(&item_artist_lc);
            let mut score: i32 = 0;
            let mut title_matched = false;
            // Hard identity gates (checked at candidacy time):
            let mut artist_gate_passed = true; // unknown target artist → cannot judge
            let mut hard_rejected = false;

            // ── Artist matching (word-level) ──────────────────────────────
            if !artist_words.is_empty() {
                let artist_coverage = Self::word_coverage(&artist_words, &item_artist_words);
                let canonical_coverage =
                    Self::word_coverage(&canonical_artist_words, &item_artist_words);
                let best_artist_coverage = artist_coverage.max(canonical_coverage);
                // Also check if artist name appears in the item title (e.g. "Artist - Song")
                let artist_in_title = Self::word_coverage(&artist_words, &item_title_words);
                let canonical_in_title =
                    Self::word_coverage(&canonical_artist_words, &item_title_words);
                let best_in_title = artist_in_title.max(canonical_in_title);

                if best_artist_coverage >= 0.8 {
                    score += 8; // Strong artist match
                } else if best_artist_coverage >= 0.5 || best_in_title >= 0.8 {
                    score += 4; // Partial artist match
                }

                // HARD GATE: when we know the requested artist, the candidate
                // must show meaningful agreement (in its artist field OR its
                // title, for "Artist - Song" uploads). Title-only similarity
                // is how covers by unrelated artists slip in.
                // Cross-script relaxation: Arabic request vs Latin candidate (or vice versa)
                // is a transliteration, not a mismatch — common for Fairuz/زياد etc.
                // An exact title match is also self-identifying even when uploader is a fan channel.
                let cross_artist = Self::is_cross_script(&artist_lc, &item_artist_lc);
                if cross_artist {
                    // Don't reject on artist alone; title must still prove itself
                    artist_gate_passed = true;
                } else {
                    artist_gate_passed = best_artist_coverage >= 0.5 || best_in_title >= 0.8;
                }
            }

            // ── Title matching (word-level Jaccard + coverage) ─────────────
            if !is_punctuation_title {
                // Strip common suffixes from item title for comparison
                // (e.g. "Song Title (Official Audio)" → compare core words)
                let item_core_words: Vec<String> = item_title_words
                    .iter()
                    .filter(|w| {
                        let w = w.as_str();
                        w != "official"
                            && w != "audio"
                            && w != "video"
                            && w != "music"
                            && w != "lyrics"
                            && w != "lyric"
                            && w != "hd"
                            && w != "hq"
                            && w != "mv"
                            && w != "visualizer"
                            && w != "visualiser"
                    })
                    .cloned()
                    .collect();

                // Check for exact normalized title match (highest confidence)
                let target_normalized: String = title_words.join(" ");
                let item_normalized: String = item_core_words.join(" ");
                if target_normalized == item_normalized && !target_normalized.is_empty() {
                    score += 25; // Exact match — massive bonus
                    title_matched = true;
                } else {
                    // Word-level coverage: what fraction of target words appear in candidate
                    let coverage = Self::word_coverage(&title_words, &item_core_words);
                    // Jaccard similarity: bidirectional overlap
                    let jaccard = Self::word_jaccard(&title_words, &item_core_words);

                    if coverage >= 1.0 {
                        // All target words present in candidate
                        score += 18;
                        title_matched = true;
                    } else if coverage >= 0.75 && jaccard >= 0.4 {
                        // Strong partial match (most words match)
                        score += (coverage * 15.0) as i32;
                        title_matched = true;
                    } else if coverage >= 0.5 && jaccard >= 0.3 {
                        // Moderate partial match
                        score += (coverage * 10.0) as i32;
                        title_matched = true;
                    }
                    // coverage < 0.5 → title_matched stays false
                }
            } else if is_punctuation_title {
                // If title is punctuation (e.g. "??"), check if album matches
                if let Some(ref alb) = album_lc {
                    if !alb.is_empty() {
                        let alb_words = Self::tokenize_words(alb);
                        let album_coverage = if !alb_words.is_empty() {
                            Self::word_coverage(&alb_words, &item_title_words).max(
                                item_album_lc.as_deref().map_or(0.0, |ia| {
                                    let ia_words = Self::tokenize_words(ia);
                                    Self::word_coverage(&alb_words, &ia_words)
                                }),
                            )
                        } else {
                            0.0
                        };
                        if album_coverage >= 0.5 {
                            score += 15;
                            title_matched = true;
                        }
                    }
                }
            }

            // ── Official source bonuses (only if title matched) ───────────
            if title_matched {
                if item_artist_lc.contains("topic")
                    || item_title_lc.contains("official audio")
                    || item_title_lc.contains("provided to youtube")
                    || item_title_lc.contains("official music video")
                    || item_title_lc.contains("official video")
                    || item_title_lc.contains("فيديو كليب")
                    || item_title_lc.contains("الأغنية الرسمية")
                    || item_title_lc.contains("كليب")
                {
                    score += 8;
                }
            } else {
                // Title did not match → heavily penalize
                score -= 30;
            }

            // ── Album cross-check (bonus when album matches) ──────────────
            if let Some(ref alb) = album_lc {
                if !alb.is_empty() {
                    if let Some(ref item_alb) = item_album_lc {
                        let alb_words = Self::tokenize_words(alb);
                        let item_alb_words = Self::tokenize_words(item_alb);
                        if !alb_words.is_empty() && !item_alb_words.is_empty() {
                            let alb_jaccard = Self::word_jaccard(&alb_words, &item_alb_words);
                            if alb_jaccard >= 0.5 {
                                score += 5;
                            }
                        }
                    }
                }
            }

            // ── Duration cross-validation ─────────────────────────────────
            if let (Some(expected), Some(actual)) = (target_duration_sec, item.duration_sec) {
                let diff = (expected as i32 - actual as i32).unsigned_abs();
                if diff <= 5 {
                    score += 3; // Very close duration — slight bonus
                } else if diff <= 15 {
                    // Acceptable tolerance (different masters, fade differences)
                } else if diff <= 30 {
                    score -= 5; // Suspicious — moderate penalty
                } else if diff <= 60 {
                    score -= 12; // Likely wrong version (extended mix, etc.)
                } else {
                    score -= 20; // Very different duration — almost certainly wrong
                                 // HARD SIGNAL: >90s divergence is never the same recording
                    if diff > 90 {
                        hard_rejected = true;
                    }
                }
            }

            // ── Live match reward if explicitly requested ──────────────────
            if title_lc.contains("live") && item_title_lc.contains("live") {
                score += 12;
            }

            // ── Penalty zone: unwanted variants ───────────────────────────
            if !title_lc.contains("beat")
                && (item_title_lc.contains("beat")
                    || item_title_lc.contains("type beat")
                    || item_title_lc.contains("prod by")
                    || item_title_lc.contains("prod."))
            {
                score -= 30;
            }
            if !title_lc.contains("karaoke") && item_title_lc.contains("karaoke") {
                score -= 30;
            }
            if !title_lc.contains("instrumental")
                && (item_title_lc.contains("instrumental")
                    || item_title_lc.contains("inst.")
                    || item_title_lc.contains("موسيقى فقط")
                    || item_title_lc.contains("بدون صوت"))
            {
                score -= 30;
            }
            if !title_lc.contains("remake") && item_title_lc.contains("remake") {
                score -= 25;
            }
            if !title_lc.contains("cover")
                && (item_title_lc.contains("cover") || item_title_lc.contains("كفر"))
            {
                score -= 25;
            }
            if !title_lc.contains("remix")
                && (item_title_lc.contains("remix") || item_title_lc.contains("ريمكس"))
            {
                score -= 20;
            }
            if !title_lc.contains("live") && item_title_lc.contains("live") {
                score -= 10;
            }
            if !title_lc.contains("slowed")
                && (item_title_lc.contains("slowed") || item_title_lc.contains("reverb"))
            {
                score -= 20;
            }

            // Exact title can override a weak artist mismatch (fan channel upload)
            let mut effective_gate = artist_gate_passed;
            if !effective_gate && title_matched {
                let target_norm = title_words.join(" ");
                let item_core_check: Vec<String> = item_title_words
                    .iter()
                    .filter(|w| {
                        let s = w.as_str();
                        s != "official"
                            && s != "audio"
                            && s != "video"
                            && s != "music"
                            && s != "lyrics"
                            && s != "lyric"
                            && s != "hd"
                            && s != "hq"
                            && s != "mv"
                            && s != "visualizer"
                            && s != "visualiser"
                    })
                    .cloned()
                    .collect();
                let item_norm = item_core_check.join(" ");
                if !target_norm.is_empty() && target_norm == item_norm {
                    effective_gate = true;
                } else if score >= 15 {
                    // Strong partial title (>0.5 coverage) with fan-channel artist
                    effective_gate = true;
                }
            }
            // Cross-script title (Arabic vs Latin transliteration) — word_coverage is 0 but may be same song
            // If we already relaxed artist due to cross-script, give cross-script title a second chance
            if Self::is_cross_script(&title_lc, &item_title_lc) && !title_matched && effective_gate
            {
                // Title penalty was -30, compensate +32 so cross-script transliteration can still pass
                // e.g. "Khalas" vs "خلاص" when artist already cross-script relaxed
                if score > -25 {
                    score += 32;
                }
            }
            if score > best_score && !hard_rejected && effective_gate {
                best_score = score;
                best = Some(item);
            }
        }

        if let Some(ref matched) = best {
            log::info!(
                "[rank_matches] BEST: '{}' by '{}' (score={}) for target '{}' by '{}'",
                matched.title,
                matched.artist,
                best_score,
                target_title,
                target_artist
            );
        } else {
            log::warn!(
                "[rank_matches] NO MATCH above threshold for '{}' by '{}' ({} candidates)",
                target_title,
                target_artist,
                items.len()
            );
        }

        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(s: &str) -> Vec<String> {
        YtMusicEngine::tokenize_words(s)
    }

    #[test]
    fn tokenize_lowercases_splits_on_punctuation_and_drops_single_letters() {
        assert_eq!(words("Hello, World! a"), vec!["hello", "world"]);
    }

    #[test]
    fn jaccard_is_one_for_equal_sets_zero_for_disjoint_and_a_third_for_one_shared_of_three() {
        assert_eq!(
            YtMusicEngine::word_jaccard(&words("blue static"), &words("static blue")),
            1.0
        );
        assert_eq!(
            YtMusicEngine::word_jaccard(&words("blue static"), &words("paper cut")),
            0.0
        );
        let third = YtMusicEngine::word_jaccard(&words("blue static"), &words("static drive"));
        assert!((third - 1.0 / 3.0).abs() < 1e-6, "{third}");
    }

    #[test]
    fn coverage_is_the_share_of_needle_words_found() {
        assert_eq!(
            YtMusicEngine::word_coverage(&words("blue static"), &words("blue static live")),
            1.0
        );
        assert_eq!(
            YtMusicEngine::word_coverage(&words("blue static"), &words("blue drive")),
            0.5
        );
        assert_eq!(YtMusicEngine::word_coverage(&[], &words("anything")), 1.0);
    }
}
