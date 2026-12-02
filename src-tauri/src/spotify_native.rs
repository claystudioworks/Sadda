//! Spotify Premium audio through librespot's decoder and the system output.
//! The WebView player delegates Spotify tracks to this engine while keeping
//! its existing queue and controls.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use anyhow::{Context, Result};
use cpal::traits::HostTrait;
use librespot_core::SpotifyUri;
use librespot_playback::audio_backend;
use librespot_playback::config::{AudioFormat, Bitrate, PlayerConfig, VolumeCtrl};
use librespot_playback::mixer::{softmixer::SoftMixer, Mixer, MixerConfig};
use librespot_playback::player::{Player, PlayerEvent};
use tauri::{AppHandle, Emitter};
use tokio::sync::RwLock;

struct NativePlayer {
    player: Arc<Player>,
    mixer: Arc<SoftMixer>,
}

static PLAYER: LazyLock<RwLock<Option<NativePlayer>>> = LazyLock::new(|| RwLock::new(None));

fn track_uri(input: &str) -> Result<SpotifyUri> {
    let id = input
        .strip_prefix("spotify:track:")
        .or_else(|| input.strip_prefix("sp_"))
        .unwrap_or(input);
    anyhow::ensure!(
        id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric()),
        "invalid Spotify track id"
    );
    SpotifyUri::from_uri(&format!("spotify:track:{id}")).context("cannot parse Spotify track id")
}

fn event_payload(event: PlayerEvent) -> Option<serde_json::Value> {
    let (kind, uri, position_ms) = match event {
        PlayerEvent::Playing {
            track_id,
            position_ms,
            ..
        } => ("playing", track_id, Some(position_ms)),
        PlayerEvent::Paused {
            track_id,
            position_ms,
            ..
        } => ("paused", track_id, Some(position_ms)),
        PlayerEvent::PositionChanged {
            track_id,
            position_ms,
            ..
        }
        | PlayerEvent::PositionCorrection {
            track_id,
            position_ms,
            ..
        }
        | PlayerEvent::Seeked {
            track_id,
            position_ms,
            ..
        } => ("position", track_id, Some(position_ms)),
        PlayerEvent::EndOfTrack { track_id, .. } => ("ended", track_id, None),
        PlayerEvent::Unavailable { track_id, .. } => ("unavailable", track_id, None),
        PlayerEvent::Stopped { track_id, .. } => ("stopped", track_id, None),
        _ => return None,
    };
    let id = uri.to_id().ok()?;
    Some(
        serde_json::json!({ "kind": kind, "trackId": format!("sp_{id}"), "positionMs": position_ms }),
    )
}

async fn ensure_player(app: &AppHandle, app_dir: &std::path::PathBuf) -> Result<Arc<Player>> {
    if let Some(active) = PLAYER.read().await.as_ref() {
        if !active.player.is_invalid() {
            return Ok(active.player.clone());
        }
    }
    let session = crate::spotify_sonora::session::require(app_dir).await?;
    let mut guard = PLAYER.write().await;
    if let Some(active) = guard.as_ref() {
        if !active.player.is_invalid() {
            return Ok(active.player.clone());
        }
    }
    let mixer = Arc::new(SoftMixer::open(MixerConfig {
        volume_ctrl: VolumeCtrl::Linear,
        ..Default::default()
    })?);
    let sink = audio_backend::find(None).context("no Spotify audio backend is available")?;
    let config = PlayerConfig {
        bitrate: Bitrate::Bitrate320,
        position_update_interval: Some(Duration::from_millis(500)),
        ..Default::default()
    };
    let player = Player::new(config, session, mixer.get_soft_volume(), move || {
        sink(None, AudioFormat::F32)
    });
    let mut events = player.get_player_event_channel();
    let emitter = app.clone();
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            if let Some(payload) = event_payload(event) {
                let _ = emitter.emit("spotify-native-event", payload);
            }
        }
    });
    *guard = Some(NativePlayer {
        player: player.clone(),
        mixer,
    });
    Ok(player)
}

pub async fn play(
    app: &AppHandle,
    app_dir: &std::path::PathBuf,
    track_id: &str,
    volume: f32,
) -> Result<()> {
    let uri = track_uri(track_id)?;
    anyhow::ensure!(
        cpal::default_host().default_output_device().is_some(),
        "no audio output device is available"
    );
    let player = ensure_player(app, app_dir).await?;
    set_volume(volume).await;
    player.load(uri, true, 0);
    Ok(())
}

pub async fn pause() {
    if let Some(active) = PLAYER.read().await.as_ref() {
        active.player.pause();
    }
}

pub async fn resume() {
    if let Some(active) = PLAYER.read().await.as_ref() {
        active.player.play();
    }
}

pub async fn seek(seconds: f64) {
    if let Some(active) = PLAYER.read().await.as_ref() {
        active
            .player
            .seek((seconds.max(0.0) * 1000.0).min(u32::MAX as f64) as u32);
    }
}

pub async fn set_volume(volume: f32) {
    if let Some(active) = PLAYER.read().await.as_ref() {
        active
            .mixer
            .set_volume((volume.clamp(0.0, 1.0) * u16::MAX as f32) as u16);
    }
}

pub async fn stop() {
    if let Some(active) = PLAYER.read().await.as_ref() {
        active.player.stop();
    }
}

pub async fn reset() {
    if let Some(active) = PLAYER.write().await.take() {
        active.player.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::track_uri;

    #[test]
    fn accepts_only_spotify_track_ids() {
        assert!(track_uri("sp_4uLU6hMCjMI75M1A2tKUQC").is_ok());
        assert!(track_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC").is_ok());
        assert!(track_uri("https://example.com/").is_err());
        assert!(track_uri("sp_album_123").is_err());
    }
}
