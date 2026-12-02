//! Embedded Hi-Fi (Tidal) API service.
//!
//! Runs the `hifi-api` crate (Rust rewrite) in-process on an ephemeral
//! localhost port, replacing the external Python sidecar. All interaction
//! from the rest of the app goes through [`base_url`], so no core logic
//! changes are needed — consumers keep treating it as an HTTP base URL.
//!
//! Lifecycle:
//! 1. On startup, if the Hi-Fi source is enabled and no explicit external
//!    URL is configured, [`start_embedded`] binds `127.0.0.1:0`.
//! 2. Accounts are bootstrapped once: migrated from a user-supplied legacy
//!    `token.json` (binimum/hifi-api format) if present, otherwise left empty.
//! 3. The bound URL is cached in memory and served via [`base_url`].

use std::path::PathBuf;
use std::sync::{LazyLock, OnceLock};

use serde_json::Value;

static BASE_URL: OnceLock<String> = OnceLock::new();

/// Dedicated persistent runtime for the embedded Hi-Fi server.
///
/// Tauri's own async runtime isn't initialized yet inside the `.setup()`
/// closure (so `tauri::async_runtime::block_on` panics there), and a temporary
/// runtime would drop the Axum server tasks spawned by `serve`. A lazily-built
/// multi-thread runtime owned by this module solves both.
static RUNTIME: LazyLock<tokio::runtime::Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("failed to build embedded hifi runtime")
});

/// Settings keys holding the user's Tidal app credentials (keychain-backed).
pub const TIDAL_CREDENTIAL_KEYS: [&str; 4] = [
    "tidal_auth_client_id",
    "tidal_auth_client_secret",
    "tidal_request_client_id",
    "tidal_request_client_secret",
];

/// Hand the user's Tidal app credentials (if all four are set) to the
/// embedded crate. Env vars still apply when these are absent.
pub fn apply_app_credentials(db: &crate::db::DatabaseManager) {
    let [a, b, c, d] =
        TIDAL_CREDENTIAL_KEYS.map(|k| db.get_setting(k).unwrap_or_default().trim().to_string());
    hifi_api::credentials::configure(Some(hifi_api::credentials::TidalAppCredentials {
        auth_client_id: a,
        auth_client_secret: b,
        request_client_id: c,
        request_client_secret: d,
    }));
}

/// The embedded instance's base URL, if it was started this session.
pub fn base_url() -> Option<&'static str> {
    BASE_URL.get().map(|s| s.as_str())
}

/// Start the embedded hifi-api server.
///
/// * `data_dir` — persistent app-data directory; the crate's SQLite DB
///   (accounts, tokens, settings) lives at `<data_dir>/hifi/hifi.db`.
/// * `country_code` — Tidal region code (e.g. "US").
/// * `legacy_token_json` — optional path to a binimum-style `token.json`
///   used to bootstrap accounts on first run.
pub async fn start_embedded(
    data_dir: PathBuf,
    country_code: String,
    legacy_token_json: Option<PathBuf>,
) -> Result<String, String> {
    if let Some(existing) = BASE_URL.get() {
        return Ok(existing.clone());
    }

    let db_dir = data_dir.join("hifi");
    std::fs::create_dir_all(&db_dir).map_err(|e| format!("failed to create hifi data dir: {e}"))?;
    let db_path = db_dir.join("hifi.db");

    // SECURITY: this used to be an empty string, which made the admin API's auth
    // check a no-op (`if admin_key.is_empty() { allow }`). The admin routes list
    // and mutate Tidal accounts — including their refresh tokens — so any local
    // process (or a web page able to reach loopback) could read them. A random
    // per-process key is generated now; nothing in the app calls /admin, so this
    // is invisible to legitimate use.
    let admin_key = crate::security::random_token();
    let config = hifi_api::config::Config::custom(
        db_path.to_string_lossy().to_string(),
        admin_key,
        country_code,
        "127.0.0.1".to_string(),
        0, // ephemeral port
    );

    let state = hifi_api::build_state(config, None).await;
    migrate_legacy_accounts(&state, legacy_token_json).await?;

    let addr = hifi_api::serve(state)
        .await
        .map_err(|e| format!("failed to bind embedded hifi server: {e}"))?;

    let url = format!("http://{addr}");
    log::info!("[HiFi Embedded] serving at {url}");

    let _ = BASE_URL.set(url.clone());
    Ok(url)
}

/// Blocking variant of [`start_embedded`] for synchronous contexts such as
/// Tauri's `.setup()` closure. Runs on the module's dedicated runtime (which
/// also hosts the server tasks afterwards). Bounded by a 10 s timeout so a
/// wedged startup can't hang app launch.
pub fn start_embedded_sync(
    data_dir: PathBuf,
    country_code: String,
    legacy_token_json: Option<PathBuf>,
) -> Result<String, String> {
    RUNTIME.block_on(async {
        match tokio::time::timeout(
            std::time::Duration::from_secs(10),
            start_embedded(data_dir, country_code, legacy_token_json),
        )
        .await
        {
            Ok(res) => res,
            Err(_) => Err("embedded hifi startup timed out".to_string()),
        }
    })
}

/// Ensure the embedded server is running, starting it on-demand if needed.
/// Returns the base URL if successful. Used after user saves HiFi settings
/// so the endpoint is always available without requiring an app restart.
pub fn ensure_running(
    data_dir: PathBuf,
    country_code: String,
    legacy_token_json: Option<PathBuf>,
) -> Result<String, String> {
    if let Some(url) = base_url() {
        return Ok(url.to_string());
    }
    start_embedded_sync(data_dir, country_code, legacy_token_json)
}

/// Locate a user-supplied legacy `token.json` to import accounts from:
/// `HIFI_TOKEN_JSON` (explicit path) or `<app data>/token.json`.
pub fn resolve_legacy_token_path(data_dir: &PathBuf) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("HIFI_TOKEN_JSON") {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    let p = data_dir.join("token.json");
    p.exists().then_some(p)
}

/// One-time migration of accounts from a binimum/hifi-api `token.json`
/// (array of `{client_ID, client_secret, refresh_token, userID}` entries).
/// Skipped silently when the DB already has accounts or the file is absent.
async fn migrate_legacy_accounts(
    state: &hifi_api::AppState,
    path: Option<PathBuf>,
) -> Result<(), String> {
    // Repair any existing accounts that still carry URL-encoded secrets (pre-fix DBs)
    if state.account_manager.account_count().await > 0 {
        for acc in state.account_manager.list_accounts().await {
            if acc.client_secret.contains('%') {
                if let Ok(decoded) = urlencoding::decode(&acc.client_secret) {
                    let decoded = decoded.into_owned();
                    if decoded != acc.client_secret {
                        let _ = state
                            .account_manager
                            .update_account(&acc.id, None, None, Some(decoded.clone()), None, None)
                            .await;
                        log::info!(
                            "[HiFi Embedded] repaired URL-encoded secret for account {}",
                            acc.id
                        );
                    }
                }
            }
        }
        return Ok(());
    }
    let Some(path) = path.filter(|p| p.exists()) else {
        return Ok(());
    };
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("invalid token.json in {}: {e}", path.display()))?;
    let entries = match parsed {
        Value::Array(arr) => arr,
        Value::Object(_) => vec![parsed],
        _ => return Ok(()),
    };

    let mut migrated = 0usize;
    for entry in entries {
        let client_id = entry
            .get("client_ID")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let client_secret = entry
            .get("client_secret")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let refresh_token = entry
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let user_id = entry
            .get("userID")
            .map(|v| v.to_string().trim_matches('"').to_string());

        if client_id.is_empty() || refresh_token.is_empty() {
            continue;
        }
        // URL-encoded secrets (the legacy file stores them pre-encoded).
        // Decode so basic_auth sends the raw secret (e.g. %3D -> =)
        // Legacy token.json files sometimes omit the secret; fall back to the
        // configured Tidal app credentials (never a compiled-in literal).
        let raw_secret = if client_secret.is_empty() {
            hifi_api::credentials::resolve()
                .map(|c| c.request_client_secret)
                .unwrap_or_default()
        } else {
            client_secret.to_string()
        };
        if raw_secret.is_empty() {
            continue; // nothing usable to migrate
        }
        let secret = urlencoding::decode(&raw_secret)
            .map(|s| s.into_owned())
            .unwrap_or(raw_secret);
        match state
            .account_manager
            .add_account(
                format!("Migrated account #{migrated}"),
                client_id.to_string(),
                secret,
                refresh_token.to_string(),
                user_id,
            )
            .await
        {
            Ok(_) => migrated += 1,
            Err(e) => log::warn!("[HiFi Embedded] failed to migrate an account: {e}"),
        }
    }
    if migrated > 0 {
        log::info!(
            "[HiFi Embedded] migrated {migrated} account(s) from {}",
            path.display()
        );
    }
    Ok(())
}
