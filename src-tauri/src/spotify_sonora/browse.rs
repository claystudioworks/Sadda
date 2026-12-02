//! Track radio + album tracks via spclient — ports of Sonora
//! `spotify/radio.rs::track_radio` and the `albums::legacy_album` track-list
//! path (extended metadata, no Pathfinder dependency).

use std::collections::HashSet;

use anyhow::{Context as _, Result};
use librespot_core::{Session, SpotifyId, SpotifyUri};
use librespot_protocol::extension_kind::ExtensionKind;
use librespot_protocol::metadata::Album as AlbumMessage;
use librespot_protocol::playlist4_external::SelectedListContent;
use protobuf::Message as _;
use serde::{Deserialize, Serialize};

use super::{profiles, search, wire};
use crate::models::Track;

const TRACK_PREFIX: &str = "spotify:track:";
const PLAYLIST_PREFIX: &str = "spotify:playlist:";
const ALBUM_PREFIX: &str = "spotify:album:";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RadioResponse {
    media_items: Vec<MediaItem>,
}

#[derive(Deserialize)]
struct MediaItem {
    uri: String,
}

/// Sonora `radio::track_radio`: spclient radio → playlist id → playlist tracks.
/// Playlist tracks resolve via `get_context("spotify:playlist:…")` URIs +
/// extended metadata (same mechanism as search).
pub async fn track_radio(session: &Session, track_id: &str) -> Result<Vec<Track>> {
    let clean = track_id
        .trim_start_matches("sp_")
        .trim_start_matches("spotify:track:");
    let uri =
        SpotifyUri::from_uri(&format!("{TRACK_PREFIX}{clean}")).context("invalid track ID")?;
    let body = session
        .spclient()
        .get_radio_for_track(&uri)
        .await
        .context("cannot build Spotify track radio")?;
    let response: RadioResponse =
        serde_json::from_slice(&body).context("cannot decode track radio response")?;
    let playlist_id = response
        .media_items
        .iter()
        .find_map(|item| item.uri.strip_prefix(PLAYLIST_PREFIX))
        .context("track radio response did not contain a playlist")?;
    playlist_tracks(session, playlist_id).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    title: String,
    cover_url: Option<String>,
    tracks: Vec<PlaylistTrack>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaylistTrack {
    #[serde(flatten)]
    track: Track,
    #[serde(skip_serializing_if = "Option::is_none")]
    added_by: Option<profiles::Contributor>,
}

pub async fn playlist_detail(session: &Session, playlist_id: &str) -> Result<PlaylistDetail> {
    let id = SpotifyId::from_base62(playlist_id).context("invalid Spotify playlist ID")?;
    let body = session
        .spclient()
        .get_playlist(&id)
        .await
        .context("cannot fetch Spotify playlist")?;
    let list = SelectedListContent::parse_from_bytes(&body).context("invalid Spotify playlist")?;
    let rows: Vec<_> = list
        .contents
        .items
        .iter()
        .filter_map(|item| {
            let uri = item.uri();
            if !uri.starts_with(TRACK_PREFIX) {
                return None;
            }
            let contributor = profiles::username(item.attributes.added_by()).map(str::to_owned);
            Some((uri.to_owned(), contributor))
        })
        .collect();
    let uris: Vec<_> = rows.iter().map(|(uri, _)| uri.clone()).collect();
    let known = if uris.is_empty() {
        Default::default()
    } else {
        search::metadata(session, &uris).await?
    };
    let mut seen = HashSet::new();
    let ids: Vec<_> = rows
        .iter()
        .filter_map(|(_, id)| id.as_ref())
        .filter(|id| seen.insert((*id).clone()))
        .cloned()
        .collect();
    let attributes = &list.attributes;
    let format_keys = attributes.format_attributes.iter().map(|attr| attr.key());
    let show_credits = ids.len() > 1 || wire::is_blend_format(attributes.format(), format_keys);
    let contributors = if show_credits {
        profiles::contributors(session, &ids).await
    } else {
        Default::default()
    };
    let tracks = rows
        .into_iter()
        .filter_map(|(uri, id)| {
            let track = known.get(&uri)?.clone();
            let added_by = id.filter(|_| show_credits).map(|id| {
                contributors
                    .get(&id)
                    .cloned()
                    .unwrap_or_else(|| profiles::Contributor {
                        name: id.clone(),
                        id,
                        avatar_url: None,
                    })
            });
            Some(PlaylistTrack { track, added_by })
        })
        .collect();
    let cover_url = attributes
        .picture_size
        .iter()
        .map(|size| size.url())
        .find(|url| wire::fetchable(url))
        .map(str::to_owned)
        .or_else(|| wire::image_url(attributes.picture()));
    Ok(PlaylistDetail {
        title: attributes.name().trim().to_owned(),
        cover_url,
        tracks,
    })
}

pub async fn playlist_tracks(session: &Session, playlist_id: &str) -> Result<Vec<Track>> {
    // Sonora reads the playlist snapshot, which includes the whole playlist.
    // A context can contain only the initial pages, so use it as a fallback.
    if let Ok(id) = SpotifyId::from_base62(playlist_id) {
        if let Ok(body) = session.spclient().get_playlist(&id).await {
            if let Ok(list) = SelectedListContent::parse_from_bytes(&body) {
                let uris: Vec<String> = list
                    .contents
                    .items
                    .iter()
                    .map(|item| item.uri())
                    .filter(|uri| uri.starts_with(TRACK_PREFIX))
                    .map(str::to_owned)
                    .collect();
                if !uris.is_empty() {
                    let known = search::metadata(session, &uris).await?;
                    return Ok(uris
                        .iter()
                        .filter_map(|uri| known.get(uri).cloned())
                        .collect());
                }
            }
        }
    }
    let uri = format!("spotify:playlist:{playlist_id}");
    let context = session
        .spclient()
        .get_context(&uri)
        .await
        .context("cannot resolve the Spotify radio playlist")?;
    let uris: Vec<String> = context
        .pages
        .iter()
        .flat_map(|page| page.tracks.iter())
        .filter_map(|track| track.uri.clone())
        .filter(|uri| uri.starts_with(TRACK_PREFIX))
        .collect();
    if uris.is_empty() {
        return Ok(Vec::new());
    }
    let known = search::metadata(session, &uris).await?;
    Ok(uris
        .iter()
        .filter_map(|uri| known.get(uri).cloned())
        .collect())
}

/// Album track list via `ALBUM_V4` extended metadata: disc ids → track URIs →
/// `TRACK_V4` metadata. Falls back to empty (never errors the album page).
pub async fn album_tracks(session: &Session, album_id: &str) -> Result<Vec<Track>> {
    let clean = album_id
        .trim_start_matches("sp_alb_")
        .trim_start_matches("spotify:album:");
    let uri = format!("{ALBUM_PREFIX}{clean}");
    let entities = crate::spotify_sonora::search::metadata_raw(
        session,
        &[uri.clone()],
        ExtensionKind::ALBUM_V4,
    )
    .await
    .unwrap_or_default();
    let Some(bytes) = entities.into_iter().next() else {
        return Ok(Vec::new());
    };
    let Ok(message) = AlbumMessage::parse_from_bytes(&bytes) else {
        return Ok(Vec::new());
    };
    let uris: Vec<String> = message
        .disc
        .iter()
        .flat_map(|disc| disc.track.iter())
        .filter_map(|t| t.gid.as_ref())
        .filter_map(|gid| {
            librespot_core::SpotifyId::from_raw(gid)
                .ok()?
                .to_base62()
                .ok()
                .map(|id| format!("{TRACK_PREFIX}{id}"))
        })
        .collect();
    if uris.is_empty() {
        return Ok(Vec::new());
    }
    let known = search::metadata(session, &uris).await?;
    Ok(uris
        .iter()
        .filter_map(|uri| known.get(uri).cloned())
        .collect())
}
