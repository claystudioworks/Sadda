//! Hot in-memory caches — Sonora port (P3).
//!
//! Mirrors Sonora's `crates/state/src/catalog.rs` `CatalogCache<T>` pattern:
//! `moka::future::Cache` for async dedup (`try_get_with`-style via
//! `get_with`) + short TTLs so the network stays the source of truth.
//!
//! Sadda keeps SQLite/disk for persistence; these caches are the hot path
//! that removes repeat InnerTube / googlevideo round-trips:
//!   - `search_songs` results (key = normalized query + filter, TTL 5 min)
//!   - resolved stream formats (key = video_id, TTL 6 h — replaces the
//!     per-play `probe_stream_url` + rustypipe re-resolve on cache hits)
//!   - explore charts / home sections (key = country + kind, TTL 30 min)
//!   - image bytes (key = url, TTL 1 h, cap ~2000 entries)

use std::sync::LazyLock;
use std::time::Duration;

static SEARCH_CACHE: LazyLock<moka::future::Cache<String, String>> = LazyLock::new(|| {
    moka::future::Cache::builder()
        .max_capacity(256)
        .time_to_live(Duration::from_secs(5 * 60))
        .build()
});

static STREAM_CACHE: LazyLock<moka::future::Cache<String, String>> = LazyLock::new(|| {
    moka::future::Cache::builder()
        .max_capacity(512)
        .time_to_live(Duration::from_secs(6 * 60 * 60))
        .build()
});

static HOME_CACHE: LazyLock<moka::future::Cache<String, String>> = LazyLock::new(|| {
    moka::future::Cache::builder()
        .max_capacity(64)
        .time_to_live(Duration::from_secs(30 * 60))
        .build()
});

static IMAGE_CACHE: LazyLock<moka::future::Cache<String, Vec<u8>>> = LazyLock::new(|| {
    moka::future::Cache::builder()
        .max_capacity(2000)
        .time_to_live(Duration::from_secs(60 * 60))
        .build()
});

/// Normalized search cache key (`query + filter`).
pub fn search_key(query: &str, filter: &str) -> String {
    format!("{}::{}", query.trim().to_lowercase(), filter)
}

pub async fn search_get(key: &str) -> Option<String> {
    SEARCH_CACHE.get(key).await
}

pub async fn search_insert(key: String, value: String) {
    SEARCH_CACHE.insert(key, value).await;
}

pub async fn stream_get(video_id: &str) -> Option<String> {
    STREAM_CACHE.get(video_id).await
}

pub async fn stream_insert(video_id: String, value: String) {
    STREAM_CACHE.insert(video_id, value).await;
}

pub async fn stream_invalidate(video_id: &str) {
    STREAM_CACHE.invalidate(video_id).await;
}

pub async fn home_get(key: &str) -> Option<String> {
    HOME_CACHE.get(key).await
}

pub async fn home_insert(key: String, value: String) {
    HOME_CACHE.insert(key, value).await;
}

pub async fn image_get(url: &str) -> Option<Vec<u8>> {
    IMAGE_CACHE.get(url).await
}

pub async fn image_insert(url: String, bytes: Vec<u8>) {
    IMAGE_CACHE.insert(url, bytes).await;
}

pub async fn image_invalidate_all() {
    IMAGE_CACHE.invalidate_all();
}
