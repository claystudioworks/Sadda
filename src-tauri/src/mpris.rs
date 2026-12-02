//! MPRIS media-widget integration (Linux) — Sonora parity.
//!
//! Mirrors Sonora `crates/state/src/remote/mpris.rs`: registers
//! `org.mpris.MediaPlayer2.sadda`, publishes metadata + transport state, and
//! routes widget commands (play/pause/next/previous/seek/volume) back into
//! the app as `mpris-cmd` frontend events.
//!
//! Unlike Sonora (Rust-owned playback), Sadda's transport lives in the
//! frontend: the UI pushes state here via `mpris_update` on track
//! change + play/pause flips, and listens for `mpris-cmd`. Linux-only;
//! every command is a no-op elsewhere so the handler table stays uniform.

use crate::AppError;

#[cfg(target_os = "linux")]
pub mod imp {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::sync::Mutex;
    use std::time::Duration;

    use mpris_server::{LoopStatus, PlaybackStatus};
    use tauri::{AppHandle, Emitter};
    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

    const BUS_NAME: &str = "org.mpris.MediaPlayer2.sadda";

    /// State pushed from the frontend to the MPRIS thread.
    ///
    /// `mpris_server::Player` is `!Send` (built on `Rc`/`RefCell`), so it can
    /// neither sit in a global nor be used from Tauri's multi-threaded
    /// runtime. It is owned by a dedicated thread running a current-thread
    /// runtime + `LocalSet`; everything else talks to it through this
    /// (`Send`) channel.
    enum Msg {
        Update {
            title: String,
            artist: String,
            album: Option<String>,
            cover_url: Option<String>,
            duration_secs: u64,
            playing: bool,
            track_key: String,
        },
        Position(u64),
        Shuffle(bool),
        Repeat(LoopStatus),
    }

    /// Sender to the MPRIS thread. `None`, or a closed sender (the thread
    /// exited because the session bus was unavailable), means "not running";
    /// `ensure_send` then starts a fresh thread, so a later call retries.
    static PLAYER: Mutex<Option<UnboundedSender<Msg>>> = Mutex::new(None);

    fn track_id(key: &str) -> mpris_server::TrackId {
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        mpris_server::TrackId::try_from(format!("/app/sadda/track/t{:016x}", hasher.finish()))
            .unwrap_or(mpris_server::TrackId::NO_TRACK)
    }

    fn secs_to_time(secs: u64) -> mpris_server::Time {
        mpris_server::Time::from_micros(
            Duration::from_secs(secs)
                .as_micros()
                .try_into()
                .unwrap_or(i64::MAX),
        )
    }

    /// Starts the MPRIS thread if it is not running, then queues `msg`.
    fn ensure_send(app: &AppHandle, msg: Msg) {
        let mut slot = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
        let running = slot.as_ref().is_some_and(|tx| !tx.is_closed());
        if !running {
            let (tx, rx) = unbounded_channel::<Msg>();
            let handle = app.clone();
            let spawned = std::thread::Builder::new()
                .name("mpris".into())
                .spawn(move || run_thread(handle, rx));
            if let Err(e) = spawned {
                log::warn!("[mpris] could not start thread: {e}");
                return;
            }
            *slot = Some(tx);
        }
        if let Some(tx) = slot.as_ref() {
            let _ = tx.send(msg);
        }
    }

    /// Queues `msg` only if the MPRIS thread is already running.
    fn send_if_running(msg: Msg) {
        let slot = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = slot.as_ref() {
            let _ = tx.send(msg);
        }
    }

    fn run_thread(handle: AppHandle, rx: UnboundedReceiver<Msg>) {
        let rt = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(rt) => rt,
            Err(e) => {
                log::warn!("[mpris] runtime unavailable: {e}");
                return;
            }
        };
        let local = tokio::task::LocalSet::new();
        local.block_on(&rt, serve(handle, rx));
    }

    async fn build_player(
        tx: UnboundedSender<String>,
    ) -> mpris_server::zbus::Result<mpris_server::Player> {
        let player = mpris_server::Player::builder(BUS_NAME)
            .identity("Sadda")
            .desktop_entry("com.sadda.desktop")
            .can_play(true)
            .can_pause(true)
            .can_go_next(true)
            .can_go_previous(true)
            .can_seek(true)
            .can_control(true)
            .build()
            .await?;
        let s = tx.clone();
        player.connect_play(move |_| {
            let _ = s.send("play".to_string());
        });
        let s = tx.clone();
        player.connect_pause(move |_| {
            let _ = s.send("pause".to_string());
        });
        let s = tx.clone();
        player.connect_stop(move |_| {
            let _ = s.send("pause".to_string());
        });
        let s = tx.clone();
        player.connect_play_pause(move |_| {
            let _ = s.send("toggle".to_string());
        });
        let s = tx.clone();
        player.connect_next(move |_| {
            let _ = s.send("next".to_string());
        });
        let s = tx.clone();
        player.connect_previous(move |_| {
            let _ = s.send("previous".to_string());
        });
        let s = tx.clone();
        player.connect_seek(move |_, offset| {
            let _ = s.send(format!("seek-rel:{}", offset.as_secs()));
        });
        let s = tx.clone();
        player.connect_set_position(move |_, _, at| {
            if !at.is_negative() {
                let _ = s.send(format!("seek-abs:{}", at.as_secs()));
            }
        });
        let s = tx.clone();
        player.connect_set_volume(move |_, level| {
            let _ = s.send(format!("volume:{level}"));
        });
        // Shuffle/repeat arrive as MPRIS properties, not payload
        // strings. Sonora `state/src/remote/mpris.rs` routes them
        // back into its `Command::{Shuffle,Repeat}`; here they
        // become `mpris-cmd` events handled by the frontend.
        let s = tx.clone();
        player.connect_set_shuffle(move |_, on| {
            let _ = s.send(if on {
                "shuffle:1".to_string()
            } else {
                "shuffle:0".to_string()
            });
        });
        let s = tx;
        player.connect_set_loop_status(move |_, status| {
            let _ = s.send(format!(
                "repeat:{}",
                match status {
                    LoopStatus::None => "off",
                    LoopStatus::Playlist => "all",
                    LoopStatus::Track => "one",
                }
            ));
        });
        Ok(player)
    }

    /// Runs on the MPRIS thread's `LocalSet`: builds the player, serves its
    /// D-Bus interface, forwards widget commands to the frontend and applies
    /// state pushed by the frontend.
    async fn serve(handle: AppHandle, mut rx: UnboundedReceiver<Msg>) {
        let (cmd_tx, mut cmd_rx) = unbounded_channel::<String>();
        let player = match build_player(cmd_tx).await {
            Ok(player) => player,
            Err(e) => {
                // Dropping `rx` closes the channel, so the next call retries.
                log::warn!("[mpris] bus unavailable: {e}");
                return;
            }
        };
        // The server only dispatches widget calls to the callbacks above
        // while this task is being polled.
        tokio::task::spawn_local(player.run());
        tokio::task::spawn_local(async move {
            while let Some(cmd) = cmd_rx.recv().await {
                let _ = handle.emit("mpris-cmd", cmd);
            }
        });
        while let Some(msg) = rx.recv().await {
            apply(&player, msg).await;
        }
    }

    async fn apply(player: &mpris_server::Player, msg: Msg) {
        match msg {
            Msg::Update {
                title,
                artist,
                album,
                cover_url,
                duration_secs,
                playing,
                track_key,
            } => {
                let mut metadata = mpris_server::Metadata::builder()
                    .trackid(track_id(&track_key))
                    .title(title)
                    .artist(vec![artist])
                    .album(album.filter(|a| !a.is_empty()).unwrap_or_default())
                    .length(secs_to_time(duration_secs))
                    .build();
                metadata.set_art_url(cover_url.filter(|u| !u.is_empty()).as_deref());
                let _ = player.set_metadata(metadata).await;
                player.set_position(mpris_server::Time::from_micros(0));
                let _ = player
                    .set_playback_status(match playing {
                        true => PlaybackStatus::Playing,
                        false => PlaybackStatus::Paused,
                    })
                    .await;
            }
            Msg::Position(secs) => player.set_position(secs_to_time(secs)),
            Msg::Shuffle(on) => {
                let _ = player.set_shuffle(on).await;
            }
            Msg::Repeat(status) => {
                let _ = player.set_loop_status(status).await;
            }
        }
    }

    pub async fn update(
        app: &AppHandle,
        title: String,
        artist: String,
        album: Option<String>,
        cover_url: Option<String>,
        duration_secs: u64,
        playing: bool,
        track_key: String,
    ) {
        ensure_send(
            app,
            Msg::Update {
                title,
                artist,
                album,
                cover_url,
                duration_secs,
                playing,
                track_key,
            },
        );
    }

    pub async fn position(position_secs: u64) {
        send_if_running(Msg::Position(position_secs));
    }

    /// Publishes the shuffle property (widget parity: Sonora
    /// `state/src/remote/mpris.rs` `set_shuffle`).
    pub async fn shuffle(app: &AppHandle, on: bool) {
        ensure_send(app, Msg::Shuffle(on));
    }

    /// Publishes the loop property: "off" | "all" | "one" → MPRIS
    /// `LoopStatus` (Sonora `set_repeat` mapping).
    pub async fn repeat(app: &AppHandle, kind: &str) {
        let status = match kind {
            "all" => LoopStatus::Playlist,
            "one" => LoopStatus::Track,
            _ => LoopStatus::None,
        };
        ensure_send(app, Msg::Repeat(status));
    }
}

/// Publish current track + transport state (Linux widget; no-op elsewhere).
#[tauri::command]
pub async fn mpris_update(
    app: tauri::AppHandle,
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    duration_secs: u64,
    playing: bool,
    track_key: String,
) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    imp::update(
        &app,
        title,
        artist,
        album,
        cover_url,
        duration_secs,
        playing,
        track_key,
    )
    .await;
    #[cfg(not(target_os = "linux"))]
    let _ = (
        &app,
        title,
        artist,
        album,
        cover_url,
        duration_secs,
        playing,
        track_key,
    );
    Ok(())
}

/// Publish playback position in seconds (throttled by the caller).
#[tauri::command]
pub async fn mpris_position(position_secs: u64) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    imp::position(position_secs).await;
    #[cfg(not(target_os = "linux"))]
    let _ = position_secs;
    Ok(())
}

/// Publish the shuffle property (widget parity with Sonora
/// `state/src/remote/mpris.rs` `set_shuffle`).
#[tauri::command]
pub async fn mpris_shuffle(app: tauri::AppHandle, on: bool) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    imp::shuffle(&app, on).await;
    #[cfg(not(target_os = "linux"))]
    let _ = (&app, on);
    Ok(())
}

/// Publish the loop property; `kind` is "off" | "all" | "one" (Sonora
/// `set_repeat` maps those to `LoopStatus::{None, Playlist, Track}`).
#[tauri::command]
pub async fn mpris_repeat(app: tauri::AppHandle, kind: String) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    imp::repeat(&app, &kind).await;
    #[cfg(not(target_os = "linux"))]
    let _ = (&app, kind);
    Ok(())
}
