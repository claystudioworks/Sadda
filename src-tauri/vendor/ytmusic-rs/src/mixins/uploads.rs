//! Uploads mixin - mirrors `ytmusicapi/mixins/uploads.py`.

use std::path::Path;

use crate::auth::AuthType;
use crate::continuations::get_continuations;
use crate::error::{Error, Result};
use crate::helpers::sum_total_duration;
use crate::mixins::{prepare_order_params, validate_order_parameter};
use crate::navigation::*;
use crate::parsers::albums::parse_album_header_2024;
use crate::parsers::library::{
    get_library_contents, parse_albums, parse_artists, pop_songs_random_mix,
};
use crate::parsers::uploads::parse_uploaded_items;
use crate::types::{AsJsonDict, Json, JsonDict, JsonList};
use crate::ytmusic::YTMusic;
use serde_json::{json, Value};

/// Outcome of a song upload - mirrors `ResponseStatus | requests.Response`.
#[derive(Debug)]
pub enum UploadResult {
    /// The upload succeeded (HTTP 200) - `ResponseStatus.SUCCEEDED`
    Succeeded,
    /// The upload failed; carries the HTTP status code and response body
    /// (`requests.Response` in the Python library)
    Failed { status: u16, body: String },
}

impl YTMusic {
    /// Returns a list of uploaded songs. Requires authentication.
    ///
    /// :param limit: how many songs to return; `None` retrieves them all. Default: 25
    /// :param order: order of songs to return. Allowed values: `a_to_z`, `z_to_a`,
    ///   `recently_added`. Default: default order.
    pub async fn get_library_upload_songs(
        &self,
        limit: Option<usize>,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let endpoint = "browse";
        let mut body = json!({ "browseId": "FEmusic_library_privately_owned_tracks" })
            .as_object()
            .cloned()
            .unwrap();
        validate_order_parameter(order)?;
        if let Some(order) = order {
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let results = get_library_contents(response.dict(), MUSIC_SHELF);
        let Some(mut results) = results else {
            return Ok(Vec::new());
        };
        pop_songs_random_mix(Some(&mut results));
        let mut songs: JsonList = parse_uploaded_items(
            results
                .get("contents")
                .and_then(|c| c.as_array())
                .unwrap_or(&vec![]),
        );

        if results.get("continuations").is_some() {
            songs.extend(
                get_continuations(
                    &results,
                    "musicShelfContinuation",
                    limit.map(|l| l.saturating_sub(songs.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_uploaded_items(contents),
                )
                .await?,
            );
        }

        Ok(songs)
    }

    /// Gets the albums of uploaded songs in the user's library. Requires authentication.
    ///
    /// :param limit: number of albums to return; `None` retrieves them all. Default: 25
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_upload_albums(
        &self,
        limit: Option<usize>,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_privately_owned_releases" })
            .as_object()
            .cloned()
            .unwrap();
        validate_order_parameter(order)?;
        if let Some(order) = order {
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;
        library_uploads_by_grid(self, &response, endpoint, body, limit).await
    }

    /// Gets the artists of uploaded songs in the user's library. Requires authentication.
    ///
    /// :param limit: number of artists to return; `None` retrieves them all. Default: 25
    /// :param order: `a_to_z`, `z_to_a` or `recently_added`
    pub async fn get_library_upload_artists(
        &self,
        limit: Option<usize>,
        order: Option<&str>,
    ) -> Result<JsonList> {
        self.check_auth()?;
        let mut body = json!({ "browseId": "FEmusic_library_privately_owned_artists" })
            .as_object()
            .cloned()
            .unwrap();
        validate_order_parameter(order)?;
        if let Some(order) = order {
            body.insert("params".into(), json!(prepare_order_params(order)));
        }
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;
        library_uploads_by_shelf(self, &response, endpoint, body, limit).await
    }

    /// Returns a list of uploaded tracks for the artist. Requires authentication.
    ///
    /// :param browse_id: browse id of the upload artist, i.e. from
    ///   [`Self::get_library_upload_songs`]
    /// :param limit: number of songs to return (increments of 25)
    pub async fn get_library_upload_artist(&self, browse_id: &str, limit: usize) -> Result<JsonList> {
        self.check_auth()?;
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body.clone(), "").await?;

        let path: Vec<Seg> = [SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, MUSIC_SHELF].concat();
        let mut results = nav(response.dict(), &path)?
            .as_object()
            .cloned()
            .unwrap_or_default();

        if let Some(contents) = results.get_mut("contents").and_then(|c| c.as_array_mut()) {
            if contents.len() > 1 {
                contents.remove(0);
            }
        }

        let mut items = parse_uploaded_items(
            results
                .get("contents")
                .and_then(|c| c.as_array())
                .unwrap_or(&vec![]),
        );

        if results.get("continuations").is_some() {
            items.extend(
                get_continuations(
                    &results,
                    "musicShelfContinuation",
                    Some(limit.saturating_sub(items.len())),
                    "",
                    None,
                    |params: String| {
                        let b = body.clone();
                        let p = params;
                        async move { self.send_request(endpoint, b, &p).await }
                    },
                    |contents: &JsonList| parse_uploaded_items(contents),
                )
                .await?,
            );
        }

        Ok(items)
    }

    /// Get information and tracks of an album associated with uploaded tracks.
    /// Requires authentication.
    ///
    /// :param browse_id: browse id of the upload album, e.g. from
    ///   [`Self::get_library_upload_songs`]
    pub async fn get_library_upload_album(&self, browse_id: &str) -> Result<JsonDict> {
        self.check_auth()?;
        let body = json!({ "browseId": browse_id }).as_object().cloned().unwrap();
        let endpoint = "browse";
        let response = self.send_request(endpoint, body, "").await?;

        let mut album = parse_album_header_2024(response.dict());
        let path: Vec<Seg> = [SINGLE_COLUMN_TAB, SECTION_LIST_ITEM, MUSIC_SHELF].concat();
        let results = nav(response.dict(), &path)?;
        let tracks = parse_uploaded_items(
            results
                .get("contents")
                .and_then(|c| c.as_array())
                .unwrap_or(&vec![]),
        );
        album.insert("tracks".into(), json!(tracks));
        album.insert("duration_seconds".into(), json!(sum_total_duration(&json!(album))));
        Ok(album)
    }

    /// Uploads a song to YouTube Music. Requires browser authentication.
    ///
    /// :param filepath: path to the music file (mp3, m4a, wma, flac or ogg)
    pub async fn upload_song(&self, filepath: &str) -> Result<UploadResult> {
        self.check_auth()?;
        if self.auth_type != AuthType::Browser {
            return Err(Error::UserError(
                "Please provide browser authentication before using this function".into(),
            ));
        }

        let fp = Path::new(filepath);
        if !fp.is_file() {
            return Err(Error::UserError(
                "The provided file does not exist.".into(),
            ));
        }

        const SUPPORTED_FILETYPES: [&str; 5] = ["mp3", "m4a", "wma", "flac", "ogg"];
        let ext = fp.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !SUPPORTED_FILETYPES.contains(&ext) {
            return Err(Error::UserError(format!(
                "The provided file type is not supported by YouTube Music. Supported file types are {}",
                SUPPORTED_FILETYPES.join(", ")
            )));
        }

        let auth_headers = self.auth_headers.as_ref().ok_or_else(|| {
            Error::UserError("Missing browser authentication headers".into())
        })?;
        let authuser = auth_headers.get("x-goog-authuser").ok_or_else(|| {
            Error::UserError("Missing x-goog-authuser header in the authentication headers".into())
        })?;
        let upload_url = format!("https://upload.youtube.com/upload/usermusic/http?authuser={authuser}");

        let filesize = std::fs::metadata(fp)?.len();
        if filesize >= 314_572_800 {
            // 300MB in bytes
            return Err(Error::UserError(format!(
                "File {} has size {} bytes, which is larger than the limit of 300MB",
                fp.display(),
                filesize
            )));
        }

        let body = format!(
            "filename={}",
            fp.file_name().and_then(|n| n.to_str()).unwrap_or_default()
        )
        .into_bytes();

        // request headers derived from the browser headers, following the Python logic
        let mut request_headers = reqwest::header::HeaderMap::new();
        for (k, v) in auth_headers {
            if k == "content-encoding" {
                continue;
            }
            if let (Ok(name), Ok(value)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                reqwest::header::HeaderValue::from_str(v),
            ) {
                request_headers.insert(name, value);
            }
        }
        request_headers.insert(
            reqwest::header::CONTENT_TYPE,
            reqwest::header::HeaderValue::from_static("application/x-www-form-urlencoded;charset=utf-8"),
        );
        request_headers.insert(
            "X-Goog-Upload-Command",
            reqwest::header::HeaderValue::from_static("start"),
        );
        request_headers.insert(
            "X-Goog-Upload-Header-Content-Length",
            reqwest::header::HeaderValue::from_str(&filesize.to_string())?,
        );
        request_headers.insert(
            "X-Goog-Upload-Protocol",
            reqwest::header::HeaderValue::from_static("resumable"),
        );

        let response = self
            .http
            .post(&upload_url)
            .headers(request_headers.clone())
            .body(body)
            .send()
            .await?;

        let upload_url = response
            .headers()
            .get("X-Goog-Upload-URL")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| {
                Error::ServerError("Missing X-Goog-Upload-URL header in upload init response".into())
            })?;

        request_headers.insert(
            "X-Goog-Upload-Command",
            reqwest::header::HeaderValue::from_static("upload, finalize"),
        );
        request_headers.insert(
            "X-Goog-Upload-Offset",
            reqwest::header::HeaderValue::from_static("0"),
        );

        let file_bytes = std::fs::read(fp)?;
        let response = self
            .http
            .post(&upload_url)
            .headers(request_headers)
            .body(file_bytes)
            .send()
            .await?;

        let status = response.status();
        if status.as_u16() == 200 {
            Ok(UploadResult::Succeeded)
        } else {
            let body = response.text().await.unwrap_or_default();
            Ok(UploadResult::Failed {
                status: status.as_u16(),
                body,
            })
        }
    }

    /// Deletes a previously uploaded song or album. Requires authentication.
    ///
    /// :param entity_id: the entity id of the uploaded song or album, e.g. from
    ///   [`Self::get_library_upload_songs`]
    ///
    /// Returns `"STATUS_SUCCEEDED"` on success, or the server error payload.
    pub async fn delete_upload_entity(&self, entity_id: &str) -> Result<Json> {
        self.check_auth()?;
        let endpoint = "music/delete_privately_owned_entity";
        let mut entity_id = entity_id.to_string();
        if entity_id.contains("FEmusic_library_privately_owned_release_detail") {
            entity_id = entity_id.replace("FEmusic_library_privately_owned_release_detail", "");
        }

        let body = json!({ "entityId": entity_id }).as_object().cloned().unwrap();
        let response = self.send_request(endpoint, body, "").await?;

        if response.get("error").is_none() {
            Ok(json!("STATUS_SUCCEEDED"))
        } else {
            Ok(response.get("error").cloned().unwrap_or(Value::Null))
        }
    }
}

/// Grid-based library listing with continuations - mirrors `parse_library_albums`.
async fn library_uploads_by_grid(
    yt: &YTMusic,
    response: &Value,
    endpoint: &str,
    body: JsonDict,
    limit: Option<usize>,
) -> Result<JsonList> {
    let Some(results) = get_library_contents(response.dict(), GRID) else {
        return Ok(Vec::new());
    };
    let mut albums = parse_albums(
        results
            .get("items")
            .and_then(|i| i.as_array())
            .unwrap_or(&vec![]),
    );

    if results.get("continuations").is_some() {
        albums.extend(
            get_continuations(
                &results,
                "gridContinuation",
                limit.map(|l| l.saturating_sub(albums.len())),
                "",
                None,
                |params: String| {
                    let b = body.clone();
                    let p = params;
                    async move { yt.send_request(endpoint, b, &p).await }
                },
                |contents: &JsonList| parse_albums(contents),
            )
            .await?,
        );
    }

    Ok(albums)
}

/// Music-shelf based library listing with continuations - mirrors `parse_library_artists`.
async fn library_uploads_by_shelf(
    yt: &YTMusic,
    response: &Value,
    endpoint: &str,
    body: JsonDict,
    limit: Option<usize>,
) -> Result<JsonList> {
    let Some(results) = get_library_contents(response.dict(), MUSIC_SHELF) else {
        return Ok(Vec::new());
    };
    let mut artists = parse_artists(
        results
            .get("contents")
            .and_then(|c| c.as_array())
            .unwrap_or(&vec![]),
        false,
    );

    if results.get("continuations").is_some() {
        artists.extend(
            get_continuations(
                &results,
                "musicShelfContinuation",
                limit.map(|l| l.saturating_sub(artists.len())),
                "",
                None,
                |params: String| {
                    let b = body.clone();
                    let p = params;
                    async move { yt.send_request(endpoint, b, &p).await }
                },
                |contents: &JsonList| parse_artists(contents, false),
            )
            .await?,
        );
    }

    Ok(artists)
}