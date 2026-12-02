use crate::AppError;
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::Mutex;

static DISCORD_CLIENT: Mutex<Option<DiscordIpcClient>> = Mutex::new(None);
const DISCORD_APP_ID: &str = "1395628021934850048"; // Sadda Discord App ID

// Read on every update so paused-state changes apply without reconnecting.
static SHOW_PAUSED: Mutex<bool> = Mutex::new(true);

#[tauri::command]
pub fn set_discord_prefs(show_paused: Option<bool>) -> Result<(), AppError> {
    if let Some(value) = show_paused {
        *SHOW_PAUSED
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = value;
    }
    Ok(())
}

pub struct DiscordService;

impl DiscordService {
    pub fn update_presence(
        title: &str,
        artist: &str,
        album: Option<&str>,
        cover_url: Option<&str>,
        duration_sec: Option<u64>,
        position_sec: Option<u64>,
        is_playing: bool,
        is_soundcloud: Option<bool>,
        jam_code: Option<&str>,
    ) -> Result<(), String> {
        let mut guard = match DISCORD_CLIENT.lock() {
            Ok(g) => g,
            Err(e) => {
                return Err(e.to_string());
            }
        };

        if guard.is_none() {
            match DiscordIpcClient::new(DISCORD_APP_ID) {
                Ok(mut client) => {
                    if let Ok(_) = client.connect() {
                        *guard = Some(client);
                    }
                }
                Err(e) => {
                    return Err(e.to_string());
                }
            }
        }

        if let Some(client) = guard.as_mut() {
            let details_str = title.to_string();
            let is_sc = is_soundcloud.unwrap_or(false)
                || album
                    .map(|a| a.to_lowercase().contains("soundcloud"))
                    .unwrap_or(false)
                || artist.to_lowercase() == "soundcloud"
                || artist.to_lowercase() == "soundcloud artist";

            let clean_artist = artist.trim();
            let show_paused = *SHOW_PAUSED
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let paused = !is_playing && show_paused;
            let state_str = if is_sc || clean_artist.is_empty() {
                paused.then(|| "(Paused)".to_string())
            } else if paused {
                Some(format!("{clean_artist} (Paused)"))
            } else {
                Some(clean_artist.to_string())
            };

            let mut assets = activity::Assets::new();
            if let Some(url) = cover_url {
                if !url.trim().is_empty() {
                    assets = assets.large_image(url);
                } else {
                    assets = assets.large_image("icon");
                }
            } else {
                assets = assets.large_image("icon");
            }

            if let Some(alb) = album {
                let clean_alb = alb.trim();
                let is_tag_or_placeholder = clean_alb.starts_with('#')
                    || clean_alb.eq_ignore_ascii_case("sadda player")
                    || clean_alb.eq_ignore_ascii_case("sadda")
                    || clean_alb.eq_ignore_ascii_case("soundcloud")
                    || clean_alb.eq_ignore_ascii_case("soundcloud radio")
                    || clean_alb.eq_ignore_ascii_case("soundcloud artist")
                    || clean_alb.eq_ignore_ascii_case("youtube")
                    || clean_alb.eq_ignore_ascii_case("youtube playlist")
                    || clean_alb.eq_ignore_ascii_case("trending");

                if !clean_alb.is_empty() && !is_tag_or_placeholder {
                    assets = assets.large_text(clean_alb);
                }
            }

            // Build the jam join URL up-front so the owned String outlives the activity's button borrow
            let jam_url = option_env!("SADDA_WEB_URL")
                .filter(|url| !url.is_empty())
                .and_then(|url| {
                    jam_code
                        .map(str::trim)
                        .filter(|code| !code.is_empty())
                        .map(|code| format!("{}/jam/{}", url.trim_end_matches('/'), code))
                });

            let mut act = activity::Activity::new()
                .name(&details_str)
                .activity_type(activity::ActivityType::Listening)
                .assets(assets);

            if let Some(ref st) = state_str {
                act = act.state(st);
            }

            if is_playing {
                if let Some(dur) = duration_sec {
                    let pos = position_sec.unwrap_or(0);
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs() as i64;
                    let start_time = now - pos as i64;
                    let end_time = start_time + dur as i64;
                    act =
                        act.timestamps(activity::Timestamps::new().start(start_time).end(end_time));
                }
            }

            if let Some(url) = jam_url.as_ref() {
                act = act.buttons(vec![activity::Button::new("Join Jam", url)]);
            }

            let _ = client.set_activity(act);
        }

        Ok(())
    }

    pub fn clear_presence() -> Result<(), String> {
        let mut guard = match DISCORD_CLIENT.lock() {
            Ok(g) => g,
            Err(e) => {
                return Err(e.to_string());
            }
        };

        if let Some(client) = guard.as_mut() {
            let _ = client.clear_activity();
        }

        Ok(())
    }
}
