use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use log::{debug, info, warn};
use reqwest::Client;
use tokio::process::Command;

use crate::models::ResolvedTrack;
use crate::winproc::{no_console_window, spawn_no_console};

static HTTP_CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
            // Fail stalled requests instead of hanging; read_timeout is per
            // read, so long downloads are unaffected.
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(30))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap()
});

/// Audio format selector: prefers YouTube's 251 (Opus/WebM ~160kbps) then 140 (m4a),
/// avoiding ftypdash MP4 container issues on Linux WebKitGTK (GStreamer).
const FORMAT_SELECTOR: &str = "251/bestaudio[ext=webm]/140/bestaudio[ext=m4a]/bestaudio/best";
/// Per-extraction hard timeout — yt-dlp sometimes hangs instead of failing.
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(15);

/// Budget for fetching the checksum list from GitHub. A firewall that
/// blackholes GitHub (Syria, Iran, Cuba…) otherwise leaves Settings on
/// "Checking yt-dlp…" forever.
const SUMS_TIMEOUT: Duration = Duration::from_secs(20);
/// Budget for the yt-dlp binary itself (~18 MB on Windows).
const BINARY_TIMEOUT: Duration = Duration::from_secs(180);
/// Budget for `yt-dlp -U`, which also talks to GitHub.
const SELF_UPDATE_TIMEOUT: Duration = Duration::from_secs(90);

/// Why the last attempt to download yt-dlp failed, so Settings can say
/// "GitHub blocks your region" instead of spinning.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProvisionFailure {
    /// GitHub answered 403 / 451: downloads are refused in this country.
    RegionBlocked(u16),
    /// GitHub could not be reached in time (DNS, connect, timeout).
    Unreachable,
    /// Anything else (checksum mismatch, binary does not run, disk error).
    Other,
}

impl ProvisionFailure {
    pub fn code(self) -> &'static str {
        match self {
            ProvisionFailure::RegionBlocked(_) => "region_blocked",
            ProvisionFailure::Unreachable => "unreachable",
            ProvisionFailure::Other => "failed",
        }
    }

    pub fn http_status(self) -> Option<u16> {
        match self {
            ProvisionFailure::RegionBlocked(s) => Some(s),
            _ => None,
        }
    }

    fn from_status(status: reqwest::StatusCode) -> Self {
        match status.as_u16() {
            403 | 451 => ProvisionFailure::RegionBlocked(status.as_u16()),
            _ => ProvisionFailure::Other,
        }
    }
}

static LAST_PROVISION_FAILURE: std::sync::Mutex<Option<ProvisionFailure>> =
    std::sync::Mutex::new(None);

fn set_provision_failure(f: Option<ProvisionFailure>) {
    if let Ok(mut g) = LAST_PROVISION_FAILURE.lock() {
        *g = f;
    }
}

/// Typed extraction failures so the UI can retry or surface a useful message
/// instead of a dead player.
#[derive(Debug, Clone)]
pub enum StreamError {
    /// YouTube requires the user to provide an authenticated browser session.
    BotChallenge(String),
    /// googlevideo refused the request (HTTP 403): expired signature or a
    /// stale / rejected PO token.
    Expired(String),
    /// yt-dlp does not support the given URL/format.
    Unsupported(String),
    /// Transport-level failure (DNS / connection / proxy / age or region lock).
    Network(String),
    /// The pinned yt-dlp build can no longer parse the target site.
    YtdlpOutdated(String),
    /// The extraction call exceeded the timeout budget.
    Timeout,
    /// Any other extraction failure.
    Extraction(String),
}

impl fmt::Display for StreamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StreamError::BotChallenge(m) => write!(f, "YouTube bot challenge: {}", m),
            StreamError::Expired(m) => write!(f, "stream expired: {}", m),
            StreamError::Unsupported(m) => write!(f, "unsupported source: {}", m),
            StreamError::Network(m) => write!(f, "network error: {}", m),
            StreamError::YtdlpOutdated(m) => write!(f, "yt-dlp outdated: {}", m),
            StreamError::Timeout => write!(f, "yt-dlp timed out"),
            StreamError::Extraction(m) => write!(f, "extraction failed: {}", m),
        }
    }
}

impl std::error::Error for StreamError {}
impl From<String> for StreamError {
    fn from(s: String) -> Self {
        StreamError::Extraction(s)
    }
}

/// Classify yt-dlp stderr (and URL shape) into a typed error.
fn classify_error(stderr: &str, url: &str) -> StreamError {
    let lower = stderr.to_lowercase();
    if lower.contains("unsupported url") {
        StreamError::Unsupported(url.to_string())
    } else if lower.contains("your yt-dlp is outdated")
        || lower.contains("incomplete or corrupted")
        || lower.contains("use --update")
        || lower.contains("outdated")
    {
        StreamError::YtdlpOutdated(stderr.trim().to_string())
    } else if lower.contains("sign in to confirm") && lower.contains("not a bot") {
        // YouTube bot challenge — retryable with different player_client / cookies
        StreamError::BotChallenge(
            "YouTube bot challenge: Sign in to confirm you're not a bot".to_string(),
        )
    } else if lower.contains("http error 403") || lower.contains("po token") {
        // googlevideo refused the signed request: stale PO token or an
        // expired signature. Another player_client (or a fresh token) often
        // works, so this is retried instead of failing the whole tier.
        StreamError::Expired(stderr.trim().to_string())
    } else if lower.contains("unable to download")
        || lower.contains("network")
        || lower.contains("connection")
        || lower.contains("timed out")
        || lower.contains("access is denied")
        || lower.contains("permission denied")
    {
        StreamError::Network(stderr.trim().to_string())
    } else {
        StreamError::Extraction(stderr.trim().to_string())
    }
}

fn is_bot_challenge(err: &StreamError) -> bool {
    matches!(err, StreamError::Network(m) if m.contains("bot challenge"))
        || matches!(err, StreamError::Extraction(m) if m.to_lowercase().contains("sign in to confirm"))
}

/// Errors worth retrying with the next player_client candidate: a bot
/// challenge, or a 403 / PO-token rejection (`Expired`).
fn is_retryable_with_other_client(err: &StreamError) -> bool {
    is_bot_challenge(err) || matches!(err, StreamError::Expired(_))
}

/// High-Quality Stream Extractor using `yt-dlp` with automatic binary
/// provisioning. One code path covers YouTube, YouTube Music, and Bandcamp —
/// yt-dlp already normalizes them under a single `-j` call.
pub struct YtDlpStreamExtractor;

impl YtDlpStreamExtractor {
    #[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
    pub fn extract_video_id(input: &str) -> String {
        let trimmed = input.trim();
        // Handle attribution_link?u=/watch%3Fv%3DID (V10)
        if trimmed.contains("attribution_link") {
            if let Some(u) = trimmed.split("u=").nth(1) {
                let decoded = urlencoding::decode(u).unwrap_or_default().to_string();
                if decoded.contains("v=") {
                    return decoded
                        .split("v=")
                        .nth(1)
                        .unwrap_or("")
                        .split('&')
                        .next()
                        .unwrap_or("")
                        .to_string();
                }
            }
        }
        if trimmed.contains("v=") {
            trimmed
                .split("v=")
                .nth(1)
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
                .to_string()
        } else if trimmed.contains("youtu.be/") {
            trimmed
                .split("youtu.be/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string()
        } else if trimmed.contains("/shorts/") {
            trimmed
                .split("/shorts/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string()
        } else if trimmed.contains("/embed/") {
            trimmed
                .split("/embed/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
                .split('&')
                .next()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string()
        } else if trimmed.contains("/watch/") {
            trimmed
                .split("/watch/")
                .nth(1)
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("")
                .to_string()
        } else {
            trimmed.to_string()
        }
    }

    /// Detect which source a URL belongs to. All three are handled identically
    /// by the extractor; `source` is metadata only.
    pub fn detect_source(url: &str) -> &'static str {
        let lower = url.to_ascii_lowercase();
        if lower.contains("music.youtube.com") {
            "youtube_music"
        } else if lower.contains("youtube.com") || lower.contains("youtu.be") {
            "youtube"
        } else if lower.contains("bandcamp.com") {
            "bandcamp"
        } else {
            "other"
        }
    }

    // ---- binary provisioning -------------------------------------------------

    /// Locate the app-managed `yt-dlp` in `app_dir` (downloading it if
    /// needed), falling back to a system `yt-dlp` on PATH.
    /// Cached binary decision (perf F11): the `yt-dlp --version` spawn plus
    /// path probes run ONCE per process instead of once per resolve.
    /// Only `Some` is cached — a failed provision retries on the next call
    /// (the network may have been down), so a transient failure can heal.
    pub async fn ensure_ytdlp_binary(app_dir: &Path) -> Option<PathBuf> {
        if let Some(path) = Self::custom_binary(app_dir) {
            return Some(path);
        }
        static CACHE: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
        if let Some(hit) = CACHE.get().and_then(|o| o.clone()) {
            return Some(hit);
        }
        let found = Self::ensure_ytdlp_binary_uncached(app_dir).await;
        if found.is_some() {
            let _ = CACHE.set(found.clone());
        }
        found
    }

    fn custom_binary(app_dir: &Path) -> Option<PathBuf> {
        let configured = std::fs::read_to_string(app_dir.join("yt-dlp.custom-path")).ok()?;
        let path = PathBuf::from(configured);
        (path.is_absolute() && path.is_file()).then_some(path)
    }

    pub async fn configure_binary(app_dir: &Path, path: &Path) -> Result<String, String> {
        let name = path.file_name().and_then(|part| part.to_str()).unwrap_or_default();
        let name = name.to_ascii_lowercase();
        if !path.is_absolute() || !path.is_file() || !name.starts_with("yt-dlp")
            || (cfg!(windows) && !name.ends_with(".exe"))
        {
            return Err("Choose a yt-dlp executable.".into());
        }
        let version = tokio::time::timeout(Duration::from_secs(8), Self::version(path))
            .await.ok().flatten().ok_or("Could not run the selected yt-dlp executable.")?;
        let path = path.to_str().ok_or("The executable path could not be saved.")?;
        std::fs::write(app_dir.join("yt-dlp.custom-path"), path)
            .map_err(|error| error.to_string())?;
        Ok(version)
    }

    /// Why the most recent download attempt failed (`None` after a success
    /// or before any attempt).
    pub fn last_provision_failure() -> Option<ProvisionFailure> {
        LAST_PROVISION_FAILURE.lock().ok().and_then(|g| *g)
    }

    async fn runs(bin: &Path) -> bool {
        no_console_window(Command::new(bin))
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false)
    }

    async fn ensure_ytdlp_binary_uncached(app_dir: &Path) -> Option<PathBuf> {
        // The app-managed copy comes first: it is checksum-verified and kept
        // current. A copy in the shared temp dir is never trusted, since any
        // process can write there.
        let binary_name = if cfg!(windows) {
            "yt-dlp.exe"
        } else {
            "yt-dlp"
        };
        let local_path = app_dir.join(binary_name);
        if local_path.exists() {
            return Some(local_path);
        }
        if let Some(path) = Self::download_verified(app_dir, &local_path).await {
            return Some(path);
        }
        let system = PathBuf::from("yt-dlp");
        if Self::runs(&system).await {
            info!("[yt-dlp] using system yt-dlp from PATH");
            return Some(system);
        }
        warn!("[yt-dlp] no usable yt-dlp (download failed and none on PATH)");
        None
    }

    /// Download the latest release asset for this platform and check it
    /// against the release's `SHA2-256SUMS` before keeping it.
    async fn download_verified(app_dir: &Path, local_path: &Path) -> Option<PathBuf> {
        const RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
        let asset = if cfg!(windows) {
            "yt-dlp.exe"
        } else if cfg!(target_os = "macos") {
            "yt-dlp_macos"
        } else {
            "yt-dlp"
        };
        let download_url = format!("{RELEASE}/{asset}");
        info!(
            "[yt-dlp] downloading {} to {}",
            download_url,
            local_path.display()
        );
        let _ = std::fs::create_dir_all(app_dir);

        let result = Self::download_verified_inner(RELEASE, local_path, &download_url, asset).await;
        set_provision_failure(result.as_ref().err().copied());
        result.ok()
    }

    async fn download_verified_inner(
        release: &str,
        local_path: &Path,
        download_url: &str,
        asset: &str,
    ) -> Result<PathBuf, ProvisionFailure> {
        let sums = match HTTP_CLIENT
            .get(format!("{release}/SHA2-256SUMS"))
            .timeout(SUMS_TIMEOUT)
            .send()
            .await
        {
            Ok(res) if res.status().is_success() => res
                .text()
                .await
                .map_err(|_| ProvisionFailure::Unreachable)?,
            Ok(res) => {
                warn!(
                    "[yt-dlp] checksum list download failed: HTTP {}",
                    res.status()
                );
                return Err(ProvisionFailure::from_status(res.status()));
            }
            Err(e) => {
                warn!("[yt-dlp] checksum list request failed: {}", e);
                return Err(ProvisionFailure::Unreachable);
            }
        };
        let Some(expected) = expected_sha256(&sums, asset) else {
            warn!("[yt-dlp] no checksum listed for {asset}");
            return Err(ProvisionFailure::Other);
        };

        let bytes = match HTTP_CLIENT
            .get(download_url)
            .timeout(BINARY_TIMEOUT)
            .send()
            .await
        {
            Ok(res) if res.status().is_success() => res
                .bytes()
                .await
                .map_err(|_| ProvisionFailure::Unreachable)?,
            Ok(res) => {
                warn!("[yt-dlp] download failed: HTTP {}", res.status());
                return Err(ProvisionFailure::from_status(res.status()));
            }
            Err(e) => {
                warn!("[yt-dlp] download request failed: {}", e);
                return Err(ProvisionFailure::Unreachable);
            }
        };
        let actual = {
            use sha2::{Digest, Sha256};
            hex::encode(Sha256::digest(&bytes))
        };
        if actual != expected {
            warn!("[yt-dlp] checksum mismatch for {asset} (expected {expected}, got {actual}); discarding");
            return Err(ProvisionFailure::Other);
        }

        // Write under a temp name and rename, so a half-written file is never run.
        let partial = local_path.with_extension("partial");
        if std::fs::write(&partial, &bytes).is_err() {
            warn!("[yt-dlp] cannot write {}", partial.display());
            return Err(ProvisionFailure::Other);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o755));
        }
        if std::fs::rename(&partial, local_path).is_err() || !Self::runs(local_path).await {
            warn!(
                "[yt-dlp] downloaded binary does not run; removing {}",
                local_path.display()
            );
            let _ = std::fs::remove_file(&partial);
            let _ = std::fs::remove_file(local_path);
            return Err(ProvisionFailure::Other);
        }
        info!(
            "[yt-dlp] provisioned verified yt-dlp at {}",
            local_path.display()
        );
        Ok(local_path.to_path_buf())
    }

    /// Attempt an in-place self-update (`yt-dlp -U`). Used at startup and when
    /// extraction reports yt-dlp is outdated, so YouTube/YT Music keep working
    /// after YouTube changes its internals.
    pub async fn self_update(bin: &Path) -> bool {
        info!("[yt-dlp] Running self-update (-U)...");
        let mut cmd = no_console_window(Command::new(bin));
        cmd.arg("-U")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        // `-U` talks to GitHub too: where GitHub is blackholed it would hang
        // and leave "Updating…" on screen forever.
        let status = match tokio::time::timeout(SELF_UPDATE_TIMEOUT, cmd.status()).await {
            Ok(r) => r,
            Err(_) => {
                warn!(
                    "[yt-dlp] Self-update timed out after {:?} (GitHub unreachable?)",
                    SELF_UPDATE_TIMEOUT
                );
                return false;
            }
        };
        match status {
            Ok(s) if s.success() => {
                info!("[yt-dlp] Self-update succeeded");
                true
            }
            Ok(s) => {
                warn!("[yt-dlp] Self-update exited with status {:?}", s.code());
                false
            }
            Err(e) => {
                warn!("[yt-dlp] Self-update failed to run: {}", e);
                false
            }
        }
    }

    /// `yt-dlp --version` output (e.g. `2026.08.19`), if it runs.
    pub async fn version(bin: &Path) -> Option<String> {
        let out = no_console_window(Command::new(bin))
            .arg("--version")
            .kill_on_drop(true)
            .stderr(Stdio::null())
            .output()
            .await
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .filter(|v| !v.is_empty())
    }

    /// Background maintenance: ensure a binary exists, wait a few seconds so it
    /// doesn't fight a cold start, then self-update at most once a day
    /// (an "outdated" extraction error still triggers an immediate update).
    pub async fn background_self_update(app_dir: &Path) {
        const UPDATE_INTERVAL: Duration = Duration::from_secs(24 * 3600);
        tokio::time::sleep(Duration::from_secs(6)).await;
        if Self::custom_binary(app_dir).is_some() {
            return;
        }
        let Some(bin) = Self::ensure_ytdlp_binary(app_dir).await else {
            return;
        };
        let stamp = app_dir.join("yt-dlp.last-update");
        let recent = std::fs::metadata(&stamp)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age < UPDATE_INTERVAL);
        if recent {
            return;
        }
        if Self::self_update(&bin).await {
            let _ = std::fs::write(&stamp, b"");
        }
    }

    // ---- unified extraction --------------------------------------------------

    /// Resolve a direct media URL *and* normalized metadata in a single yt-dlp
    /// pass (`-j`). This is the single entry point for YouTube, YouTube Music,
    /// and Bandcamp.
    pub async fn resolve_stream_url(
        app_dir: &Path,
        url: &str,
        cookies_from_browser: Option<&str>,
    ) -> Result<ResolvedTrack, StreamError> {
        let bin = Self::ensure_ytdlp_binary(app_dir)
            .await
            .ok_or_else(|| StreamError::Network("yt-dlp binary unavailable".to_string()))?;

        let first = Self::resolve_impl(&bin, url, cookies_from_browser).await;
        if matches!(first, Err(StreamError::YtdlpOutdated(_))) && Self::custom_binary(app_dir).as_ref() != Some(&bin) {
            // YouTube changed its internals; spawn background self-update so user call isn't blocked synchronously
            let bin_buf = bin.clone();
            tokio::spawn(async move {
                info!("[yt-dlp] Outdated error detected, running background self-update...");
                let _ = Self::self_update(&bin_buf).await;
            });
        }
        first
    }

    /// Run yt-dlp once with an argument array (never a shell string) and parse
    /// the `-j` JSON line into a `ResolvedTrack`.
    async fn resolve_impl(bin: &Path, url: &str, cookies_from_browser: Option<&str>) -> Result<ResolvedTrack, StreamError> {
        debug!("[yt-dlp] extracting for url={}", url);

        let is_youtube =
            url.contains("youtube.com") || url.contains("youtu.be") || url.starts_with("ytsearch");

        // Build ranked list of extractor-args to try for YouTube-family URLs.
        // First: PO token if available (most reliable), then fallback player_clients
        // that often bypass bot checks when PO token is unavailable or stale.
        let mut extractor_candidates: Vec<Option<String>> = Vec::new();
        if is_youtube {
            if let Some(tok) = crate::pot_sidecar::PotSidecar::get_token().await {
                debug!("[yt-dlp] injecting PO token into yt-dlp extractor args");
                extractor_candidates.push(Some(format!(
                    "youtube:po_token=web.gvs+{},mweb.gvs+{}",
                    tok.po_token, tok.po_token
                )));
                // Also try android PO token variant
                extractor_candidates.push(Some(format!(
                    "youtube:po_token=web.gvs+{};player_client=android,web",
                    tok.po_token
                )));
            }
            // Fallbacks that often bypass "Sign in to confirm you're not a bot" without PO token
            extractor_candidates.push(Some("youtube:player_client=android".to_string()));
            extractor_candidates.push(Some("youtube:player_client=android,web".to_string()));
            extractor_candidates.push(Some("youtube:player_client=tv".to_string()));
            extractor_candidates.push(None); // no extractor args
        } else {
            extractor_candidates.push(None); // Bandcamp etc. — no extractor-args needed
        }

        let total_candidates = extractor_candidates.len();
        let mut last_err: Option<StreamError> = None;
        for (attempt_idx, extractor_args) in extractor_candidates.into_iter().enumerate() {
            if attempt_idx > 0 {
                debug!("[yt-dlp] retry attempt {} for url={}", attempt_idx + 1, url);
            }
            let mut base_args: Vec<&str> = vec![
                "-j",
                "-f",
                FORMAT_SELECTOR,
                "--no-playlist",
                "--no-warnings",
            ];
            if let Some(ref ea) = extractor_args {
                base_args.push("--extractor-args");
                base_args.push(ea);
            }
            // User explicitly selected this browser after the bot challenge.
            // yt-dlp reads the profile directly; Sadda never copies cookie data.
            if let Some(browser) = cookies_from_browser {
                base_args.push("--cookies-from-browser");
                base_args.push(browser);
            }
            // `--` ends option parsing, so a URL starting with `-` can't be
            // read as a yt-dlp flag.
            base_args.push("--");
            base_args.push(url);

            // Use spawn_no_console so yt-dlp AND any ffmpeg it launches for audio
            // conversion are placed in a Windows Job Object — preventing the CMD
            // window flash that would otherwise appear for grandchild processes.
            // kill_on_drop + explicit kill on timeout guarantee no orphaned
            // yt-dlp/ffmpeg survives a timed-out extraction (job-close kill
            // reaps grandchildren on Windows).
            let mut cmd = no_console_window(Command::new(bin));
            cmd.args(&base_args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            let output = match tokio::time::timeout(RESOLVE_TIMEOUT, async {
                // `_job` must outlive the child (see JobGuard).
                let (child, _job) = spawn_no_console(cmd)
                    .await
                    .map_err(|e| StreamError::Network(format!("failed to spawn yt-dlp: {e}")))?;
                // `kill_on_drop(true)` was set on the Command above: if this
                // timeout fires, the future is dropped, the Child is dropped,
                // and the yt-dlp process is terminated (job-close reaps
                // grandchildren on Windows). No orphan survives.
                let out = child.wait_with_output().await.map_err(|e| {
                    StreamError::Network(format!("failed to read yt-dlp output: {e}"))
                })?;
                Ok::<_, StreamError>(out)
            })
            .await
            {
                Ok(Ok(o)) => o,
                Ok(Err(e)) => {
                    // Spawn error — not retryable across player_client variants
                    return Err(e);
                }
                Err(_) => {
                    // Timeout on this variant — the timed-out future is dropped
                    // (kill_on_drop terminates the child) — try next fallback.
                    warn!("[yt-dlp] timeout ({}s) for {} with args {:?} — child killed, trying next fallback", RESOLVE_TIMEOUT.as_secs(), url, extractor_args);
                    last_err = Some(StreamError::Timeout);
                    continue;
                }
            };

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let err = classify_error(&stderr, url);
                warn!(
                    "[yt-dlp] failed for {} (args={:?}): {}",
                    url,
                    extractor_args,
                    stderr.trim()
                );
                if matches!(err, StreamError::BotChallenge(_)) {
                    return Err(err);
                }
                if matches!(err, StreamError::Expired(_))
                    && extractor_args
                        .as_deref()
                        .is_some_and(|a| a.contains("po_token"))
                {
                    // The token we injected was refused: drop it so the next
                    // resolve mints a fresh one instead of reusing it for 6h.
                    crate::pot_sidecar::PotSidecar::invalidate().await;
                }
                if is_retryable_with_other_client(&err) && attempt_idx + 1 < total_candidates {
                    debug!(
                        "[yt-dlp] {} on attempt {} — trying next player_client",
                        if is_bot_challenge(&err) {
                            "bot challenge"
                        } else {
                            "403 / token rejected"
                        },
                        attempt_idx + 1
                    );
                    last_err = Some(err);
                    continue;
                }
                return Err(err);
            }

            let stdout_str = String::from_utf8_lossy(&output.stdout);
            let line = stdout_str.lines().next().unwrap_or("");
            if line.trim().is_empty() {
                let e = StreamError::Extraction("yt-dlp produced no output".to_string());
                if attempt_idx + 1 < total_candidates {
                    last_err = Some(e);
                    continue;
                }
                return Err(e);
            }
            match Self::parse_track(line, url) {
                Ok(track) => return Ok(track),
                Err(e) => {
                    if attempt_idx + 1 < total_candidates {
                        last_err = Some(e);
                        continue;
                    }
                    return Err(e);
                }
            }
        }
        Err(last_err
            .unwrap_or_else(|| StreamError::Extraction("all yt-dlp fallbacks failed".to_string())))
    }

    fn parse_track(line: &str, original_url: &str) -> Result<ResolvedTrack, StreamError> {
        let v: serde_json::Value = serde_json::from_str(line)
            .map_err(|e| StreamError::Extraction(format!("invalid yt-dlp JSON: {e}")))?;

        // `url` is the opaque direct media URL — keep it whole from here on out.
        let stream_url = v
            .get("url")
            .and_then(|u| u.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| StreamError::Extraction("no stream url in yt-dlp output".to_string()))?;

        let get = |key: &str| v.get(key).and_then(|x| x.as_str()).map(|s| s.to_string());
        let artist = get("artist")
            .or_else(|| get("uploader"))
            .or_else(|| get("channel"))
            .unwrap_or_default();

        let duration = v
            .get("duration")
            .and_then(|d| d.as_f64().or_else(|| d.as_u64().map(|n| n as f64)));

        // http_headers contains the UA / Referer / Origin yt-dlp used; pass them
        // through to the streaming client so googlevideo doesn't throttle/block.
        let mut headers: HashMap<String, String> = HashMap::new();
        if let Some(h) = v.get("http_headers").and_then(|x| x.as_object()) {
            for (k, val) in h {
                if let Some(s) = val.as_str() {
                    headers.insert(k.to_ascii_lowercase(), s.to_string());
                }
            }
        }

        let source_str = Self::detect_source(original_url);
        let source_type = match source_str {
            "youtube_music" => Some(crate::models::StreamSource::RustyPipe),
            "youtube" => Some(crate::models::StreamSource::YtDlpDirect),
            "bandcamp" => Some(crate::models::StreamSource::Bandcamp),
            _ => Some(crate::models::StreamSource::Other),
        };

        Ok(ResolvedTrack {
            stream_url,
            title: get("title").unwrap_or_default(),
            artist,
            thumbnail: get("thumbnail"),
            duration_sec: duration,
            source: source_str.to_string(),
            source_type,
            headers,
            loudness_db: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "needs network access to YouTube; run with `cargo test -- --ignored`"]
    async fn test_ytdlp_stream_resolution_with_po_token() {
        let app_dir = std::env::var("APPDATA")
            .map(|a| std::path::PathBuf::from(a).join("com.sadda.desktop"))
            .unwrap_or_else(|_| std::env::temp_dir().join("com.sadda.desktop"));
        let _ = std::fs::create_dir_all(&app_dir);

        // Ensure sidecar is started so PO tokens are injected
        crate::pot_sidecar::PotSidecar::start(&app_dir).await;

        let video_url = "https://www.youtube.com/watch?v=A0mPgF2LEi0";
        let res = YtDlpStreamExtractor::resolve_stream_url(&app_dir, video_url, None).await;
        assert!(
            res.is_ok(),
            "yt-dlp stream resolution failed: {:?}",
            res.err()
        );
        let track = res.unwrap();
        assert!(!track.stream_url.is_empty(), "Stream URL must not be empty");
        assert!(
            track.stream_url.starts_with("http"),
            "Stream URL must be HTTP(S)"
        );
        println!(
            "Resolved track: '{}' by '{}' -> {}",
            track.title, track.artist, track.stream_url
        );
    }
}

/// The SHA-256 for `asset` from a yt-dlp `SHA2-256SUMS` file
/// (`<hex>  <name>` per line).
fn expected_sha256(sums: &str, asset: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == asset && hash.len() == 64).then(|| hash.to_lowercase())
    })
}

#[cfg(test)]
mod checksum_tests {
    use super::expected_sha256;

    #[test]
    fn picks_the_exact_asset_line() {
        let a = "a".repeat(64);
        let b = "B".repeat(64);
        let sums = format!("{a}  yt-dlp_macos\n{b}  yt-dlp\n{a}  yt-dlp.exe\n");
        assert_eq!(expected_sha256(&sums, "yt-dlp"), Some("b".repeat(64)));
        assert_eq!(expected_sha256(&sums, "yt-dlp_linux"), None);
    }
}

/// Regression tests for the playback failure taxonomy
/// (docs/PLAYBACK_FAILURES.md), yt-dlp side.
#[cfg(test)]
mod failure_taxonomy_tests {
    use super::{classify_error, is_retryable_with_other_client, StreamError};

    const URL: &str = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

    // Failure class: PO token expiry. A 403 used to be classed as a plain
    // network error and ended the tier on the first player_client.
    #[test]
    fn http_403_is_a_retryable_token_rejection() {
        let err = classify_error(
            "ERROR: [youtube] dQw4w9WgXcQ: unable to download video data: HTTP Error 403: Forbidden",
            URL,
        );
        assert!(matches!(err, StreamError::Expired(_)), "got {err:?}");
        assert!(is_retryable_with_other_client(&err));
    }

    #[test]
    fn po_token_warning_is_a_token_rejection() {
        let err = classify_error(
            "ERROR: [youtube] x: The provided PO Token was rejected",
            URL,
        );
        assert!(matches!(err, StreamError::Expired(_)), "got {err:?}");
    }

    #[test]
    fn bot_challenge_stays_retryable() {
        let err = classify_error(
            "ERROR: [youtube] x: Sign in to confirm you're not a bot",
            URL,
        );
        assert!(is_retryable_with_other_client(&err));
    }

    // Failure class: network. Another player_client will not fix a dead
    // connection, so the tier fails fast and the chain moves on.
    // (A per-attempt timeout has its own `continue` in the loop.)
    #[test]
    fn connection_failure_is_network_and_not_retried_per_client() {
        let err = classify_error(
            "ERROR: Unable to download webpage: <urlopen error [Errno 101] Network is unreachable>",
            URL,
        );
        assert!(matches!(err, StreamError::Network(_)), "got {err:?}");
        assert!(!is_retryable_with_other_client(&err));
    }
}
