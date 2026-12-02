use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, Instant};

use log::{debug, info, warn};
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::sync::RwLock;

use crate::winproc::no_console_window;

static BOTGUARD_BIN: OnceLock<PathBuf> = OnceLock::new();
static SNAPSHOT_PATH: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Clone)]
struct CachedToken {
    po_token: String,
    expires_at: Instant,
}

static CACHED_TOKEN: LazyLock<RwLock<Option<CachedToken>>> = LazyLock::new(|| RwLock::new(None));

/// Token representation used by stream extractors.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PotToken {
    pub po_token: String,
    pub visitor_data: String,
}

pub struct PotSidecar;

impl PotSidecar {
    /// `true` once the binary is located and ready to serve tokens.
    #[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
    pub fn is_available() -> bool {
        BOTGUARD_BIN.get().is_some()
    }

    /// Legacy compatibility method
    #[allow(dead_code)]
    pub fn is_active() -> bool {
        Self::is_available()
    }

    /// Forget every cached PO token (in-memory cache and the `potoken`
    /// hand-off table) after googlevideo rejected a URL with HTTP 403. The
    /// next `get_token()` mints a new one instead of reusing the rejected
    /// token until its nominal expiry.
    pub async fn invalidate() {
        crate::potoken::invalidate_all();
        *CACHED_TOKEN.write().await = None;
    }

    /// Fetch a fresh or cached PO token.
    ///
    /// The token is cached in memory for its full validity period (~12 hours)
    /// and backed by a disk snapshot file for sub-100ms generations.
    pub async fn get_token() -> Option<PotToken> {
        Self::get_token_for("web").await
    }

    /// Fetch a PO token for a specific identifier (video_id or client identifier).
    pub async fn get_token_for(ident: &str) -> Option<PotToken> {
        // Sonora-port P2 fast path: serve fresh hand-off token without subprocess.
        if let Some(tok) = crate::potoken::token(ident) {
            return Some(PotToken {
                po_token: tok,
                visitor_data: String::new(),
            });
        }
        let bin = BOTGUARD_BIN.get()?;
        let snapshot = SNAPSHOT_PATH.get()?;

        // 1. Fast path: check in-memory cache with read lock (< 1 microsecond)
        {
            let cache = CACHED_TOKEN.read().await;
            if let Some(cached) = &*cache {
                // Keep a 60-second safety margin before expiration
                if Instant::now() + Duration::from_secs(60) < cached.expires_at {
                    return Some(PotToken {
                        po_token: cached.po_token.clone(),
                        visitor_data: String::new(),
                    });
                }
            }
        }

        // 2. Slow/Refresh path: acquire write lock and execute CLI challenge solver
        let mut cache = CACHED_TOKEN.write().await;
        // Double check cache after acquiring write lock
        if let Some(cached) = &*cache {
            if Instant::now() + Duration::from_secs(60) < cached.expires_at {
                return Some(PotToken {
                    po_token: cached.po_token.clone(),
                    visitor_data: String::new(),
                });
            }
        }

        let start = Instant::now();
        let mut cmd = no_console_window(Command::new(bin));
        cmd.arg("--snapshot-file")
            .arg(snapshot)
            .arg("--")
            .arg(ident)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        let output = match cmd.output().await {
            Ok(out) => out,
            Err(e) => {
                warn!("[PotSidecar] Failed to execute rustypipe-botguard: {}", e);
                return None;
            }
        };

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            warn!("[PotSidecar] rustypipe-botguard error: {}", err.trim());
            return None;
        }

        let stdout_str = String::from_utf8_lossy(&output.stdout);
        let mut words = stdout_str.split_whitespace();
        let po_token = match words.next() {
            Some(tok)
                if !tok.is_empty()
                    && !tok.starts_with("valid_until=")
                    && !tok.starts_with("from_snapshot=") =>
            {
                tok.to_string()
            }
            _ => {
                warn!(
                    "[PotSidecar] rustypipe-botguard returned empty/invalid token in output: {}",
                    stdout_str
                );
                return None;
            }
        };

        // Parse optional valid_until and from_snapshot
        let mut valid_secs = 12 * 3600; // default 12 hours
        let mut from_snapshot = false;

        for word in words {
            if let Some((k, v)) = word.split_once('=') {
                match k {
                    "valid_until" => {
                        if let Ok(ts) = v.parse::<i64>() {
                            let now_ts = chrono::Utc::now().timestamp();
                            if ts > now_ts {
                                valid_secs = (ts - now_ts) as u64;
                            }
                        }
                    }
                    "from_snapshot" => {
                        from_snapshot = v.eq_ignore_ascii_case("true") || v == "1";
                    }
                    _ => {}
                }
            }
        }

        let expires_at = Instant::now() + Duration::from_secs(valid_secs);
        debug!(
            "[PotSidecar] Generated PO token (len={}, ttl={}s, from_snapshot={}, elapsed={}ms)",
            po_token.len(),
            valid_secs,
            from_snapshot,
            start.elapsed().as_millis()
        );

        *cache = Some(CachedToken {
            po_token: po_token.clone(),
            expires_at,
        });

        // Sonora-port P2: feed non-blocking hand-off for future token() hits.
        crate::potoken::give(ident, po_token.clone());

        Some(PotToken {
            po_token,
            visitor_data: String::new(),
        })
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    /// Locate `rustypipe-botguard` — prefer bundled/app_dir over PATH to avoid stale pip shims shadowing the correct binary (R7).
    async fn find_binary(app_dir: &Path) -> Option<PathBuf> {
        let bin_name = if cfg!(windows) {
            "rustypipe-botguard.exe"
        } else {
            "rustypipe-botguard"
        };

        // 1. In app_data_dir (alongside downloaded yt-dlp) — most reliable for dev
        let local = app_dir.join(bin_name);
        if local.exists() {
            info!(
                "[PotSidecar] Found rustypipe-botguard at {}",
                local.display()
            );
            return Some(local);
        }

        // 2. Alongside current executable or in resources directory (production app bundle)
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                let exe_sidecar = exe_dir.join(bin_name);
                if exe_sidecar.exists() {
                    info!(
                        "[PotSidecar] Found rustypipe-botguard next to app exe at {}",
                        exe_sidecar.display()
                    );
                    return Some(exe_sidecar);
                }
                let resource_sidecar = exe_dir.join("resources").join(bin_name);
                if resource_sidecar.exists() {
                    info!(
                        "[PotSidecar] Found rustypipe-botguard in resources at {}",
                        resource_sidecar.display()
                    );
                    return Some(resource_sidecar);
                }
            }
        }

        // 3. System PATH (fallback — may be stale pip shim, so checked last)
        if no_console_window(Command::new(bin_name))
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false)
        {
            info!("[PotSidecar] Found {} on PATH", bin_name);
            return Some(PathBuf::from(bin_name));
        }

        warn!("[PotSidecar] rustypipe-botguard not found — PO token generator disabled");
        None
    }

    // ── Public entry point ────────────────────────────────────────────────────

    /// Initialize the PO token service in the background and pre-warm the snapshot.
    ///
    /// This is fire-and-forget; called from the Tauri `setup` block.
    pub async fn start(app_dir: &Path) {
        let bin = match Self::find_binary(app_dir).await {
            Some(b) => b,
            None => return,
        };

        let snapshot_file = app_dir.join("botguard.snapshot");
        let _ = BOTGUARD_BIN.set(bin);
        let _ = SNAPSHOT_PATH.set(snapshot_file);

        // Pre-warm the snapshot and cache a fresh PO token
        let _ = Self::get_token().await;
        info!("[PotSidecar] PO token provider initialized & pre-warmed successfully");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_pot_sidecar_token_generation_and_caching() {
        let temp_dir = std::env::temp_dir().join("sadda_test_pot");
        let _ = std::fs::create_dir_all(&temp_dir);

        PotSidecar::start(&temp_dir).await;

        if PotSidecar::is_available() {
            let start = std::time::Instant::now();
            let token1 = PotSidecar::get_token().await;
            assert!(token1.is_some(), "Token generation should succeed");
            let tok1 = token1.unwrap();
            assert!(!tok1.po_token.is_empty(), "PO token must not be empty");

            // Subsequent fetch must hit in-memory cache in sub-millisecond time
            let cache_start = std::time::Instant::now();
            let token2 = PotSidecar::get_token().await;
            let cache_elapsed = cache_start.elapsed();
            assert!(token2.is_some());
            let tok2 = token2.unwrap();
            assert_eq!(tok1.po_token, tok2.po_token, "Cached token must match");
            assert!(
                cache_elapsed < std::time::Duration::from_millis(5),
                "Cache lookup took {:?}, should be < 5ms",
                cache_elapsed
            );
            println!(
                "First token generated in {:?}, cached token retrieved in {:?}",
                start.elapsed(),
                cache_elapsed
            );
        }
    }
}
