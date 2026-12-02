//! Recommendation Engine — Rust side (§3–§6)
//! Implements aggregation, CBF, and lightweight CF without Python dependency.
//! Heavy ML (ALS full training, audio embeddings) is delegated to the Python
//! batch worker; this module provides the serving layer + fast local fallbacks.

use crate::db::{ArtistScoreRow, DatabaseManager, JumpBackInRow, PlayEventRow};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

// ──────────────────────────────────────────────────────────────────────
// Signal / decay helpers (spec §10)
// ──────────────────────────────────────────────────────────────────────

/// Base completion weight per spec §2.3.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn base_completion_weight(ms_played: i64, duration_ms: i64, skipped: bool) -> f64 {
    if skipped {
        -1.0
    } else {
        let pct = if duration_ms > 0 {
            ms_played as f64 / duration_ms as f64
        } else {
            0.0
        };
        if pct > 0.9 {
            1.0
        } else if pct > 0.5 {
            0.6
        } else {
            0.2
        }
    }
}

/// Full signal_weight including bonuses.
pub fn signal_weight(
    ms_played: i64,
    duration_ms: i64,
    skipped: bool,
    liked: bool,
    added_to_playlist: bool,
    followed: bool,
    repeat_count: i64,
) -> f64 {
    DatabaseManager::signal_weight(
        ms_played,
        duration_ms,
        skipped,
        liked,
        added_to_playlist,
        followed,
        repeat_count,
    )
}

// ──────────────────────────────────────────────────────────────────────
// 3. Behavioural / Aggregation (§3)
// ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct RecentsResponse {
    pub tracks: Vec<PlayEventRow>,
    pub generated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct FavouriteArtistsResponse {
    pub artists: Vec<ArtistScoreRow>,
    pub generated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct JumpBackInResponse {
    pub contexts: Vec<JumpBackInRow>,
    pub generated_at: String,
}

// ──────────────────────────────────────────────────────────────────────
// 4. Content-Based Filtering (§4)
// ──────────────────────────────────────────────────────────────────────

/// Cosine similarity between two f32 vectors. Returns 0 if zero-norm.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn cosine_sim(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    dot / (na.sqrt() * nb.sqrt())
}

/// Euclidean distance squared (for k-means).
fn euclidean_sq(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| (x - y) * (x - y)).sum()
}

/// Deterministic embedding derived from text hash when no audio model is
/// available (spec Option B: co-occurrence / metadata fallback).
/// Byte-identical to the TS `textEmbedding` in
/// `src/services/recommendation/contentBasedService.ts` so cross-layer scores
/// agree: FNV-ish `h*31+byte` seed hash, per-dim xorshift expansion, range
/// `[-1, 1]`, L2-normalized.
///
/// Canonical seeds (lowercased, `:::`-joined):
/// - track: `artist:::title:::album`
/// - artist: `name:::genres.join(',')`
pub fn text_embedding(seed: &str, dim: usize) -> Vec<f32> {
    let mut h: i32 = 0;
    for b in seed.bytes() {
        h = h.wrapping_mul(31).wrapping_add(b as i32);
    }
    let mut v = Vec::with_capacity(dim);
    for i in 0..dim {
        let mut x = (h ^ (i as i32).wrapping_mul(0x9e3779b9u32 as i32)) as u32;
        x ^= x.wrapping_shl(13);
        x ^= x.wrapping_shr(17);
        x ^= x.wrapping_shl(5);
        let f = ((x & 0xffff) as f32 / 32767.5) - 1.0;
        v.push(f);
    }
    // L2 normalize
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
    v.iter().map(|x| x / norm).collect()
}

/// Canonical track seed: `artist:::title:::album` (lowercased, trimmed).
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn track_seed(artist: &str, title: &str, album: &str) -> String {
    format!(
        "{}:::{}:::{}",
        artist.trim().to_lowercase(),
        title.trim().to_lowercase(),
        album.trim().to_lowercase()
    )
}

/// Canonical artist seed: `name:::genres.join(',')` (lowercased, trimmed).
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn artist_seed(name: &str, genres: &[&str]) -> String {
    format!(
        "{}:::{}",
        name.trim().to_lowercase(),
        genres.join(",").to_lowercase()
    )
}

/// Parse stored embedding JSON array or synthesize from seed text.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn parse_or_synthesize_embedding(
    stored: Option<&str>,
    fallback_seed: &str,
    dim: usize,
) -> Vec<f32> {
    if let Some(s) = stored {
        if let Ok(arr) = serde_json::from_str::<Vec<f32>>(s) {
            if arr.len() == dim {
                // ensure normalized
                let norm: f32 = arr.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
                return arr.iter().map(|x| x / norm).collect();
            }
        }
    }
    text_embedding(fallback_seed, dim)
}

// Precomputed nearest-neighbor lookup (spec §4.2)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct SimilarArtist {
    pub id: String,
    pub name: String,
    pub distance: f32,
}

/// Brute-force top-K nearest artists by embedding cosine (used to refresh
/// `artists_meta.related_artist_ids` in batch; serving reads the cached array).
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn nearest_artists_bruteforce(
    seed_id: &str,
    seed_emb: &[f32],
    candidates: &[(String, String, Vec<f32>)], // (id, name, emb)
    k: usize,
) -> Vec<SimilarArtist> {
    let mut scored: Vec<(f32, &String, &String)> = candidates
        .iter()
        .filter(|(id, _, _)| id != seed_id)
        .map(|(id, name, emb)| {
            let d = 1.0 - cosine_sim(seed_emb, emb); // cosine distance
            (d, id, name)
        })
        .collect();
    scored.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    scored
        .into_iter()
        .take(k)
        .map(|(distance, id, name)| SimilarArtist {
            id: id.clone(),
            name: name.clone(),
            distance,
        })
        .collect()
}

// ──────────────────────────────────────────────────────────────────────
// Top Mixes clustering (§3.2)
// ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopMix {
    pub index: usize,
    pub title: String,
    pub genre_tag: Option<String>,
    pub track_ids: Vec<String>,
    pub cover_url: Option<String>,
}

fn genre_to_label(genre: &str) -> String {
    let lower = genre.to_lowercase();
    match lower.as_str() {
        "new wave" | "new_wave" => "New Wave Mix".to_string(),
        "chill" | "ambient" | "chillhop" | "lofi" => "Chill Mix".to_string(),
        "hip hop" | "hip-hop" | "rap" => "Hip-Hop Mix".to_string(),
        "electronic" | "edm" | "house" | "techno" => "Electronic Mix".to_string(),
        "rock" | "indie" | "indie rock" => "Indie Mix".to_string(),
        "r&b" | "rnb" | "soul" => "R&B Mix".to_string(),
        "jazz" => "Jazz Mix".to_string(),
        "classical" => "Classical Mix".to_string(),
        "metal" => "Metal Mix".to_string(),
        "pop" => "Pop Mix".to_string(),
        _ => {
            let capitalized = genre
                .split_whitespace()
                .map(|w| {
                    let mut c = w.chars();
                    match c.next() {
                        None => String::new(),
                        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");
            format!("{} Mix", capitalized)
        }
    }
}

/// Simplified k-means (k-means++ init, 20 iterations). Returns cluster
/// assignments for each input point.
pub fn kmeans_assign(embeddings: &[Vec<f32>], k: usize) -> Vec<usize> {
    let n = embeddings.len();
    if n == 0 || k == 0 {
        return vec![];
    }
    let k = k.min(n);
    let dim = embeddings[0].len();
    // k-means++ style: first centroid = first point, others = farthest from existing
    let mut centroids: Vec<Vec<f32>> = Vec::with_capacity(k);
    centroids.push(embeddings[0].clone());
    while centroids.len() < k {
        let mut best_idx = 0usize;
        let mut best_dist = -1.0f32;
        for (idx, emb) in embeddings.iter().enumerate() {
            if centroids.iter().any(|c| c == emb) {
                continue;
            }
            let dmin: f32 = centroids
                .iter()
                .map(|c| euclidean_sq(emb, c))
                .fold(f32::INFINITY, |a, b| a.min(b));
            if dmin > best_dist {
                best_dist = dmin;
                best_idx = idx;
            }
        }
        centroids.push(embeddings[best_idx].clone());
    }

    let mut assignments = vec![0usize; n];
    for _ in 0..20 {
        // assign
        for (i, emb) in embeddings.iter().enumerate() {
            let mut best = 0usize;
            let mut best_d = f32::INFINITY;
            for (ci, cent) in centroids.iter().enumerate() {
                let d = euclidean_sq(emb, cent);
                if d < best_d {
                    best_d = d;
                    best = ci;
                }
            }
            assignments[i] = best;
        }
        // recompute centroids
        let mut sums = vec![vec![0.0f32; dim]; k];
        let mut counts = vec![0usize; k];
        for (emb, &a) in embeddings.iter().zip(assignments.iter()) {
            for d in 0..dim {
                sums[a][d] += emb[d];
            }
            counts[a] += 1;
        }
        for ci in 0..k {
            if counts[ci] > 0 {
                for d in 0..dim {
                    centroids[ci][d] = sums[ci][d] / counts[ci] as f32;
                }
            }
        }
    }
    assignments
}

/// Build Top Mixes from weighted top tracks (up to 200). Returns up to k mixes
/// each with up to 50 tracks: real cluster members + 30% fill-in nearest to centroid.
/// Caller supplies `track_ids`, `embeddings`, and `genre_tags` aligned by index;
/// plus a `candidate_pool` (CF/CBF fill-in candidates) also as track_ids+embeddings.
pub fn build_top_mixes(
    track_ids: Vec<String>,
    embeddings: Vec<Vec<f32>>,
    genre_tags: Vec<Option<String>>,
    candidate_pool: Vec<String>,
    candidate_embeddings: Vec<Vec<f32>>,
    k: usize,
) -> Vec<TopMix> {
    if track_ids.is_empty() {
        return vec![];
    }
    let k = k.clamp(1, 8).min(track_ids.len());
    let assignments = kmeans_assign(&embeddings, k);
    // Group indices by cluster
    let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
    for (idx, &c) in assignments.iter().enumerate() {
        clusters.entry(c).or_default().push(idx);
    }
    let mut mixes = Vec::new();
    // Precompute centroids per cluster
    for ci in 0..k {
        let member_indices = clusters.get(&ci).cloned().unwrap_or_default();
        if member_indices.is_empty() {
            continue;
        }
        // centroid
        let dim = embeddings[0].len();
        let mut centroid = vec![0.0f32; dim];
        for &mi in &member_indices {
            for d in 0..dim {
                centroid[d] += embeddings[mi][d];
            }
        }
        for d in 0..dim {
            centroid[d] /= member_indices.len() as f32;
        }
        // dominant genre
        let mut genre_counts: HashMap<String, usize> = HashMap::new();
        for &mi in &member_indices {
            if let Some(g) = &genre_tags[mi] {
                let key = g.trim().to_lowercase();
                if !key.is_empty() {
                    *genre_counts.entry(key).or_default() += 1;
                }
            }
        }
        let dominant = genre_counts
            .into_iter()
            .max_by_key(|(_, c)| *c)
            .map(|(g, _)| g);
        let title = dominant
            .as_deref()
            .map(genre_to_label)
            .unwrap_or_else(|| format!("Mix {}", ci + 1));

        // Build track list: real members first (keep original weight order)
        let mut mix_tracks: Vec<String> = member_indices
            .iter()
            .map(|&mi| track_ids[mi].clone())
            .collect();

        // Fill to ~50 with 30% new material nearest centroid, deduped
        let target = 50;
        let max_new = ((target as f32 * 0.3).round() as usize).max(5);
        let existing_set: HashSet<String> = mix_tracks.iter().cloned().collect();
        if candidate_pool.len() > 0 && mix_tracks.len() < target {
            let mut scored: Vec<(f32, &String)> = candidate_pool
                .iter()
                .zip(candidate_embeddings.iter())
                .filter(|(id, _)| !existing_set.contains(*id))
                .map(|(id, emb)| {
                    let d = euclidean_sq(&centroid, emb);
                    (d, id)
                })
                .collect();
            scored.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            for (_, cid) in scored.into_iter().take(max_new) {
                if mix_tracks.len() >= target {
                    break;
                }
                mix_tracks.push(cid.clone());
            }
        }
        mixes.push(TopMix {
            index: ci,
            title,
            genre_tag: dominant,
            track_ids: mix_tracks,
            cover_url: None,
        });
    }
    mixes.sort_by_key(|m| m.index);
    mixes
}

// ──────────────────────────────────────────────────────────────────────
// 5. Collaborative Filtering (§5)
// ──────────────────────────────────────────────────────────────────────

/// Lightweight co-occurrence similarity: given a sparse user→items map,
/// compute item-item cosine on TF-weighted co-occurrence vectors.
/// This is the Option B MVP that doesn't need ALS training — it uses behavior
/// to build embeddings purely from co-listening. Full ALS lives in batch/python.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn cooccurrence_item_similarity(
    user_item_weights: &HashMap<String, HashMap<String, f64>>, // user -> (track -> weight)
) -> HashMap<(String, String), f64> {
    // Build item -> sparse user vector (map user->weight)
    let mut item_users: HashMap<String, HashMap<String, f64>> = HashMap::new();
    for (user, items) in user_item_weights {
        for (track, &w) in items {
            item_users
                .entry(track.clone())
                .or_default()
                .insert(user.clone(), w);
        }
    }
    let items: Vec<String> = item_users.keys().cloned().collect();
    let mut sim: HashMap<(String, String), f64> = HashMap::new();
    for i in 0..items.len() {
        for j in (i + 1)..items.len() {
            let a = &items[i];
            let b = &items[j];
            let va = &item_users[a];
            let vb = &item_users[b];
            // cosine over common users (sparse)
            let mut dot = 0.0;
            let mut na = 0.0;
            let mut nb = 0.0;
            for (u, &wa) in va {
                na += wa * wa;
                if let Some(&wb) = vb.get(u) {
                    dot += wa * wb;
                }
            }
            for &wb in vb.values() {
                nb += wb * wb;
            }
            let cos = if na > 0.0 && nb > 0.0 {
                dot / (na.sqrt() * nb.sqrt())
            } else {
                0.0
            };
            if cos > 1e-9 {
                sim.insert((a.clone(), b.clone()), cos);
                sim.insert((b.clone(), a.clone()), cos);
            }
        }
    }
    sim
}

/// Predict scores for a user via item-based CF: sum(sim(track, candidate) * user_weight(track))
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn cf_predict_for_user(
    user_weights: &HashMap<String, f64>, // track->weight for target user
    item_sim: &HashMap<(String, String), f64>,
    all_tracks: &[String],
    filter_already_played: bool,
) -> Vec<(String, f64)> {
    let played_set: HashSet<&String> = if filter_already_played {
        user_weights.keys().collect()
    } else {
        HashSet::new()
    };
    let mut scores: HashMap<String, f64> = HashMap::new();
    for candidate in all_tracks {
        if played_set.contains(candidate) {
            continue;
        }
        let mut s = 0.0;
        for (played_track, &w) in user_weights {
            if let Some(&sim) = item_sim.get(&(played_track.clone(), candidate.clone())) {
                s += sim * w;
            }
        }
        if s > 1e-9 {
            scores.insert(candidate.clone(), s);
        }
    }
    let mut ranked: Vec<(String, f64)> = scores.into_iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    ranked
}

/// Blend: alpha*CF + (1-alpha)*CBF. Alpha grows with data volume 0.2→0.8
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn blend_alpha(play_count: usize) -> f64 {
    // after ~50 plays cap at 0.8, linear ramp from 0.2
    if play_count >= 50 {
        0.8
    } else {
        0.2 + 0.6 * (play_count as f64 / 50.0)
    }
}

pub fn blended_score(cf: f64, cbf: f64, alpha: f64) -> f64 {
    alpha * cf + (1.0 - alpha) * cbf
}

// ──────────────────────────────────────────────────────────────────────
// 6. Station / Queue generation (§4.4, §6)
// ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub struct StationSeed {
    pub artist: String,
    pub track_id: Option<String>,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StationQueueItem {
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub score: f64,
    pub source: String, // "cbf" | "cf" | "taste"
}

/// Build a station queue ~30 tracks blended per spec §4.4:
/// 0.5*CBF + 0.3*CF + 0.2*user_taste, shuffle-constrained (no same artist twice in 4).
pub fn build_station_queue(
    seed_artist: &str,
    cbf_candidates: Vec<(String, String, String, f64)>, // (track_id, title, artist, cbf_score normalized)
    cf_candidates: Vec<(String, String, String, f64)>,
    taste_candidates: Vec<(String, String, String, f64)>,
    alpha: f64,
) -> Vec<StationQueueItem> {
    // We already apply blend at candidate level; here we weight the three pools.
    // Normalize each pool's scores to 0..1 then combine.
    let normalize =
        |v: &Vec<(String, String, String, f64)>| -> HashMap<String, (String, String, f64)> {
            if v.is_empty() {
                return HashMap::new();
            }
            let max = v
                .iter()
                .map(|(_, _, _, s)| *s)
                .fold(0.0f64, |a, b| a.max(b))
                .max(1e-9);
            v.iter()
                .map(|(id, t, a, s)| (id.clone(), (t.clone(), a.clone(), s / max)))
                .collect()
        };
    let cbf_map = normalize(&cbf_candidates);
    let cf_map = normalize(&cf_candidates);
    let taste_map = normalize(&taste_candidates);

    let mut all_ids: HashSet<String> = HashSet::new();
    for (id, _, _, _) in &cbf_candidates {
        all_ids.insert(id.clone());
    }
    for (id, _, _, _) in &cf_candidates {
        all_ids.insert(id.clone());
    }
    for (id, _, _, _) in &taste_candidates {
        all_ids.insert(id.clone());
    }

    // blended pool score
    let mut scored: Vec<StationQueueItem> = all_ids
        .into_iter()
        .filter_map(|id| {
            let (title, artist) = cbf_map
                .get(&id)
                .map(|(t, a, _)| (t.clone(), a.clone()))
                .or_else(|| cf_map.get(&id).map(|(t, a, _)| (t.clone(), a.clone())))
                .or_else(|| taste_map.get(&id).map(|(t, a, _)| (t.clone(), a.clone())))?;
            let cbf = cbf_map.get(&id).map(|(_, _, s)| *s).unwrap_or(0.0);
            let cf = cf_map.get(&id).map(|(_, _, s)| *s).unwrap_or(0.0);
            let taste = taste_map.get(&id).map(|(_, _, s)| *s).unwrap_or(0.0);
            // intra-pool blend for CF vs CBF already captured by alpha; here the spec's station blend:
            // 0.5 CBF + 0.3 CF + 0.2 taste  (optionally tilt CBF/CF by alpha)
            let station_score = 0.5 * cbf + 0.3 * (alpha * cf + (1.0 - alpha) * cbf) + 0.2 * taste;
            // Back-fill blend with pure blended_score if CF/CBF both present
            let final_score = if cbf > 0.0 && cf > 0.0 {
                0.5 * blended_score(cf, cbf, alpha) + 0.2 * taste + 0.3 * cbf
            } else {
                station_score
            };
            let source = if cf > cbf && cf > taste {
                "cf"
            } else if taste > cbf {
                "taste"
            } else {
                "cbf"
            };
            Some(StationQueueItem {
                track_id: id,
                title,
                artist,
                score: final_score,
                source: source.to_string(),
            })
        })
        .collect();

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    // De-dupe artist window: greedy reorder — if next track repeats artist within last 3, defer it
    let mut queue: Vec<StationQueueItem> = Vec::new();
    let mut deferred: Vec<StationQueueItem> = Vec::new();
    let mut recent_artists: Vec<String> = Vec::new();
    for item in scored {
        // seed artist itself is allowed multiple times but spaced
        let lower = item.artist.to_lowercase();
        if recent_artists.iter().any(|r| r == &lower) {
            deferred.push(item);
            continue;
        }
        queue.push(item.clone());
        recent_artists.push(lower);
        if recent_artists.len() > 3 {
            recent_artists.remove(0);
        }
        if queue.len() >= 30 {
            break;
        }
    }
    // Fill remaining slots from deferred, still honoring the artist window
    // where possible: an item is placed only when its artist is not among
    // the last 3 placed. Cycles until a full pass makes no progress, then
    // appends whatever is left — spacing can be impossible (the deferred
    // pool may be a single artist), and the queue must always complete.
    let mut remaining = deferred;
    loop {
        let mut deferred_again: Vec<StationQueueItem> = Vec::new();
        let mut progressed = false;
        for item in remaining {
            if queue.len() >= 30 {
                deferred_again.push(item);
                continue;
            }
            let lower = item.artist.to_lowercase();
            if recent_artists.iter().any(|r| r == &lower) {
                deferred_again.push(item);
                continue;
            }
            recent_artists.push(lower);
            if recent_artists.len() > 3 {
                recent_artists.remove(0);
            }
            queue.push(item);
            progressed = true;
        }
        if !progressed {
            for item in deferred_again {
                if queue.len() >= 30 {
                    break;
                }
                queue.push(item);
            }
            break;
        }
        remaining = deferred_again;
    }
    // Ensure seed artist doesn't dominate: if many same-artist tracks, already window-limited
    let _ = seed_artist;
    queue
}

// ──────────────────────────────────────────────────────────────────────
// Shelf cache payload helpers (§7)
// ──────────────────────────────────────────────────────────────────────

/// Serialize a shelf payload as compact JSON for DB / Supabase cache.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn payload_json<T: Serialize>(items: &T) -> String {
    serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string())
}

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn hours_from_now_rfc3339(hours: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::hours(hours))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_signal_weight_skipped() {
        assert_eq!(
            signal_weight(1000, 200000, true, false, false, false, 0),
            -1.0
        );
    }
    #[test]
    fn test_signal_weight_completion() {
        assert!((signal_weight(190000, 200000, false, false, false, false, 0) - 1.0).abs() < 1e-9);
        assert!((signal_weight(120000, 200000, false, false, false, false, 0) - 0.6).abs() < 1e-9);
        assert!((signal_weight(20000, 200000, false, false, false, false, 0) - 0.2).abs() < 1e-9);
    }
    #[test]
    fn test_signal_weight_bonuses() {
        let w = signal_weight(190000, 200000, false, true, true, true, 4);
        // 1.0 + 2.0 + 1.5 + 1.0 + min(2.0,2) = 7.5
        assert!((w - 7.5).abs() < 1e-9);
    }
    #[test]
    fn test_cosine_identical() {
        let a = vec![1.0, 0.0, 0.0];
        let b = vec![1.0, 0.0, 0.0];
        assert!((cosine_sim(&a, &b) - 1.0).abs() < 1e-6);
    }
    #[test]
    fn test_blend_alpha() {
        assert!((blend_alpha(0) - 0.2).abs() < 1e-9);
        assert!((blend_alpha(25) - 0.5).abs() < 1e-9);
        assert!((blend_alpha(50) - 0.8).abs() < 1e-9);
        assert!((blend_alpha(100) - 0.8).abs() < 1e-9);
    }
    #[test]
    fn test_kmeans_trivial() {
        let emb = vec![
            vec![0.0, 0.0],
            vec![0.0, 1.0],
            vec![10.0, 10.0],
            vec![10.0, 11.0],
        ];
        let a = kmeans_assign(&emb, 2);
        // first two should share a cluster, last two share another
        assert_eq!(a[0], a[1]);
        assert_eq!(a[2], a[3]);
        assert_ne!(a[0], a[2]);
    }

    #[test]
    fn station_queue_fill_phase_keeps_artists_spaced() {
        // Score order: A1,B1,C1 queued; A2/A3/B2 deferred (their artists are
        // in the window); D1,E1 queue and drain the window.
        let mk = |id: &str, title: &str, artist: &str, s: f64| {
            (id.to_string(), title.to_string(), artist.to_string(), s)
        };
        let cbf = vec![
            mk("t1", "A1", "A", 1.00),
            mk("t2", "B1", "B", 0.95),
            mk("t3", "C1", "C", 0.90),
            mk("t4", "A2", "A", 0.85),
            mk("t5", "A3", "A", 0.80),
            mk("t6", "B2", "B", 0.75),
            mk("t7", "D1", "D", 0.70),
            mk("t8", "E1", "E", 0.65),
        ];
        let q = build_station_queue("A", cbf, vec![], vec![], 0.5);
        assert!(q.len() >= 7);
        // The fill phase must not put the deferred A2 and A3 back-to-back
        // when a non-A item is available to interleave.
        for w in q.windows(2) {
            assert_ne!(
                w[0].artist, w[1].artist,
                "adjacent same-artist pair: {} then {}",
                w[0].title, w[1].title
            );
        }
    }

    #[test]
    fn station_queue_fill_phase_terminates_when_spacing_is_impossible() {
        // Every candidate is the same artist: spacing is impossible by
        // pigeonhole, but the fill must still terminate and return them.
        let cbf: Vec<(String, String, String, f64)> = (0..6)
            .map(|i| {
                (
                    format!("t{i}"),
                    format!("T{i}"),
                    "A".to_string(),
                    1.0 - i as f64 * 0.01,
                )
            })
            .collect();
        let q = build_station_queue("A", cbf, vec![], vec![], 0.5);
        assert_eq!(q.len(), 6);
    }
}
