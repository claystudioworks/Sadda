use crate::{AppError, IntoAppResult};
use log::{error, info, warn};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_notes: String,
    pub pub_date: String,
    pub download_url: String,
}

fn release_repository() -> Option<&'static str> {
    option_env!("SADDA_RELEASE_REPOSITORY")
        .filter(|repo| !repo.is_empty() && repo.split_once('/').is_some())
}

fn release_page() -> String {
    release_repository()
        .map(|repo| format!("https://github.com/{repo}/releases/latest"))
        .unwrap_or_default()
}

fn current_release_info(current_version: &str) -> UpdateInfo {
    UpdateInfo {
        current_version: current_version.to_string(),
        latest_version: current_version.to_string(),
        has_update: false,
        release_notes: "No update is available for this build.".to_string(),
        pub_date: "Current".to_string(),
        download_url: release_page(),
    }
}

#[tauri::command]
pub async fn check_app_update(app: tauri::AppHandle) -> Result<UpdateInfo, AppError> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    info!(
        "[check_app_update] checking update against current_version={}",
        current_version
    );

    if let Ok(updater) = app.updater() {
        match updater.check().await {
            Ok(Some(update)) => {
                info!("[check_app_update] found update version={}", update.version);
                return Ok(UpdateInfo {
                    current_version,
                    latest_version: update.version.clone(),
                    has_update: true,
                    release_notes: update
                        .body
                        .unwrap_or_else(|| "Bug fixes and improvements.".to_string()),
                    pub_date: update
                        .date
                        .map(|d| d.to_string())
                        .unwrap_or_else(|| "Recent".to_string()),
                    download_url: release_page(),
                });
            }
            Ok(None) => {
                info!("[check_app_update] app is up to date");
            }
            Err(e) => {
                warn!(
                    "[check_app_update] updater check returned notice/error: {}",
                    e
                );
            }
        }
    }

    // Fallback check against GitHub Releases API
    check_github_releases_fallback(&current_version)
        .await
        .app_err()
}

async fn check_github_releases_fallback(current_version: &str) -> Result<UpdateInfo, String> {
    let Some(repo) = release_repository() else {
        return Ok(current_release_info(current_version));
    };
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let client = reqwest::Client::builder()
        .user_agent("Sadda-Updater/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    if let Ok(resp) = client.get(&url).send().await {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let tag = json["tag_name"]
                    .as_str()
                    .unwrap_or(current_version)
                    .trim_start_matches('v')
                    .to_string();
                let body = json["body"]
                    .as_str()
                    .unwrap_or("Performance improvements and bug fixes.")
                    .to_string();
                let pub_date = json["published_at"]
                    .as_str()
                    .unwrap_or("Recently")
                    .to_string();
                let html_url = json["html_url"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(release_page);

                let has_update = is_version_newer(&tag, current_version);
                return Ok(UpdateInfo {
                    current_version: current_version.to_string(),
                    latest_version: tag,
                    has_update,
                    release_notes: body,
                    pub_date,
                    download_url: html_url,
                });
            }
        }
    }

    Ok(current_release_info(current_version))
}

fn is_version_newer(latest: &str, current: &str) -> bool {
    let parse =
        |v: &str| -> Vec<u32> { v.split('.').filter_map(|s| s.parse::<u32>().ok()).collect() };
    let l_parts = parse(latest);
    let c_parts = parse(current);
    for i in 0..std::cmp::max(l_parts.len(), c_parts.len()) {
        let l = l_parts.get(i).copied().unwrap_or(0);
        let c = c_parts.get(i).copied().unwrap_or(0);
        if l > c {
            return true;
        }
        if l < c {
            return false;
        }
    }
    false
}

#[tauri::command]
pub async fn download_and_apply_update(app: tauri::AppHandle) -> Result<String, AppError> {
    info!("[download_and_apply_update] downloading software update...");
    if let Ok(updater) = app.updater() {
        if let Ok(Some(update)) = updater.check().await {
            let mut downloaded = 0;
            // Download to memory first so the artifact can be verified before
            // it ever reaches the installer (Sonora `state/src/updates.rs`
            // SHA256SUMS parity — there the sums are fetched before install
            // and a mismatch refuses the update).
            let bytes = update
                .download(
                    move |chunk_length, content_length| {
                        downloaded += chunk_length;
                        info!("[updater] downloaded {} / {:?}", downloaded, content_length);
                    },
                    || {
                        info!("[updater] download finished");
                    },
                )
                .await
                .map_err(|e| e.to_string())?;

            // Verify against the GitHub release's published hash. A missing
            // checksum asset only degrades to a warning (finding the right
            // asset name varies by release pipeline); a mismatch aborts.
            match fetch_expected_sha256(&update.version).await {
                Ok(Some(expected)) => {
                    let actual = sha256_hex(&bytes);
                    if actual.eq_ignore_ascii_case(expected.trim()) {
                        info!("[updater] sha256 verified: {}", actual);
                    } else {
                        error!(
                            "[updater] sha256 MISMATCH: got {}, expected {} — refusing to install",
                            actual, expected
                        );
                        return Err(AppError::Upstream(
                            "Update checksum mismatch — refusing to install a corrupted artifact. Rerun the update.".to_string(),
                        ));
                    }
                }
                Ok(None) => {
                    warn!("[updater] no .sha256/SHA256SUMS asset on GitHub for this release — skipping verification");
                }
                Err(e) => {
                    warn!("[updater] could not fetch the release checksum: {e} — skipping verification");
                }
            }

            update.install(&bytes).map_err(|e| e.to_string())?;
            info!("[updater] install succeeded");
            return Ok("Update installed successfully! Restarting app...".to_string());
        }
    }

    Err(AppError::NotFound(
        "No compiled update manifest (latest.json) found on GitHub Releases.".to_string(),
    ))
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Looks up the installer's expected SHA256 on the GitHub release: an asset
/// named `*.sha256` (hash first, filename optional) or a `SHA256SUMS` file.
/// Best-effort — see the caller for the degradation policy.
async fn fetch_expected_sha256(version: &str) -> Result<Option<String>, String> {
    let Some(repo) = release_repository() else {
        return Ok(None);
    };
    let client = reqwest::Client::builder()
        .user_agent("Sadda-Updater/1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("release api -> {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    let mut sums_asset: Option<String> = None;
    if let Some(assets) = json.get("assets").and_then(|v| v.as_array()) {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let url = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if name.is_empty() || url.is_empty() {
                continue;
            }
            let lower = name.to_lowercase();
            // Prefer the checksum of this version's own artifact.
            if lower.ends_with(".sha256") {
                if lower.contains(&version.to_lowercase()) {
                    return fetch_hash_file(&client, url).await;
                }
                sums_asset.get_or_insert_with(|| url.to_string());
            } else if lower == "sha256sums" && sums_asset.is_none() {
                sums_asset = Some(url.to_string());
            }
        }
    }
    if let Some(url) = sums_asset {
        // A SHA256SUMS lists many artifacts: take the line naming the
        // artifact that carries this version.
        let body = client
            .get(&url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(body.lines().find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next().unwrap_or("");
            let file = parts.next().unwrap_or("");
            (hash.len() == 64 && file.contains(&version.to_lowercase())).then(|| hash.to_string())
        }));
    }
    Ok(None)
}

/// Reads one `hash [filename]` asset body.
async fn fetch_hash_file(client: &reqwest::Client, url: &str) -> Result<Option<String>, String> {
    let body = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let hash = body.lines().find_map(|line| {
        let hash = line.split_whitespace().next().unwrap_or("");
        (hash.len() == 64).then(|| hash.to_string())
    });
    Ok(hash)
}
