use chrono::{DateTime, Utc};
use log::{debug, warn};
use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// googlevideo stream URLs expire roughly 6 hours after resolution. Re-resolve
/// before that window so the cache never serves a dead (403) URL.
const STREAM_URL_TTL_SECS: i64 = 5 * 3600;

pub struct DatabaseManager {
    conn: Mutex<Connection>,
}

impl DatabaseManager {
    pub fn init(app_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&app_dir).ok();
        let db_path = app_dir.join("sadda_source_matches.db");
        let conn = Connection::open(&db_path)?;

        // Credential-hardening parity with Sonora `credentials.rs::secure`:
        // app_settings may hold OAuth tokens (spotify_*), so restrict the DB
        // file to the owning user on Unix. Best-effort — a filesystem that
        // refuses (or a Windows ACL) must not fail startup.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            if let Err(e) =
                std::fs::set_permissions(&db_path, std::fs::Permissions::from_mode(0o600))
            {
                warn!("[DB] cannot restrict {} to 0600: {}", db_path.display(), e);
            }
        }

        // WAL mode prevents corruption on force-quit mid-write and allows concurrent readers (V5)
        // Perf F10: page cache, mmap + busy timeout sized for a music library;
        // temp tables in RAM; query-planner stats refreshed on every open so
        // new indexes are actually used (PRAGMA optimize is the documented
        // periodic call — app start qualifies).
        let _ = conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; PRAGMA busy_timeout=5000;");
        let _ = conn.execute_batch("PRAGMA optimize;");
        // Prune expired stream cache rows left behind by TTL-only read path (V5)
        let cutoff = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
            - STREAM_URL_TTL_SECS;
        let _ = conn.execute(
            "DELETE FROM source_match_cache WHERE created_at < ?1;",
            params![cutoff],
        );

        conn.execute(
            "CREATE TABLE IF NOT EXISTS source_match_cache (
                track_key TEXT PRIMARY KEY,
                track_title TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                audio_url TEXT NOT NULL,
                http_headers TEXT DEFAULT '',
                created_at INTEGER NOT NULL
            );",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                val TEXT NOT NULL
            );",
            [],
        )?;

        // Perf F12: account-scoped heavy-payload store (v1). Playlists and
        // other multi-MB JSON live here instead of localStorage/app_settings
        // (existing tables untouched; IF NOT EXISTS is this file's migration
        // convention).
        conn.execute(
            "CREATE TABLE IF NOT EXISTS kv_store (
                user_id TEXT NOT NULL,
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, key)
            );",
            [],
        )?;

        // Shelf snapshots (Sonora `state/src/snapshot.rs` parity): what a
        // provider's shelf looked like at the end of its last successful load.
        // Keyed by (provider, kind, part) mirroring Sonora's `provider/starred-songs`
        // style keys; dropping a provider forgets it (sign-out semantics).
        conn.execute(
            "CREATE TABLE IF NOT EXISTS shelf_snapshots (
                provider TEXT NOT NULL,
                kind TEXT NOT NULL,
                part TEXT NOT NULL,
                data TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (provider, kind, part)
            );",
            [],
        )?;

        // Migrate older databases that lack the http_headers column.
        let _ = conn.execute(
            "ALTER TABLE source_match_cache ADD COLUMN http_headers TEXT DEFAULT '';",
            [],
        );

        // Migrate older databases that lack the source column (quality badge).
        let _ = conn.execute(
            "ALTER TABLE source_match_cache ADD COLUMN source_label TEXT DEFAULT '';",
            [],
        );

        // ── Recommendation Engine tables (§2) ─────────────────────────────
        conn.execute(
            "CREATE TABLE IF NOT EXISTS play_events (
                id              TEXT PRIMARY KEY,
                user_id         TEXT NOT NULL DEFAULT 'local_user',
                track_id        TEXT NOT NULL,
                track_title     TEXT NOT NULL DEFAULT '',
                artist_name     TEXT NOT NULL DEFAULT '',
                album_id        TEXT,
                source          TEXT NOT NULL DEFAULT 'unknown',
                started_at      TEXT NOT NULL,
                ms_played       INTEGER NOT NULL DEFAULT 0,
                track_duration_ms INTEGER NOT NULL DEFAULT 0,
                completion_pct  REAL,
                skipped         INTEGER NOT NULL DEFAULT 0,
                liked           INTEGER NOT NULL DEFAULT 0,
                context_type    TEXT,
                context_id      TEXT,
                device          TEXT,
                shuffle         INTEGER DEFAULT 0,
                repeat_mode     TEXT
            );",
            [],
        )?;
        conn.execute("CREATE INDEX IF NOT EXISTS idx_play_events_user_time ON play_events(user_id, started_at DESC);", [])?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_play_events_track ON play_events(track_id);",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_play_events_started ON play_events(started_at DESC);",
            [],
        )?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS likes (
                user_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                liked_at TEXT NOT NULL,
                PRIMARY KEY (user_id, track_id)
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS follows (
                user_id TEXT NOT NULL,
                artist_id TEXT NOT NULL,
                followed_at TEXT NOT NULL,
                PRIMARY KEY (user_id, artist_id)
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS tracks_meta (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist_id TEXT,
                artist_name TEXT,
                album_id TEXT,
                album_name TEXT,
                duration_ms INTEGER,
                isrc TEXT,
                embedding TEXT, -- JSON array of floats (128-dim)
                tempo REAL, energy REAL, valence REAL, danceability REAL, acousticness REAL,
                genre_tags TEXT, -- JSON array
                release_date TEXT,
                global_play_count INTEGER DEFAULT 0,
                updated_at TEXT NOT NULL
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS artists_meta (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                genre_tags TEXT,
                embedding TEXT,
                related_artist_ids TEXT, -- JSON array
                image_url TEXT,
                global_play_count INTEGER DEFAULT 0,
                updated_at TEXT NOT NULL
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS user_cf_recommendations (
                user_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                score REAL NOT NULL,
                rank INTEGER NOT NULL,
                generated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, track_id)
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS track_similarity_cache (
                track_id TEXT NOT NULL,
                similar_track_id TEXT NOT NULL,
                score REAL NOT NULL,
                rank INTEGER NOT NULL,
                generated_at TEXT NOT NULL,
                PRIMARY KEY (track_id, similar_track_id)
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS user_top_mixes (
                user_id TEXT NOT NULL,
                mix_index INTEGER NOT NULL,
                title TEXT NOT NULL,
                genre_tag TEXT,
                track_ids TEXT NOT NULL DEFAULT '[]',
                cover_url TEXT,
                generated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, mix_index)
            );",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS user_shelf_cache (
                user_id TEXT NOT NULL,
                shelf_type TEXT NOT NULL,
                payload TEXT NOT NULL DEFAULT '[]',
                generated_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                PRIMARY KEY (user_id, shelf_type)
            );",
            [],
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Save a setting. Secret keys (see `secure_store::is_secure_key`) go to
    /// the OS keychain and any plaintext copy is removed; SQLite is used only
    /// when the keychain is unavailable (e.g. headless Linux without a
    /// Secret Service).
    pub fn save_setting(&self, key: &str, val: &str) {
        if crate::secure_store::is_secure_key(key) {
            match crate::secure_store::set(key, val) {
                Ok(()) => {
                    self.delete_plain_setting(key);
                    return;
                }
                Err(e) => warn!(
                    "[DB] keychain unavailable for '{}' ({}); storing in SQLite",
                    key, e
                ),
            }
        }
        self.save_plain_setting(key, val);
    }

    fn save_plain_setting(&self, key: &str, val: &str) {
        if let Ok(conn) = self.conn.lock() {
            if let Err(e) = conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, val) VALUES (?1, ?2);",
                params![key, val],
            ) {
                warn!("[DB] failed to save setting '{}': {}", key, e);
            }
        }
    }

    /// Scoped prune (Sonora `storage/cache.rs` forget semantics): drop only
    /// stream-cache rows older than 7 days instead of clearing the whole
    /// cache at boot, so yesterday's resolved URLs stay warm across restarts.
    pub fn prune_stream_cache(&self) {
        const STREAM_CACHE_RETENTION_SECS: i64 = 7 * 24 * 3600;
        if let Ok(conn) = self.conn.lock() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;
            let cutoff = now - STREAM_CACHE_RETENTION_SECS;
            let _ = conn.execute(
                "DELETE FROM source_match_cache WHERE created_at < ?1;",
                params![cutoff],
            );
            log::info!("[DB] Stream cache pruned (kept last 7 days)");
        }
    }

    /// Full stream-cache clear (boot-time replacement is `prune_stream_cache`).
    pub fn clear_stream_cache(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute("DELETE FROM source_match_cache;", []);
            log::info!("[DB] Stream cache cleared");
        }
    }

    pub fn evict_stream_match(&self, track_key: &str) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute(
                "DELETE FROM source_match_cache WHERE track_key = ?1;",
                params![track_key],
            );
            debug!("[DB] Evicted stream match for '{}'", track_key);
        }
    }

    /// Remove a persisted app setting (used to drop account-scoped OAuth tokens
    /// on sign-out so they cannot leak into the next account on this machine).
    /// Delete a setting from SQLite and, for secret keys, the keychain.
    pub fn delete_setting(&self, key: &str) {
        if crate::secure_store::is_secure_key(key) {
            if let Err(e) = crate::secure_store::delete(key) {
                warn!("[DB] failed to delete keychain entry '{}': {}", key, e);
            }
        }
        self.delete_plain_setting(key);
    }

    fn delete_plain_setting(&self, key: &str) {
        if let Ok(conn) = self.conn.lock() {
            if let Err(e) = conn.execute("DELETE FROM app_settings WHERE key = ?1;", params![key]) {
                warn!("[DB] failed to delete setting '{}': {}", key, e);
            }
        }
    }

    /// Read a setting. Secret keys come from the keychain first; a legacy
    /// plaintext copy found in SQLite is moved into the keychain on read.
    pub fn get_setting(&self, key: &str) -> Option<String> {
        if crate::secure_store::is_secure_key(key) {
            if let Some(v) = crate::secure_store::get(key) {
                return Some(v);
            }
            let legacy = self.get_plain_setting(key)?;
            if crate::secure_store::set(key, &legacy).is_ok() {
                self.delete_plain_setting(key);
            }
            return Some(legacy);
        }
        self.get_plain_setting(key)
    }

    fn get_plain_setting(&self, key: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached("SELECT val FROM app_settings WHERE key = ?1 LIMIT 1;")
            .ok()?;
        let mut rows = stmt.query(params![key]).ok()?;
        if let Some(row) = rows.next().ok()? {
            return row.get(0).ok();
        }
        None
    }

    /// Returns `(audio_url, headers_json)` for a fresh cache entry (source ignored).
    /// `title` is the song being resolved; a row stored for another title is
    /// a miss (pass "" to skip the check).
    pub fn get_cached_stream(&self, track_key: &str, title: &str) -> Option<(String, String)> {
        self.get_cached_stream_with_source(track_key, title)
            .map(|(u, h, _)| (u, h))
    }

    /// Perf F3 trust check: true only when the `stream_expire_trust` flag is
    /// on (default OFF) AND the URL carries an unexpired `expire=`.
    pub fn stream_cache_trusted(&self, url: &str) -> bool {
        if self.get_setting("stream_expire_trust").as_deref() != Some("true") {
            return false;
        }
        crate::sourced_track::url_trusted_without_probe(url)
    }

    /// Returns `(audio_url, headers_json, source_label)` for a fresh cache
    /// entry, or `None` when missing or older than the stream TTL.
    pub fn get_cached_stream_with_source(
        &self,
        track_key: &str,
        title: &str,
    ) -> Option<(String, String, String)> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare("SELECT audio_url, http_headers, source_label, created_at, track_title FROM source_match_cache WHERE track_key = ?1 LIMIT 1;")
            .ok()?;

        let mut rows = stmt.query(params![track_key]).ok()?;
        if let Some(row) = rows.next().ok()? {
            let url: String = row.get(0).ok()?;
            let headers: String = row.get(1).ok()?;
            let source: String = row.get(2).ok().unwrap_or_default();
            let created_at: i64 = row.get(3).ok()?;
            let stored_title: String = row.get(4).ok().unwrap_or_default();
            if !cached_title_matches(&stored_title, title) {
                warn!(
                    "[DB] cache row for '{}' belongs to '{}', not '{}' — ignoring",
                    track_key, stored_title, title
                );
                return None;
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;

            if now - created_at > STREAM_URL_TTL_SECS {
                debug!(
                    "[DB] cache entry expired for '{}' ({}s old)",
                    track_key,
                    now - created_at
                );
                return None;
            }
            debug!("[DB] cache hit for '{}'", track_key);
            return Some((url, headers, source));
        }
        None
    }

    pub fn save_stream_match(
        &self,
        track_key: &str,
        title: &str,
        artist: &str,
        audio_url: &str,
        headers_json: &str,
    ) {
        self.save_stream_match_with_source(track_key, title, artist, audio_url, headers_json, "");
    }

    pub fn save_stream_match_with_source(
        &self,
        track_key: &str,
        title: &str,
        artist: &str,
        audio_url: &str,
        headers_json: &str,
        source_label: &str,
    ) {
        if let Ok(conn) = self.conn.lock() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;

            if let Err(e) = conn.execute(
                "INSERT OR REPLACE INTO source_match_cache (track_key, track_title, artist_name, audio_url, http_headers, source_label, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7);",
                params![track_key, title, artist, audio_url, headers_json, source_label, now],
            ) {
                warn!("[DB] failed to save stream match for '{}': {}", track_key, e);
            } else {
                debug!("[DB] saved stream match for '{}'", track_key);
            }
        }
    }

    // ──────────────────────────────────────────────────────────────────
    // Recommendation Engine — Event Logging & Aggregation (§2–§3)
    // ──────────────────────────────────────────────────────────────────

    /// Compute signal_weight per spec §2.3 + §10.
    pub fn signal_weight(
        ms_played: i64,
        duration_ms: i64,
        skipped: bool,
        liked: bool,
        added_to_playlist: bool,
        followed: bool,
        repeat_count: i64,
    ) -> f64 {
        let mut w = if skipped {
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
        };
        if liked {
            w += 2.0;
        }
        if added_to_playlist {
            w += 1.5;
        }
        if followed {
            w += 1.0;
        }
        if repeat_count > 0 {
            w += (repeat_count as f64 * 0.5).min(2.0);
        }
        w
    }

    /// Recency decay: 0.5 ^ (days_since / half_life)
    pub fn recency_decay(started_at: &str, half_life_days: f64) -> f64 {
        let parsed = DateTime::parse_from_rfc3339(started_at)
            .map(|d| d.with_timezone(&Utc))
            .or_else(|_| started_at.parse::<DateTime<Utc>>());
        if let Ok(dt) = parsed {
            let age_secs = (Utc::now() - dt).num_seconds().max(0) as f64;
            let age_days = age_secs / 86_400.0;
            0.5_f64.powf(age_days / half_life_days)
        } else {
            1.0
        }
    }

    /// Insert a play event (idempotent on id). Auto-computes completion_pct + skipped.
    fn insert_play_event(conn: &Connection, evt: &PlayEventRow) -> Result<()> {
        let completion = if evt.track_duration_ms > 0 {
            evt.ms_played as f64 / evt.track_duration_ms as f64
        } else {
            0.0
        };
        let skipped = (evt.ms_played < 30_000 && completion < 0.5) as i64;
        conn.execute(
            "INSERT OR REPLACE INTO play_events
             (id, user_id, track_id, track_title, artist_name, album_id, source, started_at, ms_played, track_duration_ms, completion_pct, skipped, liked, context_type, context_id, device, shuffle, repeat_mode)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18);",
            params![
                evt.id, evt.user_id, evt.track_id, evt.track_title, evt.artist_name, evt.album_id, evt.source,
                evt.started_at, evt.ms_played, evt.track_duration_ms, completion, skipped,
                if evt.liked { 1 } else { 0 }, evt.context_type, evt.context_id, evt.device,
                if evt.shuffle { 1 } else { 0 }, evt.repeat_mode
            ],
        )?;
        Ok(())
    }

    pub fn log_play_event(&self, evt: PlayEventRow) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        Self::insert_play_event(&conn, &evt).map_err(|e| e.to_string())
    }

    /// Batched insert in ONE transaction (perf F7): one lock hold for N rows
    /// instead of N lock/unlock cycles.
    pub fn log_play_events(&self, events: &[PlayEventRow]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("BEGIN IMMEDIATE", [])
            .map_err(|e| e.to_string())?;
        let mut failed: Option<String> = None;
        for evt in events {
            if let Err(e) = Self::insert_play_event(&conn, evt) {
                failed = Some(e.to_string());
                break;
            }
        }
        if let Some(e) = failed {
            let _ = conn.execute("ROLLBACK", []);
            return Err(e);
        }
        conn.execute("COMMIT", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Fetch play events for a user within last N days (newest first).
    pub fn get_play_events(&self, user_id: &str, days: i64, limit: i64) -> Vec<PlayEventRow> {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return vec![],
        };
        let cutoff = (Utc::now() - chrono::Duration::days(days)).to_rfc3339();
        let mut stmt = match conn.prepare_cached(
            "SELECT id, user_id, track_id, track_title, artist_name, album_id, source, started_at, ms_played, track_duration_ms, completion_pct, skipped, liked, context_type, context_id, device, shuffle, repeat_mode
             FROM play_events WHERE user_id=?1 AND started_at >= ?2 ORDER BY started_at DESC LIMIT ?3;"
        ) { Ok(s) => s, Err(_) => return vec![] };
        let rows = stmt.query_map(params![user_id, cutoff, limit], |r| {
            Ok(PlayEventRow {
                id: r.get(0)?,
                user_id: r.get(1)?,
                track_id: r.get(2)?,
                track_title: r.get(3)?,
                artist_name: r.get(4)?,
                album_id: r.get(5)?,
                source: r.get(6)?,
                started_at: r.get(7)?,
                ms_played: r.get(8)?,
                track_duration_ms: r.get(9)?,
                completion_pct: r.get::<_, Option<f64>>(10)?.unwrap_or(0.0),
                skipped: r.get::<_, i64>(11)? != 0,
                liked: r.get::<_, i64>(12)? != 0,
                context_type: r.get(13)?,
                context_id: r.get(14)?,
                device: r.get(15)?,
                shuffle: r.get::<_, i64>(16)? != 0,
                repeat_mode: r.get(17)?,
            })
        });
        rows.map(|it| it.filter_map(|r| r.ok()).collect())
            .unwrap_or_default()
    }

    /// Jump Back In: most-recently-engaged contexts, deduplicated (§3.1).
    pub fn get_jump_back_in(&self, user_id: &str, days: i64, limit: i64) -> Vec<JumpBackInRow> {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return vec![],
        };
        let cutoff = (Utc::now() - chrono::Duration::days(days)).to_rfc3339();
        let sql = "SELECT context_id, context_type, MAX(started_at) as last_played, SUM(CASE WHEN skipped=0 THEN 1 ELSE 0 END) as engaged_plays
                   FROM play_events WHERE user_id=?1 AND started_at >= ?2 AND context_id IS NOT NULL AND context_type IS NOT NULL
                   GROUP BY context_id, context_type ORDER BY last_played DESC LIMIT ?3;";
        let mut stmt = match conn.prepare_cached(sql) {
            Ok(s) => s,
            Err(_) => return vec![],
        };
        let now = Utc::now();
        let rows = stmt.query_map(params![user_id, cutoff, limit * 3], |r| {
            let last: String = r.get(2)?;
            let engaged: i64 = r.get(3)?;
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                last,
                engaged,
            ))
        });
        let mut items: Vec<JumpBackInRow> = rows
            .map(|it| {
                it.filter_map(|r| r.ok())
                    .map(|(ctx_id, ctx_type, last_played, engaged)| {
                        let hours: f64 = DateTime::parse_from_rfc3339(&last_played)
                            .map(|d| (now - d.with_timezone(&Utc)).num_seconds() as f64 / 3600.0)
                            .unwrap_or(0.0)
                            .max(0.0);
                        let recency = (-hours / 48.0).exp(); // exp(-hours/48) half-life ~33h
                        let max_engaged = 20.0;
                        let eng_norm = (engaged as f64 / max_engaged).min(1.0);
                        let score = recency * 0.7 + eng_norm * 0.3;
                        JumpBackInRow {
                            context_id: ctx_id,
                            context_type: ctx_type,
                            last_played,
                            engaged_plays: engaged,
                            score,
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        items.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        items.truncate(limit as usize);
        items
    }

    /// Slim signal rows for aggregation (perf F10): 6 columns instead of 18,
    /// so scoring no longer materializes 5,000 full event rows.
    /// Perf F12 account-scoped KV: heavy JSON payloads (playlists) that
    /// outgrow localStorage. Callers pass the already account-scoped user id.
    pub fn kv_get(&self, user_id: &str, key: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached("SELECT value FROM kv_store WHERE user_id=?1 AND key=?2 LIMIT 1;")
            .ok()?;
        stmt.query_row(params![user_id, key], |r| r.get(0)).ok()
    }

    pub fn kv_set(&self, user_id: &str, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO kv_store (user_id, key, value, updated_at) VALUES (?1,?2,?3,?4);",
            params![user_id, key, value, Utc::now().to_rfc3339()],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn kv_delete(&self, user_id: &str, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM kv_store WHERE user_id=?1 AND key=?2;",
            params![user_id, key],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Slim signal rows for aggregation (perf F10): 6 columns instead of 18,
    /// so scoring no longer materializes 5,000 full event rows.
    pub fn get_play_event_signals(&self, user_id: &str, days: i64, limit: i64) -> Vec<PlaySignal> {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return vec![],
        };
        let cutoff = (Utc::now() - chrono::Duration::days(days)).to_rfc3339();
        let mut stmt = match conn.prepare_cached(
            "SELECT artist_name, started_at, ms_played, track_duration_ms, skipped, liked
             FROM play_events WHERE user_id=?1 AND started_at >= ?2 ORDER BY started_at DESC LIMIT ?3;"
        ) { Ok(s) => s, Err(_) => return vec![] };
        let rows = stmt.query_map(params![user_id, cutoff, limit], |r| {
            Ok(PlaySignal {
                artist_name: r.get(0)?,
                started_at: r.get(1)?,
                ms_played: r.get(2)?,
                track_duration_ms: r.get(3)?,
                skipped: r.get::<_, i64>(4)? != 0,
                liked: r.get::<_, i64>(5)? != 0,
            })
        });
        rows.map(|it| it.filter_map(|r| r.ok()).collect())
            .unwrap_or_default()
    }

    /// Favourite Artists: decayed weight, 21-day half-life (§3.3).
    pub fn get_favourite_artists(
        &self,
        user_id: &str,
        days: i64,
        limit: i64,
    ) -> Vec<ArtistScoreRow> {
        let events = self.get_play_event_signals(user_id, days, 5000);
        let now = Utc::now();
        let mut map: std::collections::HashMap<String, ArtistScoreRow> =
            std::collections::HashMap::new();
        for e in &events {
            if e.artist_name.trim().is_empty() {
                continue;
            }
            let key = e.artist_name.to_lowercase();
            let age_days = DateTime::parse_from_rfc3339(&e.started_at)
                .map(|d| (now - d.with_timezone(&Utc)).num_seconds() as f64 / 86_400.0)
                .unwrap_or(0.0)
                .max(0.0);
            let decay = 0.5_f64.powf(age_days / 21.0);
            let skipped = e.skipped;
            let w = Self::signal_weight(
                e.ms_played,
                e.track_duration_ms,
                skipped,
                e.liked,
                false,
                false,
                0,
            ) * decay;
            let entry = map.entry(key.clone()).or_insert(ArtistScoreRow {
                artist_id: key.clone(),
                artist_name: e.artist_name.clone(),
                score: 0.0,
                play_count: 0,
                last_played: e.started_at.clone(),
            });
            entry.score += w;
            entry.play_count += 1;
            if e.started_at > entry.last_played {
                entry.last_played = e.started_at.clone();
            }
        }
        let mut v: Vec<ArtistScoreRow> = map.into_values().collect();
        v.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        v.truncate(limit as usize);
        v
    }

    /// Recents: last N unique tracks, deduplicated, newest first (§3.4).
    pub fn get_recents(&self, user_id: &str, limit: i64) -> Vec<PlayEventRow> {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return vec![],
        };
        let mut stmt = match conn.prepare_cached(
            "SELECT id, user_id, track_id, track_title, artist_name, album_id, source, started_at, ms_played, track_duration_ms, completion_pct, skipped, liked, context_type, context_id, device, shuffle, repeat_mode
             FROM play_events WHERE user_id=?1 ORDER BY started_at DESC LIMIT ?2;"
        ) { Ok(s) => s, Err(_) => return vec![] };
        let mut seen = std::collections::HashSet::new();
        let rows = stmt.query_map(params![user_id, limit * 5], |r| {
            Ok(PlayEventRow {
                id: r.get(0)?,
                user_id: r.get(1)?,
                track_id: r.get(2)?,
                track_title: r.get(3)?,
                artist_name: r.get(4)?,
                album_id: r.get(5)?,
                source: r.get(6)?,
                started_at: r.get(7)?,
                ms_played: r.get(8)?,
                track_duration_ms: r.get(9)?,
                completion_pct: r.get::<_, Option<f64>>(10)?.unwrap_or(0.0),
                skipped: r.get::<_, i64>(11)? != 0,
                liked: r.get::<_, i64>(12)? != 0,
                context_type: r.get(13)?,
                context_id: r.get(14)?,
                device: r.get(15)?,
                shuffle: r.get::<_, i64>(16)? != 0,
                repeat_mode: r.get(17)?,
            })
        });
        let mut out = Vec::new();
        for r in rows
            .map(|it| it.filter_map(|x| x.ok()).collect::<Vec<_>>())
            .unwrap_or_default()
        {
            if seen.insert(r.track_id.clone()) {
                out.push(r);
                if out.len() >= limit as usize {
                    break;
                }
            }
        }
        out
    }

    /// Shelf cache helpers (§7).
    pub fn get_shelf_cache(
        &self,
        user_id: &str,
        shelf_type: &str,
    ) -> Option<(String, String, String)> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn.prepare_cached("SELECT payload, generated_at, expires_at FROM user_shelf_cache WHERE user_id=?1 AND shelf_type=?2 LIMIT 1;").ok()?;
        let mut rows = stmt.query(params![user_id, shelf_type]).ok()?;
        if let Some(r) = rows.next().ok()? {
            let payload: String = r.get(0).ok()?;
            let gen: String = r.get(1).ok()?;
            let exp: String = r.get(2).ok()?;
            // check expiry
            if let Ok(exp_dt) = DateTime::parse_from_rfc3339(&exp).map(|d| d.with_timezone(&Utc)) {
                if Utc::now() > exp_dt {
                    return None;
                }
            }
            return Some((payload, gen, exp));
        }
        None
    }
    pub fn set_shelf_cache(
        &self,
        user_id: &str,
        shelf_type: &str,
        payload_json: &str,
        ttl_hours: i64,
    ) {
        if let Ok(conn) = self.conn.lock() {
            let now = Utc::now().to_rfc3339();
            let exp = (Utc::now() + chrono::Duration::hours(ttl_hours)).to_rfc3339();
            let _ = conn.execute(
                "INSERT OR REPLACE INTO user_shelf_cache (user_id, shelf_type, payload, generated_at, expires_at) VALUES (?1,?2,?3,?4,?5);",
                params![user_id, shelf_type, payload_json, now, exp],
            );
        }
    }
    pub fn invalidate_shelf_cache(&self, user_id: &str, shelf_type: Option<&str>) {
        if let Ok(conn) = self.conn.lock() {
            if let Some(st) = shelf_type {
                let _ = conn.execute(
                    "DELETE FROM user_shelf_cache WHERE user_id=?1 AND shelf_type=?2;",
                    params![user_id, st],
                );
            } else {
                let _ = conn.execute(
                    "DELETE FROM user_shelf_cache WHERE user_id=?1;",
                    params![user_id],
                );
            }
        }
    }

    // ──────────────────────────────────────────────────────────────────
    // Shelf snapshots (Sonora `state/src/snapshot.rs` parity)
    // ──────────────────────────────────────────────────────────────────

    /// The snapshot kept for one `provider/kind/part`, as `(data, updated_at_secs)`.
    pub fn get_shelf_snapshot(
        &self,
        provider: &str,
        kind: &str,
        part: &str,
    ) -> Option<(String, i64)> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare("SELECT data, updated_at FROM shelf_snapshots WHERE provider=?1 AND kind=?2 AND part=?3 LIMIT 1;")
            .ok()?;
        let mut rows = stmt.query(params![provider, kind, part]).ok()?;
        if let Some(r) = rows.next().ok()? {
            let data: String = r.get(0).ok()?;
            let updated_at: i64 = r.get(1).ok()?;
            return Some((data, updated_at));
        }
        None
    }

    /// Remembers a list whole (Sonora `Snapshots::keep`): insert-or-replace
    /// so a fresh successful load overwrites the previous snapshot.
    pub fn save_shelf_snapshot(&self, provider: &str, kind: &str, part: &str, data: &str) {
        if let Ok(conn) = self.conn.lock() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as i64;
            let _ = conn.execute(
                "INSERT OR REPLACE INTO shelf_snapshots (provider, kind, part, data, updated_at) VALUES (?1,?2,?3,?4,?5);",
                params![provider, kind, part, data, now],
            );
        }
    }

    /// Drops everything kept for a provider — signing out of it means.
    /// Sonora `Snapshots::forget(provider)` / `storage::Cache::forget(prefix)`.
    pub fn forget_provider_snapshots(&self, provider: &str) {
        if let Ok(conn) = self.conn.lock() {
            if let Err(e) = conn.execute(
                "DELETE FROM shelf_snapshots WHERE provider=?1;",
                params![provider],
            ) {
                warn!("[DB] failed to forget {} snapshots: {}", provider, e);
            }
        }
    }

    /// Drops every account-scoped credential setting at once (sign-out):
    /// mirrors Sonora `credentials.rs::remove` on the settings-DB side, and
    /// covers Subsonic + Libre.fm too — every key that carries a password,
    /// OAuth token or session key is removed from BOTH the SQLite settings
    /// table and the OS keychain (secure_store).
    pub fn clear_provider_credentials(&self) {
        const CREDENTIAL_KEYS: [&str; 16] = [
            "spotify_oauth_token",
            "spotify_refresh_token",
            "spotify_client_id",
            "spotify_client_secret",
            "spotify_token_expires_at",
            "spotify_user_profile",
            "soundcloud_oauth_token",
            "soundcloud_user_profile",
            "subsonic_pass",
            "subsonic_server",
            "subsonic_user",
            "librefm_api_key",
            "librefm_api_secret",
            "librefm_session_key",
            "apple_bearer_token",
            "apple_user_token",
        ];
        if let Ok(conn) = self.conn.lock() {
            for key in CREDENTIAL_KEYS {
                let _ = conn.execute("DELETE FROM app_settings WHERE key = ?1;", params![key]);
                // Keychain entries (and any other secure-store-backed key).
                if crate::secure_store::is_secure_key(key) {
                    let _ = crate::secure_store::delete(key);
                }
            }
            log::info!("[DB] provider credentials cleared (sign-out) — all providers incl. subsonic/librefm");
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayEventRow {
    pub id: String,
    pub user_id: String,
    pub track_id: String,
    pub track_title: String,
    pub artist_name: String,
    pub album_id: Option<String>,
    pub source: String,
    pub started_at: String,
    pub ms_played: i64,
    pub track_duration_ms: i64,
    pub completion_pct: f64,
    pub skipped: bool,
    pub liked: bool,
    pub context_type: Option<String>,
    pub context_id: Option<String>,
    pub device: Option<String>,
    pub shuffle: bool,
    pub repeat_mode: Option<String>,
}

/// Slim aggregation input (perf F10): the 6 columns scoring actually reads.
#[derive(Debug, Clone)]
pub struct PlaySignal {
    pub artist_name: String,
    pub started_at: String,
    pub ms_played: i64,
    pub track_duration_ms: i64,
    pub skipped: bool,
    pub liked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JumpBackInRow {
    pub context_id: String,
    pub context_type: String,
    pub last_played: String,
    pub engaged_plays: i64,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtistScoreRow {
    pub artist_id: String,
    pub artist_name: String,
    pub score: f64,
    pub play_count: i64,
    pub last_played: String,
}

/// Loose "same song" check for a cached stream row: case, spacing and
/// punctuation are ignored, and one title may extend the other
/// ("Song" vs "Song (feat. X)"). Either side empty → no check.
pub(crate) fn cached_title_matches(stored: &str, wanted: &str) -> bool {
    let norm = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(|c| c.to_lowercase())
            .collect()
    };
    let (a, b) = (norm(stored), norm(wanted));
    a.is_empty() || b.is_empty() || a.contains(&b) || b.contains(&a)
}

#[cfg(test)]
mod db_perf_tests {
    use super::*;
    use rusqlite::OpenFlags;
    use std::time::Instant;

    fn test_mgr(tag: &str) -> (DatabaseManager, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("sadda_db_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mgr = DatabaseManager::init(dir.clone()).expect("init test db");
        (mgr, dir)
    }

    fn plan(conn: &Connection, sql: &str) -> String {
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let rows: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        rows.join(" | ")
    }

    // A stream cached under an id must not be served for a different song
    // that ended up with the same id (old position-based ids such as
    // `alb_tr_0` made every album's first track share one cache row).
    #[test]
    fn cached_stream_is_not_served_for_a_different_title() {
        let (mgr, dir) = test_mgr("title_guard");
        mgr.save_stream_match("id::alb_tr_0", "Song A", "Artist A", "https://x/a", "{}");
        assert!(mgr.get_cached_stream("id::alb_tr_0", "Song B").is_none());
        assert!(mgr
            .get_cached_stream_with_source("id::alb_tr_0", "Song B")
            .is_none());
        // Same song, cosmetic differences: still a hit.
        assert!(mgr.get_cached_stream("id::alb_tr_0", "song a").is_some());
        assert!(mgr
            .get_cached_stream("id::alb_tr_0", "Song A (feat. X)")
            .is_some());
        // Callers without a title (prefetch probes) keep the old behaviour.
        assert!(mgr.get_cached_stream("id::alb_tr_0", "").is_some());
        drop(mgr);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Perf F10 guard: hot queries must use an index/PRIMARY KEY, never a
    // full table SCAN. Fails if a future migration drops the needed index.
    #[test]
    fn hot_queries_use_indexes() {
        let (mgr, dir) = test_mgr("explain");
        let conn = mgr.conn.lock().unwrap();
        let stream = plan(
            &conn,
            "SELECT audio_url FROM source_match_cache WHERE track_key = 'k'",
        );
        assert!(
            stream.contains("PRIMARY KEY") || stream.contains("USING"),
            "stream plan: {stream}"
        );
        let events = plan(
            &conn,
            "SELECT track_id FROM play_events WHERE user_id='u' AND started_at >= '2024-01-01' ORDER BY started_at DESC LIMIT 10",
        );
        assert!(!events.contains("SCAN"), "events plan: {events}");
        let shelf = plan(
            &conn,
            "SELECT payload FROM user_shelf_cache WHERE user_id='u' AND shelf_type='s'",
        );
        assert!(!shelf.contains("SCAN"), "shelf plan: {shelf}");
        let jump = plan(
            &conn,
            "SELECT context_id FROM play_events WHERE user_id='u' AND started_at >= '2024-01-01' GROUP BY context_id, context_type",
        );
        assert!(!jump.contains("SCAN play_events"), "jump plan: {jump}");
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn seed_streams(conn: &Connection, n: i64) {
        conn.execute("BEGIN", []).unwrap();
        for i in 0..n {
            conn.execute(
                "INSERT INTO source_match_cache (track_key, track_title, artist_name, audio_url, created_at) VALUES (?1,'t','a','https://x.test/v',1)",
                params![format!("id::trk_{i}")],
            ).unwrap();
        }
        conn.execute("COMMIT", []).unwrap();
    }

    fn p95(mut v: Vec<u128>) -> u128 {
        v.sort_unstable();
        v[(v.len() * 95 / 100).min(v.len() - 1)]
    }

    // Perf F12: kv round-trip + account scoping (user A never sees user B).
    #[test]
    fn kv_round_trip_and_scoping() {
        let dir = std::env::temp_dir().join(format!("sadda_db_kv_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mgr = DatabaseManager::init(dir.clone()).expect("init test db");
        assert_eq!(mgr.kv_get("u1", "k"), None);
        mgr.kv_set("u1", "k", "{\"a\":1}").unwrap();
        assert_eq!(mgr.kv_get("u1", "k").as_deref(), Some("{\"a\":1}"));
        // Account scoping: another user sees nothing.
        assert_eq!(mgr.kv_get("u2", "k"), None);
        mgr.kv_set("u1", "k", "v2").unwrap();
        assert_eq!(mgr.kv_get("u1", "k").as_deref(), Some("v2"));
        mgr.kv_delete("u1", "k").unwrap();
        assert_eq!(mgr.kv_get("u1", "k"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Perf F10 decision benchmark: single Mutex<Connection> vs per-thread
    /// read-only connections (query_only). Observational only (prints p95);
    /// the pool is adopted only if it shows >=25% p95 gain.
    #[test]
    fn mutex_vs_readonly_pool() {
        let (_mgr, dir) = test_mgr("pool");
        let db_path = dir.join("sadda_source_matches.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            seed_streams(&conn, 5000);
        }
        const THREADS: usize = 8;
        const READS: usize = 200;

        // A: shared mutex.
        let shared =
            std::sync::Arc::new(std::sync::Mutex::new(Connection::open(&db_path).unwrap()));
        let a: Vec<u128> = std::thread::scope(|s| {
            let mut hs = vec![];
            for t in 0..THREADS {
                let shared = std::sync::Arc::clone(&shared);
                hs.push(s.spawn(move || {
                    let mut lat = vec![];
                    for i in 0..READS {
                        let key = format!("id::trk_{}", (t * READS + i) % 5000);
                        let t0 = Instant::now();
                        let conn = shared.lock().unwrap();
                        let mut st = conn
                            .prepare(
                                "SELECT audio_url FROM source_match_cache WHERE track_key = ?1",
                            )
                            .unwrap();
                        let _: Option<String> = st.query_row(params![key], |r| r.get(0)).ok();
                        lat.push(t0.elapsed().as_micros());
                    }
                    lat
                }));
            }
            hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
        });

        // B: per-thread read-only connections.
        let b: Vec<u128> = std::thread::scope(|s| {
            let mut hs = vec![];
            for t in 0..THREADS {
                let path = db_path.clone();
                hs.push(s.spawn(move || {
                    let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                        .unwrap();
                    let mut lat = vec![];
                    for i in 0..READS {
                        let key = format!("id::trk_{}", (t * READS + i) % 5000);
                        let t0 = Instant::now();
                        let mut st = conn
                            .prepare(
                                "SELECT audio_url FROM source_match_cache WHERE track_key = ?1",
                            )
                            .unwrap();
                        let _: Option<String> = st.query_row(params![key], |r| r.get(0)).ok();
                        lat.push(t0.elapsed().as_micros());
                    }
                    lat
                }));
            }
            hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
        });

        let (pa, pb) = (p95(a), p95(b));
        println!(
            "[db-bench] mutex p95={pa}us readonly-pool p95={pb}us gain={:.1}%",
            100.0 * (pa as f64 - pb as f64) / pa as f64
        );
        // Correctness only: both served every read (no lock poisoning/panics).
        assert!(pa > 0 && pb > 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
