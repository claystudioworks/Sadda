//! OS-keychain secure storage for high-value secrets (OAuth tokens, client
//! secrets). Sonora keeps per-provider `credentials.json` at 0600 and has no
//! keyring; Sadda keeps everything in SQLite at 0600. This module layers the
//! OS keychain (Credential Manager / Keychain / Secret Service) on top with
//! transparent SQLite fallback, so secrets survive keychain outages and
//! headless Linux (no dbus) without losing function.
//!
//! Service namespace: `com.sadda.desktop`, account = setting key.

const SERVICE: &str = "com.sadda.desktop";

/// High-value keys that prefer the keychain. Everything else stays in SQLite.
/// Subsonic is a server password; Libre.fm carries an API secret + session key
/// — all three must be treated like the OAuth tokens above.
const SECURE_KEYS: &[&str] = &[
    "spotify_oauth_token",
    "spotify_refresh_token",
    "spotify_client_id",
    "spotify_client_secret",
    "lastfm_session_key",
    "soundcloud_oauth_token",
    "subsonic_pass",
    "librefm_api_key",
    "librefm_api_secret",
    "librefm_session_key",
    // Provider app credentials the user supplies (never compiled in).
    "tidal_auth_client_id",
    "tidal_auth_client_secret",
    "tidal_request_client_id",
    "tidal_request_client_secret",
    "genius_access_token",
    "lastfm_api_secret",
    "deezer_master_key",
    "apple_bearer_token",
    "apple_user_token",
];

pub fn is_secure_key(key: &str) -> bool {
    SECURE_KEYS.contains(&key)
}

fn entry(key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

pub fn get(key: &str) -> Option<String> {
    entry(key).ok()?.get_password().ok()
}

pub fn set(key: &str, val: &str) -> Result<(), String> {
    entry(key)?.set_password(val).map_err(|e| e.to_string())
}

pub fn delete(key: &str) -> Result<(), String> {
    let e = entry(key)?;
    match e.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
