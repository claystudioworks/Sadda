//! Saved-collection writes — port of Sonora `collection2::set_track_saved` /
//! `set_album_saved` / `set_artist_saved` (collection-v2 `/write`, protobuf).
//! Lets Like/Unlike sync back to the Premium account instead of staying local.

use anyhow::{Context as _, Result};
use http::header::{ACCEPT, CONTENT_TYPE};
use http::{HeaderMap, HeaderValue, Method};
use librespot_core::Session;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::pb::Writer;

const WRITE: &str = "/collection/v2/write";
const CONTENT: &str = "application/vnd.collection-v2.spotify.proto";
pub(crate) const COLLECTION: &str = "collection";
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub(crate) const ARTISTS: &str = "artist";

static UPDATE: AtomicU64 = AtomicU64::new(0);

pub async fn set_track_saved(session: &Session, track_id: &str, saved: bool) -> Result<()> {
    set_saved(
        session,
        COLLECTION,
        &format!("spotify:track:{track_id}"),
        saved,
    )
    .await
}

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub async fn set_album_saved(session: &Session, album_id: &str, saved: bool) -> Result<()> {
    set_saved(
        session,
        COLLECTION,
        &format!("spotify:album:{album_id}"),
        saved,
    )
    .await
}

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub async fn set_artist_saved(session: &Session, artist_id: &str, saved: bool) -> Result<()> {
    set_saved(
        session,
        ARTISTS,
        &format!("spotify:artist:{artist_id}"),
        saved,
    )
    .await
}

async fn set_saved(session: &Session, set: &str, uri: &str, saved: bool) -> Result<()> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("cannot read the current time")?;
    let added_at: i32 = match saved {
        true => now
            .as_secs()
            .try_into()
            .context("current time exceeds the collection timestamp range")?,
        false => 0,
    };

    let mut item = Writer::default();
    item.string(1, uri);
    item.int32(2, added_at);
    item.bool(3, !saved);

    let sequence = UPDATE.fetch_add(1, Ordering::Relaxed);
    let update_id = format!(
        "sadda-{}-{}-{}-{sequence}",
        now.as_secs(),
        now.subsec_nanos(),
        std::process::id()
    );
    let mut request = Writer::default();
    request.string(1, &session.username());
    request.string(2, set);
    request.message(3, &item.finish());
    request.string(4, &update_id);
    let body = request.finish();

    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(CONTENT));
    headers.insert(ACCEPT, HeaderValue::from_static(CONTENT));
    session
        .spclient()
        .request(&Method::POST, WRITE, Some(headers), Some(&body))
        .await
        .context("cannot update the Spotify saved collection")?;
    Ok(())
}
