//! Saved-tracks library via collection-v2 — ports
//! `sonora/crates/music/src/spotify/collection.rs::saved_tracks` +
//! `collection2.rs::saved_items` (paging + protobuf), adapted to Sadda `Track`.

use anyhow::{Context as _, Result};
use http::header::{ACCEPT, CONTENT_TYPE};
use http::{HeaderMap, HeaderValue, Method};
use librespot_core::Session;

use super::pb::{text, Reader, Value, Writer};
use super::search;
use crate::models::Track;

const PAGING: &str = "/collection/v2/paging";
const CONTENT: &str = "application/vnd.collection-v2.spotify.proto";
const COLLECTION: &str = "collection";
const TRACK_PREFIX: &str = "spotify:track:";
const PAGE: i32 = 300;

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
struct SavedItem {
    uri: String,
}

pub async fn saved_tracks(session: &Session) -> Result<Vec<Track>> {
    let username = session.username();
    let mut uris: Vec<String> = Vec::new();
    let mut token = String::new();

    loop {
        let body = paging_request(&username, &token);
        let raw = session
            .spclient()
            .request(&Method::POST, PAGING, Some(headers()), Some(&body))
            .await
            .context("cannot read the Spotify saved collection")?;
        let (items, next) = paging_response(&raw)?;
        uris.extend(
            items
                .into_iter()
                .filter(|uri| uri.starts_with(TRACK_PREFIX)),
        );
        token = next;
        if token.is_empty() {
            break;
        }
    }

    if uris.is_empty() {
        return Ok(Vec::new());
    }
    let known = search::metadata(session, &uris).await?;
    Ok(uris
        .iter()
        .filter_map(|uri| known.get(uri).cloned())
        .collect())
}

fn headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(CONTENT));
    headers.insert(ACCEPT, HeaderValue::from_static(CONTENT));
    headers
}

fn paging_request(username: &str, token: &str) -> Vec<u8> {
    let mut writer = Writer::default();
    writer.string(1, username);
    writer.string(2, COLLECTION);
    writer.string(3, token);
    writer.int32(4, PAGE);
    writer.finish()
}

fn paging_response(bytes: &[u8]) -> Result<(Vec<String>, String)> {
    let mut items: Vec<String> = Vec::new();
    let mut next = String::new();
    let mut reader = Reader::new(bytes);
    while let Some((field, value)) = reader.field()? {
        match (field, value) {
            (1, Value::Bytes(item)) => {
                if let Some(uri) = kept_uri(item)? {
                    items.push(uri);
                }
            }
            (2, Value::Bytes(token)) => next = text(token)?,
            _ => (),
        }
    }
    Ok((items, next))
}

fn kept_uri(bytes: &[u8]) -> Result<Option<String>> {
    let mut uri: Option<String> = None;
    let mut removed = false;
    let mut reader = Reader::new(bytes);
    while let Some((field, value)) = reader.field()? {
        match (field, value) {
            (1, Value::Bytes(raw)) => uri = Some(text(raw)?),
            (3, Value::Varint(flag)) => removed = flag != 0,
            _ => (),
        }
    }
    Ok(uri.filter(|_| !removed))
}
