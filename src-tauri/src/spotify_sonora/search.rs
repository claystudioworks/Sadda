//! spclient search — port of `sonora/crates/music/src/spotify/search.rs`
//! plus `collection::metadata` mapping, adapted to Sadda's `Track` model.
//!
//! Same mechanism: `session.spclient().get_context("spotify:search:...")`
//! → track URIs → batched extended metadata (`TRACK_V4`) → Sadda tracks.
//! No Web API calls.

use std::collections::HashMap;

use anyhow::{Context as _, Result};
use librespot_core::Session;
use librespot_protocol::extended_metadata::{BatchedEntityRequest, EntityRequest, ExtensionQuery};
use librespot_protocol::extension_kind::ExtensionKind;
use librespot_protocol::metadata::image::Size as ImageSize;
use librespot_protocol::metadata::Track as TrackMessage;
use protobuf::{EnumOrUnknown, Message as _};

use super::wire;
use crate::models::Track;

const TRACK_PREFIX: &str = "spotify:track:";
const BATCH: usize = 100;

pub async fn search(session: &Session, query: &str) -> Result<Vec<Track>> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }

    let uri = format!("spotify:search:{}", escaped(query));
    let context = session
        .spclient()
        .get_context(&uri)
        .await
        .context("cannot resolve the Spotify search context")?;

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

    let known = metadata(session, &uris).await?;
    Ok(uris
        .iter()
        .filter_map(|uri| known.get(uri).cloned())
        .collect())
}

/// Raw extension bytes for one `ExtensionKind` (used by album browse).
pub(crate) async fn metadata_raw(
    session: &Session,
    uris: &[String],
    kind: ExtensionKind,
) -> Result<Vec<Vec<u8>>> {
    let mut out = Vec::new();
    for chunk in uris.chunks(BATCH.max(1)) {
        let request = BatchedEntityRequest {
            entity_request: chunk
                .iter()
                .map(|uri| EntityRequest {
                    entity_uri: uri.clone(),
                    query: vec![ExtensionQuery {
                        extension_kind: EnumOrUnknown::new(kind),
                        ..Default::default()
                    }],
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let response = session
            .spclient()
            .get_extended_metadata(request)
            .await
            .context("cannot read Spotify extended metadata")?;
        for bytes in response
            .extended_metadata
            .into_iter()
            .flat_map(|array| array.extension_data)
            .map(|e| e.extension_data.value.clone())
        {
            out.push(bytes);
        }
    }
    Ok(out)
}

pub(crate) async fn metadata(session: &Session, uris: &[String]) -> Result<HashMap<String, Track>> {
    let mut out = HashMap::new();
    for chunk in uris.chunks(BATCH.max(1)) {
        let request = BatchedEntityRequest {
            entity_request: chunk
                .iter()
                .map(|uri| EntityRequest {
                    entity_uri: uri.clone(),
                    query: vec![ExtensionQuery {
                        extension_kind: EnumOrUnknown::new(ExtensionKind::TRACK_V4),
                        ..Default::default()
                    }],
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let response = session
            .spclient()
            .get_extended_metadata(request)
            .await
            .context("cannot read Spotify track metadata")?;
        for entity in response
            .extended_metadata
            .into_iter()
            .flat_map(|array| array.extension_data)
        {
            let entity_uri = entity.entity_uri.clone();
            let value = entity.extension_data.value.clone();
            let Ok(message) = TrackMessage::parse_from_bytes(&value) else {
                continue;
            };
            out.insert(entity_uri.clone(), track_from(&entity_uri, &message));
        }
    }
    Ok(out)
}

pub(crate) fn track_from(uri: &str, track: &TrackMessage) -> Track {
    let spotify_id = |gid: &[u8]| librespot_core::SpotifyId::from_raw(gid).ok()?.to_base62().ok();
    let artist_names: Vec<String> = track
        .artist
        .iter()
        .filter_map(|a| {
            let n = a.name.as_deref().unwrap_or("").trim();
            if n.is_empty() {
                None
            } else {
                Some(n.to_string())
            }
        })
        .collect();
    let artist_name = if artist_names.is_empty() {
        "Unknown Artist".to_string()
    } else {
        artist_names.join(", ")
    };
    let artist_ids: Vec<_> = track.artist.iter()
        .filter(|artist| !artist.name().trim().is_empty())
        .map(|artist| spotify_id(artist.gid()).unwrap_or_default())
        .collect();
    let album_id = track.album.as_ref()
        .and_then(|album| spotify_id(album.gid()))
        .map(|id| format!("sp_alb_{id}"));

    let album_name = track
        .album
        .as_ref()
        .and_then(|a| a.name.as_deref())
        .filter(|n| !n.trim().is_empty())
        .map(|n| n.to_string());

    let cover = track.album.as_ref().and_then(|album| {
        let smallest = album
            .cover_group
            .as_ref()?
            .image
            .iter()
            .filter(|image| image.has_file_id())
            .min_by_key(|image| match image.size() {
                ImageSize::SMALL => 0,
                ImageSize::DEFAULT => 1,
                ImageSize::LARGE => 2,
                ImageSize::XLARGE => 3,
            })?;
        wire::image_url(smallest.file_id())
    });

    let duration_ms = track.duration.unwrap_or_default().max(0) as u64;
    let duration_sec = (duration_ms / 1000) as u32;
    let d = format!("{}:{:02}", duration_sec / 60, duration_sec % 60);
    let id = uri
        .strip_prefix(TRACK_PREFIX)
        .map(|s| format!("sp_{s}"))
        .unwrap_or_else(|| format!("sp_{uri}"));

    Track {
        id: Some(id),
        t: track
            .name
            .as_deref()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or("Unknown Track")
            .to_string(),
        a: artist_name.clone(),
        d,
        album: album_name,
        album_id,
        artist_id: artist_ids.first().filter(|id| !id.is_empty()).cloned(),
        artist_ids: (!artist_ids.is_empty()).then_some(artist_ids),
        artist_source: Some("spotify".to_owned()),
        external_url: uri.strip_prefix(TRACK_PREFIX).map(|id| format!("https://open.spotify.com/track/{id}")),
        duration_sec: Some(duration_sec),
        cover_url: cover,
        audio_url: None,
        date_added: None,
        artists: if artist_names.is_empty() {
            None
        } else {
            Some(artist_names)
        },
        ..Default::default()
    }
}

fn escaped(query: &str) -> String {
    query
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            b' ' => "+".to_owned(),
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::escaped;

    #[test]
    fn keeps_latin_and_folds_spaces() {
        assert_eq!(escaped("queen bohemian"), "queen+bohemian");
    }

    #[test]
    fn percent_encodes_utf8() {
        assert_eq!(escaped("дора"), "%D0%B4%D0%BE%D1%80%D0%B0");
        assert_eq!(escaped("sigur rós"), "sigur+r%C3%B3s");
        // Literal `+` / `%` in a query are data, so they must be escaped too.
        assert_eq!(escaped("a+b%"), "a%2Bb%25");
    }
}
