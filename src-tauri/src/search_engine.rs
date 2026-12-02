use crate::artist_resolver::{self, RawTrackInput};
use crate::models::{
    FusedTrack, FuzzyCorrection, SearchAlbum, SearchArtist, SearchStreamOption,
    SpotifyPlaylistResult, TopResultEntity, UnifiedSearchSectionedResponse,
};
use std::collections::{HashMap, HashSet};

/// Reference dictionary of popular artists & bands for high-confidence fuzzy correction.
static POPULAR_ARTIST_CORPUS: &[&str] = &[
    "Panchiko",
    "Death",
    "Death Metal",
    "Fairuz",
    "Majida El Roumi",
    "Umm Kulthum",
    "Abdel Halim Hafez",
    "Farid El Atrache",
    "Mohamed Abdel Wahab",
    "Warda",
    "Asmahan",
    "Ziad Rahbani",
    "Amr Diab",
    "Kadim Al Sahir",
    "Sherine",
    "Angham",
    "Nancy Ajram",
    "Elissa",
    "George Wassouf",
    "Wael Kfoury",
    "Tamer Hosny",
    "Hamaki",
    "Asala",
    "Mohamed Mounir",
    "Cairokee",
    "Autostrad",
    "Mashrou' Leila",
    "Jadal",
    "Faraj Suleiman",
    "Marcel Khalife",
    "The Beatles",
    "Pink Floyd",
    "Led Zeppelin",
    "Queen",
    "Radiohead",
    "Nirvana",
    "Arctic Monkeys",
    "The Strokes",
    "Coldplay",
    "Daft Punk",
    "Gorillaz",
    "Oasis",
    "Fleetwood Mac",
    "David Bowie",
    "Michael Jackson",
    "Taylor Swift",
    "Kendrick Lamar",
    "Drake",
    "The Weeknd",
    "Kanye West",
    "Eminem",
    "Travis Scott",
    "Frank Ocean",
    "Tyler, The Creator",
    "Lana Del Rey",
    "Billie Eilish",
    "Dua Lipa",
    "Mac DeMarco",
    "Tame Impala",
    "Deftones",
    "Slowdive",
    "My Bloody Valentine",
    "Cocteau Twins",
    "Alvvays",
    "Beach House",
    "Men I Trust",
    "Cigarettes After Sex",
];

/// Normalizes any text (Arabic and Latin) for fuzzy matching and token-based scoring.
/// - Strips Arabic harakat/tashkeel, unifies Alef, Yaa, Taa Marbuta, tatweel.
/// - Strips Latin accents/diacritics (é -> e, ü -> u, etc.).
/// - Removes punctuation, converts to lowercase, collapses whitespace.
pub fn normalize_query(input: &str) -> String {
    let mut normalized = String::with_capacity(input.len());

    for ch in input.chars() {
        match ch {
            // Arabic Alef variants -> plain Alef
            '\u{0622}' | '\u{0623}' | '\u{0625}' | '\u{0671}' => normalized.push('\u{0627}'),
            // Arabic Alif Maqsura -> Yaa
            '\u{0649}' => normalized.push('\u{064A}'),
            // Arabic Taa Marbuta -> Haa
            '\u{0629}' => normalized.push('\u{0647}'),
            // Arabic Tashkeel / Harakat -> skip
            '\u{064B}'..='\u{065F}' | '\u{0670}' => {}
            // Arabic Tatweel / Kashida -> skip
            '\u{0640}' => {}
            // Latin diacritics mapping
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'ā' | 'ą' => normalized.push('a'),
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ę' | 'ě' => normalized.push('e'),
            'í' | 'ì' | 'î' | 'ï' | 'ī' | 'ı' => normalized.push('i'),
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' | 'ō' | 'ő' => normalized.push('o'),
            'ú' | 'ù' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' => normalized.push('u'),
            'ý' | 'ÿ' => normalized.push('y'),
            'ñ' | 'ń' | 'ň' => normalized.push('n'),
            'ç' | 'ć' | 'č' => normalized.push('c'),
            'š' | 'ś' | 'ş' => normalized.push('s'),
            'ž' | 'ź' | 'ż' => normalized.push('z'),
            'ř' => normalized.push('r'),
            'ğ' => normalized.push('g'),
            'ł' => normalized.push('l'),
            'ß' => {
                normalized.push('s');
                normalized.push('s');
            }
            // Standardize punctuation, delimiters, symbols into single spaces
            '.' | ',' | ';' | ':' | '-' | '_' | '|' | '!' | '?' | '(' | ')' | '[' | ']' | '{'
            | '}' | '/' | '\\' | '~' | '•' | '«' | '»' | '"' | '\'' | '`' | '+' | '&' | '#'
            | '@' | '$' | '%' | '^' | '*' | '<' | '>' | '=' => {
                normalized.push(' ');
            }
            c => {
                for lc in c.to_lowercase() {
                    normalized.push(lc);
                }
            }
        }
    }

    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Tokenize normalized string into distinct words.
pub fn tokenize(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Minimum whole-query similarity for a "Did you mean" suggestion.
const CORRECTION_MIN_SIMILARITY: f32 = 0.78;

/// When the best result already matches the query this well (token relevance),
/// the query is not a typo and no "Did you mean" is offered.
const CORRECTION_STRONG_RESULT_RELEVANCE: f32 = 0.75;

/// Whether `cand` could be a misspelling-fix of `query` rather than a
/// different search. Both are normalized. Rejects candidates with a different
/// word count ("pink floyd time" is not a typo of "Pink Floyd"), candidates
/// where one is a prefix of the other (the user is extending or still typing
/// the query: "drakeo" / "drake", "adele hello" / "adele hell"), and
/// candidates of very different length.
fn is_comparable_correction(norm_q: &str, norm_cand: &str) -> bool {
    if norm_q.split(' ').count() != norm_cand.split(' ').count() {
        return false;
    }
    if norm_q.starts_with(norm_cand) || norm_cand.starts_with(norm_q) {
        return false;
    }
    let (lq, lc) = (norm_q.chars().count(), norm_cand.chars().count());
    lq.min(lc) as f32 / lq.max(lc) as f32 >= 0.75
}

/// Finds a fuzzy typo correction for a query against the known artist corpus
/// and extra candidates (search history, artist names returned for the query).
/// Example: "pinchako" -> "Panchiko".
///
/// This only proposes a correction; callers must never silently search the
/// corrected query instead of what the user typed.
pub fn find_fuzzy_correction(
    query: &str,
    extra_candidates: Option<&[String]>,
) -> Option<FuzzyCorrection> {
    let norm_q = normalize_query(query);
    if norm_q.chars().count() < 3 {
        return None;
    }

    let corpus = POPULAR_ARTIST_CORPUS.iter().copied();
    let extras = extra_candidates
        .unwrap_or_default()
        .iter()
        .map(String::as_str);

    let mut best_match: Option<(&str, f32)> = None;
    for candidate in corpus.chain(extras) {
        let norm_cand = normalize_query(candidate);
        if norm_cand == norm_q {
            // The query is itself a known name: nothing to correct.
            return None;
        }
        if !is_comparable_correction(&norm_q, &norm_cand) {
            continue;
        }

        let jaro = strsim::jaro_winkler(&norm_q, &norm_cand) as f32;
        let lev_norm = strsim::normalized_damerau_levenshtein(&norm_q, &norm_cand) as f32;
        let combined_sim = jaro.max((jaro * 0.6) + (lev_norm * 0.4));

        if combined_sim >= CORRECTION_MIN_SIMILARITY
            && best_match.is_none_or(|(_, best)| combined_sim > best)
        {
            best_match = Some((candidate, combined_sim));
        }
    }

    best_match.map(|(name, sim)| {
        let confidence = if sim >= 0.90 {
            "high"
        } else if sim >= 0.84 {
            "medium"
        } else {
            "low"
        };
        FuzzyCorrection {
            original_query: query.to_string(),
            corrected_query: name.to_string(),
            similarity: sim,
            confidence: confidence.to_string(),
        }
    })
}

/// Token-based fuzzy relevance scoring.
/// Evaluates query token coverage, best-token similarity, and word sequence alignment.
/// Returns a score between 0.0 and 1.0.
pub fn calculate_token_relevance(
    query: &str,
    target_title: &str,
    target_artist: Option<&str>,
) -> f32 {
    let norm_q = normalize_query(query);
    let q_tokens = tokenize(&norm_q);
    if q_tokens.is_empty() {
        return 0.0;
    }

    let norm_title = normalize_query(target_title);
    let title_tokens = tokenize(&norm_title);

    let norm_artist = target_artist.map(normalize_query).unwrap_or_default();
    let artist_tokens = tokenize(&norm_artist);

    let mut all_target_tokens = title_tokens.clone();
    all_target_tokens.extend(artist_tokens.clone());

    if all_target_tokens.is_empty() {
        return 0.0;
    }

    // 1. Direct full-phrase matches
    if norm_title == norm_q || norm_artist == norm_q {
        return 1.0;
    }
    let combined_full = format!("{} {}", norm_artist, norm_title);
    if combined_full == norm_q || format!("{} {}", norm_title, norm_artist) == norm_q {
        return 1.0;
    }

    // 2. Token-level fuzzy alignment
    let mut total_token_sim = 0.0;

    for q_tok in &q_tokens {
        let mut best_sim = 0.0f32;

        for t_tok in &title_tokens {
            let sim = token_similarity(q_tok, t_tok);
            if sim > best_sim {
                best_sim = sim;
            }
        }

        for a_tok in &artist_tokens {
            let sim = token_similarity(q_tok, a_tok);
            if sim > best_sim {
                best_sim = sim;
            }
        }

        total_token_sim += best_sim;
    }

    // Coverage: proportion of query tokens found in the target
    let coverage = total_token_sim / (q_tokens.len() as f32);

    // Hard penalty for low coverage (e.g. "death metal" on "death" only has 50% coverage)
    let coverage_factor = if coverage < 0.6 {
        coverage * 0.5
    } else if coverage < 0.99 {
        coverage * 0.85
    } else {
        1.0
    };

    // 3. Substring / Prefix bonuses
    let mut bonus = 0.0;
    if norm_title.starts_with(&norm_q) || norm_artist.starts_with(&norm_q) {
        bonus += 0.15;
    } else if norm_title.contains(&norm_q) || norm_artist.contains(&norm_q) {
        bonus += 0.10;
    }

    // 4. Token order bonus: check if query tokens appear in title/artist in sequential order
    if q_tokens.len() >= 2
        && (contains_subsequence(&title_tokens, &q_tokens)
            || contains_subsequence(&artist_tokens, &q_tokens))
    {
        bonus += 0.10;
    }

    ((coverage_factor * 0.75) + bonus).clamp(0.0, 1.0)
}

/// Computes similarity between two individual tokens.
fn token_similarity(q: &str, t: &str) -> f32 {
    if q == t {
        return 1.0;
    }
    if t.starts_with(q) || q.starts_with(t) {
        let len_ratio = (q.len().min(t.len()) as f32) / (q.len().max(t.len()) as f32);
        return 0.85 + (0.15 * len_ratio);
    }
    let jaro = strsim::jaro_winkler(q, t) as f32;
    if jaro >= 0.80 {
        return jaro;
    }
    let lev_norm = strsim::normalized_damerau_levenshtein(q, t) as f32;
    if lev_norm >= 0.75 {
        return lev_norm;
    }
    0.0
}

/// Checks if sub occurs in main in the same sequential order.
fn contains_subsequence(main: &[String], sub: &[String]) -> bool {
    if sub.len() > main.len() {
        return false;
    }
    let mut sub_idx = 0;
    for m in main {
        if sub_idx < sub.len() && token_similarity(&sub[sub_idx], m) >= 0.85 {
            sub_idx += 1;
        }
    }
    sub_idx == sub.len()
}

/// Log-scale popularity normalization to 0.0 .. 1.0.
pub fn normalize_popularity(
    explicit_pop_0_to_100: Option<u32>,
    followers_or_listeners: Option<u64>,
    play_count: Option<u64>,
) -> f32 {
    if let Some(pop) = explicit_pop_0_to_100 {
        return (pop as f32 / 100.0).clamp(0.0, 1.0);
    }
    if let Some(listeners) = followers_or_listeners {
        if listeners > 0 {
            let log_val = (listeners as f64 + 1.0).log10();
            return ((log_val / 7.0) as f32).clamp(0.0, 1.0);
        }
    }
    if let Some(plays) = play_count {
        if plays > 0 {
            let log_val = (plays as f64 + 1.0).log10();
            return ((log_val / 8.0) as f32).clamp(0.0, 1.0);
        }
    }
    // Baseline score for verified items without metric
    0.45
}

/// Exact match boost helper.
pub fn calculate_exact_boost(query: &str, title: &str, artist: Option<&str>) -> f32 {
    let norm_q = normalize_query(query);
    let norm_t = normalize_query(title);
    let norm_a = artist.map(normalize_query).unwrap_or_default();

    if norm_t == norm_q || norm_a == norm_q {
        return 1.0;
    }
    if norm_t.starts_with(&norm_q) || norm_a.starts_with(&norm_q) {
        return 0.6;
    }
    if norm_t.contains(&norm_q) || norm_a.contains(&norm_q) {
        return 0.35;
    }
    0.0
}

/// Platform source trust weight:
/// - Spotify / Apple / Verified Official: 1.0
/// - Deezer / iTunes / Verified MusicBrainz: 0.90
/// - YouTube Music official: 0.75
/// - Local library track: 0.80
/// - SoundCloud verified / database: 0.85
/// - SoundCloud generic upload: 0.50
pub fn calculate_source_trust(source_platform: Option<&str>, artist_confidence: f32) -> f32 {
    let p = source_platform.unwrap_or("youtube").to_lowercase();
    if p.starts_with("sp") || p.contains("spotify") || p.contains("apple") {
        1.0
    } else if p.contains("deezer") || p.contains("itunes") || p.contains("dz_") || p.contains("it_")
    {
        0.90
    } else if p.contains("local") {
        0.80
    } else if p.contains("yt") || p.contains("youtube") {
        0.75
    } else if p.contains("soundcloud") || p.contains("sc_") {
        if artist_confidence >= 0.85 {
            0.85
        } else {
            0.50
        }
    } else {
        0.70
    }
}

/// Master composite scoring function:
/// Score = (0.45 * text_relevance) + (0.25 * popularity) + (0.15 * exact_match_boost) + (0.10 * type_priority) + (0.05 * source_trust)
pub fn compute_composite_score(
    text_relevance: f32,
    popularity: f32,
    exact_match_boost: f32,
    type_priority: f32,
    source_trust: f32,
) -> f32 {
    let score = (0.45 * text_relevance)
        + (0.25 * popularity)
        + (0.15 * exact_match_boost)
        + (0.10 * type_priority)
        + (0.05 * source_trust);

    (score * 100.0).clamp(0.0, 100.0)
}

/// Deduplicate candidate tracks across sources (Deezer, YouTube, SoundCloud, Spotify, Apple)
/// before ranking. Groups tracks by canonical (normalized_artist, normalized_title).
pub fn deduplicate_and_fuse_candidates(
    raw_tracks: Vec<RawTrackInput>,
    query: &str,
) -> Vec<FusedTrack> {
    let canonical_entities = artist_resolver::resolve_tracks_identities(raw_tracks);
    let mut fused_map: HashMap<String, FusedTrack> = HashMap::new();

    for entity in canonical_entities {
        let norm_artist = normalize_query(&entity.canonical_artist);
        let norm_title = normalize_query(&entity.canonical_title);
        let fusion_key = format!("{}:::{}", norm_artist, norm_title);

        let platform = entity
            .source_platform
            .clone()
            .unwrap_or_else(|| "youtube".to_string());
        let track_id = entity
            .id
            .clone()
            .unwrap_or_else(|| format!("{}_{}", platform, norm_title));

        let duration_sec = entity.duration_sec.unwrap_or(210);
        let mins = duration_sec / 60;
        let secs = duration_sec % 60;
        let dur_str = format!("{}:{:02}", mins, secs);

        let stream_opt = SearchStreamOption {
            platform: platform.clone(),
            audio_url: entity.audio_url.clone(),
            id: Some(track_id.clone()),
        };

        if let Some(existing) = fused_map.get_mut(&fusion_key) {
            // Upgrade artist/title if incoming entity has higher confidence
            if entity.artist_confidence > existing.artist_confidence {
                existing.a = entity.canonical_artist.clone();
                existing.canonical_artist = entity.canonical_artist;
                existing.artist_confidence = entity.artist_confidence;
                existing.confidence_score = entity.artist_confidence;
                existing.confidence = Some(entity.confidence);
                existing.artist_source = Some(entity.artist_source);
            }

            // Upgrade cover art if current is missing or low quality
            let is_incoming_hi_res = entity
                .cover_url
                .as_ref()
                .map(|c| !c.contains("hqdefault.jpg"))
                .unwrap_or(false);
            let is_existing_low_res = existing
                .cover_url
                .as_ref()
                .map(|c| c.contains("hqdefault.jpg"))
                .unwrap_or(true);

            if (is_existing_low_res && is_incoming_hi_res) || existing.cover_url.is_none() {
                existing.cover_url = entity.cover_url;
            }

            // Merge stream options
            if !existing
                .source_streams
                .iter()
                .any(|s| s.platform == platform && s.audio_url == stream_opt.audio_url)
            {
                existing.source_streams.push(stream_opt);
            }

            // Fill missing audio URL
            if existing.audio_url.is_none() && entity.audio_url.is_some() {
                existing.audio_url = entity.audio_url;
            }
            // Ids only make sense with the platform the fused row plays from.
            if existing.links.is_empty()
                && !entity.links.is_empty()
                && existing.source_platform.as_deref() == Some(platform.as_str())
            {
                existing.links = entity.links.clone();
            }
            if existing.album.is_none() && entity.album.is_some() {
                existing.album = entity.album;
            }
        } else {
            let initial = FusedTrack {
                id: Some(track_id),
                t: entity.canonical_title.clone(),
                a: entity.canonical_artist.clone(),
                d: dur_str,
                album: entity.album,
                duration_sec: Some(duration_sec),
                cover_url: entity.cover_url,
                audio_url: entity.audio_url,
                canonical_artist: entity.canonical_artist,
                canonical_title: entity.canonical_title,
                artist_confidence: entity.artist_confidence,
                confidence_score: entity.artist_confidence,
                confidence: Some(entity.confidence),
                artist_source: Some(entity.artist_source),
                source_platform: Some(platform),
                source_streams: vec![stream_opt],
                popularity: None,
                relevance_score: 0.0,
                lyrics: None,
                links: entity.links,
            };
            fused_map.insert(fusion_key, initial);
        }
    }

    // Score all deduplicated tracks
    let mut scored_tracks: Vec<FusedTrack> = fused_map
        .into_values()
        .map(|mut track| {
            let text_rel = calculate_token_relevance(query, &track.t, Some(&track.a));
            let pop = normalize_popularity(track.popularity, None, None);
            let exact = calculate_exact_boost(query, &track.t, Some(&track.a));
            let type_p = 0.70; // Song baseline type priority
            let trust =
                calculate_source_trust(track.source_platform.as_deref(), track.artist_confidence);

            let score = compute_composite_score(text_rel, pop, exact, type_p, trust);
            track.relevance_score = score;
            track
        })
        .collect();

    // Sort descending by composite score
    scored_tracks.sort_by(|a, b| {
        b.relevance_score
            .partial_cmp(&a.relevance_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    scored_tracks
}

/// "Did you mean" for a finished search. Offered only when the results are
/// weak: if any returned artist, track or album already matches the query
/// well, the query was not a typo. Artist names the providers returned (their
/// own spelling correction often finds the right artist) join the history as
/// correction candidates.
fn suggest_correction(
    query: &str,
    tracks: &[FusedTrack],
    artists: &[SearchArtist],
    albums: &[SearchAlbum],
    extra_history: Option<&[String]>,
) -> Option<FuzzyCorrection> {
    let best_relevance = artists
        .iter()
        .map(|a| calculate_token_relevance(query, &a.name, None))
        .chain(
            tracks
                .iter()
                .take(10)
                .map(|t| calculate_token_relevance(query, &t.t, Some(&t.a))),
        )
        .chain(
            albums
                .iter()
                .map(|alb| calculate_token_relevance(query, &alb.name, Some(&alb.artist))),
        )
        .fold(0.0f32, f32::max);
    if best_relevance >= CORRECTION_STRONG_RESULT_RELEVANCE {
        return None;
    }

    let mut candidates: Vec<String> = extra_history.unwrap_or_default().to_vec();
    candidates.extend(artists.iter().map(|a| a.name.clone()));
    find_fuzzy_correction(query, Some(&candidates))
}

/// Builds the sectioned result hierarchy: Top Result, Top Artists, Top Songs, Top Albums.
pub fn assemble_sectioned_search(
    query: &str,
    tracks: Vec<FusedTrack>,
    mut artists: Vec<SearchArtist>,
    mut albums: Vec<SearchAlbum>,
    playlist: Option<SpotifyPlaylistResult>,
    extra_history: Option<&[String]>,
) -> UnifiedSearchSectionedResponse {
    let norm_q = normalize_query(query);

    // 1. Fuzzy typo detection
    let did_you_mean = suggest_correction(query, &tracks, &artists, &albums, extra_history);

    // 2. Score and sort artists
    for art in &mut artists {
        let text_rel = calculate_token_relevance(query, &art.name, None);
        let pop = normalize_popularity(art.popularity, art.followers, None);
        let exact = calculate_exact_boost(query, &art.name, None);
        let type_p = 1.00; // Artist high type priority for direct artist search
        let trust = 0.90;

        art.score = compute_composite_score(text_rel, pop, exact, type_p, trust);
    }
    artists.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // 3. Score and sort albums
    for alb in &mut albums {
        let text_rel = calculate_token_relevance(query, &alb.name, Some(&alb.artist));
        let pop = 0.50;
        let exact = calculate_exact_boost(query, &alb.name, Some(&alb.artist));
        let type_p = 0.85; // Album type priority
        let trust = 0.85;

        alb.score = compute_composite_score(text_rel, pop, exact, type_p, trust);
    }
    albums.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Deduplicate artists by name
    let mut seen_artists = HashSet::new();
    artists.retain(|a| {
        let key = normalize_query(&a.name);
        seen_artists.insert(key)
    });

    // Deduplicate albums by name + artist
    let mut seen_albums = HashSet::new();
    albums.retain(|a| {
        let key = format!(
            "{}:::{}",
            normalize_query(&a.artist),
            normalize_query(&a.name)
        );
        seen_albums.insert(key)
    });

    // 4. Select the definitive "Top Result"
    let top_result = if let Some(pl) = playlist {
        Some(TopResultEntity::Playlist(pl))
    } else {
        let best_artist = artists
            .first()
            .map(|a| (a.score, TopResultEntity::Artist(a.clone())));
        let best_track = tracks
            .first()
            .map(|t| (t.relevance_score, TopResultEntity::Track(t.clone())));
        let best_album = albums
            .first()
            .map(|alb| (alb.score, TopResultEntity::Album(alb.clone())));

        let mut candidates = Vec::new();
        if let Some(a) = best_artist {
            candidates.push(a);
        }
        if let Some(t) = best_track {
            candidates.push(t);
        }
        if let Some(alb) = best_album {
            candidates.push(alb);
        }

        candidates
            .sort_by(|(s1, _), (s2, _)| s2.partial_cmp(s1).unwrap_or(std::cmp::Ordering::Equal));
        candidates.into_iter().next().map(|(_, entity)| entity)
    };

    // Trim sections to rich Spotify/Apple proportions:
    // Artists: top 12
    // Tracks: top 50
    // Albums: top 24
    let top_artists = artists.into_iter().take(12).collect();
    let top_tracks = tracks.into_iter().take(50).collect();
    let top_albums = albums.into_iter().take(24).collect();

    UnifiedSearchSectionedResponse {
        query: query.to_string(),
        normalized_query: norm_q,
        top_result,
        artists: top_artists,
        tracks: top_tracks,
        albums: top_albums,
        did_you_mean,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_query() {
        assert_eq!(normalize_query("Panchiko!"), "panchiko");
        assert_eq!(
            normalize_query("فيروز - سألوني الناس"),
            "فيروز سالوني الناس"
        );
        assert_eq!(normalize_query("Björk - Jóga"), "bjork joga");
    }

    #[test]
    fn test_fuzzy_correction_pinchako_to_panchiko() {
        let correction = find_fuzzy_correction("pinchako", None);
        assert!(correction.is_some());
        let corr = correction.unwrap();
        assert_eq!(corr.corrected_query, "Panchiko");
        assert!(corr.similarity >= 0.80);
    }

    #[test]
    fn test_fuzzy_correction_same_length_typo() {
        let corr = find_fuzzy_correction("radiohaed", None).expect("typo should be corrected");
        assert_eq!(corr.corrected_query, "Radiohead");
    }

    #[test]
    fn test_no_correction_for_artist_plus_song_queries() {
        for q in [
            "pink floyd time",
            "coldplay yellow",
            "the weeknd blinding lights",
            "queen bohemian",
            "drake hotline",
            "oasis wonderwall",
            "death grips",
            "drakeo",
            "queens of the stone age",
        ] {
            let corr = find_fuzzy_correction(q, None);
            assert!(
                corr.is_none(),
                "'{}' is not a typo, got did-you-mean {:?}",
                q,
                corr.map(|c| c.corrected_query)
            );
        }
    }

    #[test]
    fn test_no_correction_to_history_prefix() {
        let history = vec!["adele hell".to_string(), "taylor swift".to_string()];
        assert!(find_fuzzy_correction("adele hello", Some(&history)).is_none());
        assert!(find_fuzzy_correction("taylor swift love story", Some(&history)).is_none());
    }

    fn fused(title: &str, artist: &str) -> FusedTrack {
        FusedTrack {
            t: title.into(),
            a: artist.into(),
            ..Default::default()
        }
    }

    fn artist(name: &str) -> SearchArtist {
        SearchArtist {
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn test_did_you_mean_only_when_results_are_weak() {
        // Weak results for a misspelling -> suggestion.
        let weak = assemble_sectioned_search(
            "pinchako",
            vec![fused("Laputa", "Panchiko")],
            vec![],
            vec![],
            None,
            None,
        );
        assert_eq!(
            weak.did_you_mean.map(|c| c.corrected_query).as_deref(),
            Some("Panchiko")
        );

        // A result that already matches the query -> the query was meant.
        let strong = assemble_sectioned_search(
            "pinchako",
            vec![fused("Pinchako", "Some Artist")],
            vec![],
            vec![],
            None,
            None,
        );
        assert!(strong.did_you_mean.is_none());
    }

    #[test]
    fn test_did_you_mean_uses_returned_artist_names() {
        // "Mitski" is not in the static corpus; the provider returned it.
        let res =
            assemble_sectioned_search("mitksi", vec![], vec![artist("Mitski")], vec![], None, None);
        assert_eq!(
            res.did_you_mean.map(|c| c.corrected_query).as_deref(),
            Some("Mitski")
        );
    }

    #[test]
    fn test_death_metal_does_not_prefer_death_band() {
        let query = "death metal";

        // Band named "Death"
        let rel_death = calculate_token_relevance(query, "Crystal Mountain", Some("Death"));
        // Song or Album named "Death Metal"
        let rel_death_metal = calculate_token_relevance(query, "Death Metal", Some("Possessed"));

        // "Death Metal" must score significantly higher than single word "Death"
        assert!(
            rel_death_metal > rel_death,
            "Death Metal ({}) must rank higher than Death alone ({})",
            rel_death_metal,
            rel_death
        );
    }

    #[test]
    fn test_pre_ranking_deduplication() {
        let raw1 = RawTrackInput {
            id: Some("yt_123".into()),
            title: "D>E>A>T>H>M>E>T>A>L".into(),
            artist: "Panchiko".into(),
            album: None,
            cover_url: Some("https://i.ytimg.com/vi/123/hqdefault.jpg".into()),
            audio_url: None,
            duration_sec: Some(264),
            source_platform: Some("youtube".into()),
            links: crate::models::TrackLinks {
                artist_id: Some("UCpanchiko".into()),
                ..Default::default()
            },
        };

        let raw2 = RawTrackInput {
            id: Some("sp_456".into()),
            title: "D>E>A>T>H>M>E>T>A>L".into(),
            artist: "Panchiko".into(),
            album: Some("D>E>A>T>H>M>E>T>A>L".into()),
            cover_url: Some("https://i.scdn.co/image/hires.jpg".into()),
            audio_url: None,
            duration_sec: Some(264),
            source_platform: Some("spotify".into()),
            links: Default::default(),
        };

        let fused = deduplicate_and_fuse_candidates(vec![raw1, raw2], "panchiko deathmetal");
        assert_eq!(
            fused.len(),
            1,
            "Duplicate tracks from Spotify and YouTube should be fused into 1"
        );
        assert_eq!(
            fused[0].source_streams.len(),
            2,
            "Fused track should preserve both stream options"
        );
        assert_eq!(
            fused[0].cover_url,
            Some("https://i.scdn.co/image/hires.jpg".into()),
            "Should upgrade cover to high-res Spotify image"
        );
        // raw1 (YouTube) was first in, so the fused row plays from YouTube and
        // keeps that row's channel id.
        assert_eq!(fused[0].links.artist_id.as_deref(), Some("UCpanchiko"));
    }
}
