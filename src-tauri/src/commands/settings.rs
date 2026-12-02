//! App settings, key-value store and launch-on-login commands.
//!
//! Moved out of lib.rs unchanged: pure move, no behaviour change.

use crate::*;

/// Provider credentials the user supplies in Settings (none are compiled in).
pub(crate) const PROVIDER_CREDENTIAL_KEYS: [&str; 3] =
    ["spotify_client_id", "spotify_desktop_client_id", "genius_access_token"];

/// Push user-supplied provider credentials into the modules that use them.
/// Called at startup and whenever one of those settings changes.
pub(crate) fn apply_provider_credentials(db: &DatabaseManager) {
    crate::hifi_embedded::apply_app_credentials(db);
    crate::spotify_sonora::auth::set_client_id(
        db.get_setting("spotify_client_id")
            .filter(|s| !s.trim().is_empty())
            .or_else(|| db.get_setting("spotify_desktop_client_id")),
    );
    crate::metadata::set_genius_token(db.get_setting("genius_access_token"));
}

/// Run blocking work (SQLite, OS keychain, which can wait on an unlock
/// prompt) off the UI thread. Sync Tauri commands run on the main thread.
pub(crate) async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("background task failed: {e}"))
}

#[tauri::command]
pub async fn save_app_setting(
    state: tauri::State<'_, AppState>,
    key: String,
    val: String,
) -> Result<(), AppError> {
    if key == "apple_storefront"
        && (val.len() != 2 || !val.bytes().all(|c| c.is_ascii_alphabetic()))
    {
        return Err(AppError::InvalidInput(
            "Apple Music storefront must be a two-letter country code".into(),
        ));
    }
    let db = state.db.clone();
    run_blocking(move || {
        // Secret keys go to the OS keychain (see DatabaseManager::save_setting).
        db.save_setting(&key, &val);
        if PROVIDER_CREDENTIAL_KEYS.contains(&key.as_str())
            || crate::hifi_embedded::TIDAL_CREDENTIAL_KEYS.contains(&key.as_str())
        {
            apply_provider_credentials(&db);
        }
    })
    .await
    .app_err()
}

#[tauri::command]
pub async fn get_app_setting(
    state: tauri::State<'_, AppState>,
    key: String,
) -> Result<Option<String>, AppError> {
    let db = state.db.clone();
    run_blocking(move || db.get_setting(&key)).await.app_err()
}

/// Batched settings read (perf F4): one IPC round-trip for N keys instead of
/// N sequential `get_app_setting` invokes (opening Settings fired 7+).
/// Semantics per key are identical to `get_app_setting`; a missing key maps to
/// `None`, never an error.
#[tauri::command]
pub async fn get_app_settings(
    state: tauri::State<'_, AppState>,
    keys: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<String>>, AppError> {
    let db = state.db.clone();
    run_blocking(move || {
        let mut out = std::collections::HashMap::with_capacity(keys.len());
        for key in keys {
            let val = db.get_setting(&key);
            out.insert(key, val);
        }
        out
    })
    .await
    .app_err()
}

/// Account-scoped heavy-payload KV (perf F12). New table; existing tables
/// untouched. Values are opaque JSON managed by the frontend.
#[tauri::command]
pub fn app_kv_get(
    state: tauri::State<'_, AppState>,
    user_id: String,
    key: String,
) -> Result<Option<String>, AppError> {
    Ok(state.db.kv_get(&user_id, &key))
}

#[tauri::command]
pub fn app_kv_set(
    state: tauri::State<'_, AppState>,
    user_id: String,
    key: String,
    value: String,
) -> Result<(), AppError> {
    state.db.kv_set(&user_id, &key, &value).app_err()
}

#[tauri::command]
pub fn app_kv_delete(
    state: tauri::State<'_, AppState>,
    user_id: String,
    key: String,
) -> Result<(), AppError> {
    state.db.kv_delete(&user_id, &key).app_err()
}

#[tauri::command]
pub async fn delete_app_setting(
    state: tauri::State<'_, AppState>,
    key: String,
) -> Result<(), AppError> {
    // delete_setting clears the keychain entry too for secret keys.
    let db = state.db.clone();
    run_blocking(move || db.delete_setting(&key))
        .await
        .app_err()
}

/// Builds a cross-platform auto-launch entry (registry on Windows, LaunchAgent
/// plist on macOS, .desktop autostart file on Linux) for the current executable.
pub(crate) fn build_autolaunch(minimized: bool) -> Result<auto_launch::AutoLaunch, String> {
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut builder = auto_launch::AutoLaunchBuilder::new();
    builder.set_app_name("Sadda");
    builder.set_app_path(&exe_path.to_string_lossy());
    #[cfg(target_os = "macos")]
    builder.set_use_launch_agent(true);
    if minimized {
        builder.set_args(&["--minimized"]);
    }
    builder.build().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_launch_on_login(
    state: tauri::State<'_, AppState>,
    mode: String,
) -> Result<bool, AppError> {
    match mode.as_str() {
        "minimized" | "normal" => {
            // Re-create the OS entry so an existing registration with the other
            // launch-arg variant (or a legacy one without args) is replaced.
            let autolaunch = build_autolaunch(mode == "minimized")?;
            let _ = autolaunch.disable();
            autolaunch.enable().map_err(|e| e.to_string())?;
        }
        _ => {
            // Off — best-effort disable of both variants.
            let _ = build_autolaunch(false)?.disable();
            let _ = build_autolaunch(true)?.disable();
        }
    }
    state.db.save_setting("launch_on_login", &mode);
    Ok(true)
}

#[tauri::command]
pub fn get_launch_on_login(state: tauri::State<'_, AppState>) -> Result<String, AppError> {
    let enabled = build_autolaunch(false)?
        .is_enabled()
        .map_err(|e| e.to_string())?;
    if !enabled {
        return Ok("off".into());
    }
    match state
        .db
        .get_setting("launch_on_login")
        .unwrap_or_default()
        .as_str()
    {
        "minimized" => Ok("minimized".into()),
        _ => Ok("normal".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_credential_keys_are_unique_snake_case_settings_names() {
        let mut seen = std::collections::HashSet::new();
        for key in PROVIDER_CREDENTIAL_KEYS {
            assert!(!key.is_empty());
            assert!(
                key.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{key}"
            );
            assert!(seen.insert(key), "{key} listed twice");
        }
    }

    #[test]
    fn changing_a_provider_credential_must_re_apply_it() {
        // The save path re-applies credentials only for keys in these lists;
        // a key missing from both would be saved but never take effect.
        for key in ["spotify_desktop_client_id", "genius_access_token"] {
            assert!(PROVIDER_CREDENTIAL_KEYS.contains(&key));
        }
    }
}
