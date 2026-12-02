//! Global librespot session holder for the Sonora-parity Spotify stack.
//! Single-writer: `login`/`restore` acquire the write lock, readers clone the
//! `Session` handle (cheap, internally `Arc`).

use std::path::PathBuf;
use std::sync::LazyLock;

use anyhow::{Context as _, Result};
use librespot_core::Session;
use tokio::sync::RwLock;

use super::auth::{self, AuthConfig};

static SESSION: LazyLock<RwLock<Option<Session>>> = LazyLock::new(|| RwLock::new(None));
/// One restore at a time: concurrent callers wait and reuse its session.
static RESTORE_FLIGHT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The held session if it is still connected.
async fn live() -> Option<Session> {
    current().await.filter(|s| !s.is_invalid())
}

/// Hold `session`, shutting down the one it replaces (it kept its
/// connection open before).
async fn hold(session: Session) {
    if let Some(old) = SESSION.write().await.replace(session) {
        old.shutdown();
    }
}

fn cache_dir(app_dir: &PathBuf) -> PathBuf {
    app_dir.join("spotify")
}

pub fn config_for(app_dir: &PathBuf) -> AuthConfig {
    AuthConfig::from_env(cache_dir(app_dir))
}

pub async fn current() -> Option<Session> {
    SESSION.read().await.clone()
}

pub async fn status() -> serde_json::Value {
    let guard = SESSION.read().await;
    match guard.as_ref() {
        None => serde_json::json!({ "connected": false, "mode": "disconnected" }),
        Some(s) => {
            let invalid = s.is_invalid();
            serde_json::json!({
                "connected": !invalid,
                "mode": if invalid { "invalid" } else { "librespot" },
                "username": s.username(),
            })
        }
    }
}

/// Restore from cached credentials (no browser). Returns `true` when a live
/// Premium session was recovered.
///
/// A live session is kept: the frontend asks every 2 min (and on `online`),
/// and each call used to open a new Spotify connection, replacing a healthy
/// one without closing it (629 reconnects in three days of the app log).
pub async fn restore(app_dir: &PathBuf) -> Result<bool> {
    if live().await.is_some() {
        return Ok(true);
    }
    let _flight = RESTORE_FLIGHT.lock().await;
    if live().await.is_some() {
        return Ok(true);
    }
    let config = config_for(app_dir);
    match auth::restore(&config).await? {
        None => Ok(false),
        Some(session) => {
            hold(session).await;
            Ok(true)
        }
    }
}

/// Interactive login (opens the browser, waits for the localhost callback).
/// `on_url` surfaces the authorize URL for the UI fallback.
pub async fn login(app_dir: &PathBuf, on_url: Option<auth::UrlCallback>) -> Result<String> {
    let config = config_for(app_dir);
    let session = auth::login(&config, on_url).await?;
    let username = session.username();
    hold(session).await;
    Ok(username)
}

/// Reuse the token from the shared Spotify Connect flow for a Premium session.
pub async fn connect_token(app_dir: &PathBuf, client_id: &str, token: &str) -> Result<String> {
    let mut config = config_for(app_dir);
    config.client_id = client_id.to_owned();
    let session = auth::connect_token(&config, token).await?;
    let username = session.username();
    crate::spotify_native::reset().await;
    hold(session).await;
    Ok(username)
}

pub async fn logout(app_dir: &PathBuf) {
    let _flight = RESTORE_FLIGHT.lock().await;
    crate::spotify_native::reset().await;
    if let Some(s) = SESSION.write().await.take() {
        s.shutdown();
    }
    auth::forget(&config_for(app_dir));
}

/// Ensure a live session, restoring from cache when possible.
pub async fn require(app_dir: &PathBuf) -> Result<Session> {
    if let Some(s) = live().await {
        return Ok(s);
    }
    restore(app_dir)
        .await
        .context("no cached Spotify session; sign in first")?;
    current()
        .await
        .context("Spotify session restore reported success but no session is held")
}
