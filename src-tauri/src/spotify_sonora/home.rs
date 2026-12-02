//! Spotify's own Home and Made For You shelves, following Sonora's Pathfinder
//! queries (`spotify/pathfinder/browse.rs` and `spotify/client.rs`).

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use bytes::Bytes;
use http::{header, Method, Request};
use librespot_core::{spclient::CLIENT_TOKEN, Session, SpotifyId};
use librespot_protocol::playlist4_external::SelectedListContent;
use protobuf::Message as _;
use serde::Serialize;
use serde_json::{json, Value};

const ENDPOINT: &str = "https://api-partner.spotify.com/pathfinder/v2/query";
const HASH_REGISTRY: &str = "https://billowing-resonance-da83.johnwatson.workers.dev/hashes";
const MADE_FOR_YOU: &str = "0JQ5DAt0tbjZptfcdMSKl3";
const WEB_BUNDLE_PREFIX: &str = "https://open.spotifycdn.com/cdn/build/web-player/web-player.";
static HASHES: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static HASH_FLIGHT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeItem {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub cover_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct HomeSection {
    pub title: String,
    pub items: Vec<HomeItem>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeed {
    pub recent: Vec<HomeItem>,
    pub sections: Vec<HomeSection>,
}

pub async fn fetch(session: &Session) -> Result<HomeFeed> {
    let time_zone = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".to_owned());
    let (home, made) = tokio::join!(
        query(
            session,
            "home",
            json!({
                "homeEndUserIntegration": "INTEGRATION_WEB_PLAYER",
                "timeZone": time_zone,
                "sp_t": "",
                "facet": "",
                "sectionItemsLimit": 10,
                "includeEpisodeContentRatingsV2": false,
            })
        ),
        browse_page(session, MADE_FOR_YOU, 0),
    );

    let mut feed = match home {
        Ok(data) => parse_home(&data),
        Err(error) => {
            log::warn!("Spotify Home feed unavailable: {error:#}");
            HomeFeed::default()
        }
    };
    match made {
        Ok(data) => append_made_for_you(
            &mut feed,
            parse_sections(data.pointer("/browse/sections/items")),
        ),
        Err(error) if feed.recent.is_empty() && feed.sections.is_empty() => return Err(error),
        Err(error) => log::warn!("Spotify Made For You unavailable: {error:#}"),
    }
    // Spotify can put Daily Mixes and Discover after the first 20 raw page
    // sections. Sonora's first page covers the initial rows; fetch the next
    // page too and de-duplicate by title and item identity.
    if let Ok(data) = browse_page(session, MADE_FOR_YOU, 20).await {
        append_made_for_you(
            &mut feed,
            parse_sections(data.pointer("/browse/sections/items")),
        );
    }
    name_blanks(session, &mut feed).await;
    if feed.recent.is_empty() && feed.sections.is_empty() {
        bail!("Spotify returned no readable Home sections");
    }
    Ok(feed)
}

pub async fn page(session: &Session, page_id: &str) -> Result<Vec<HomeSection>> {
    anyhow::ensure!(
        page_id.len() <= 100 && page_id.bytes().all(|b| b.is_ascii_alphanumeric()),
        "invalid Spotify page id"
    );
    let first = browse_page(session, page_id, 0).await?;
    let mut feed = HomeFeed {
        recent: Vec::new(),
        sections: parse_sections(first.pointer("/browse/sections/items")),
    };
    if let Ok(next) = browse_page(session, page_id, 20).await {
        append_made_for_you(
            &mut feed,
            parse_sections(next.pointer("/browse/sections/items")),
        );
    }
    Ok(feed.sections)
}

async fn browse_page(session: &Session, page_id: &str, offset: u32) -> Result<Value> {
    query(
        session,
        "browsePage",
        json!({
            "uri": format!("spotify:page:{page_id}"),
            "pagePagination": { "offset": offset, "limit": 20 },
            "sectionPagination": { "offset": 0, "limit": 10 },
            "browseEndUserIntegration": "INTEGRATION_WEB_PLAYER",
            "includeEpisodeContentRatingsV2": false,
        }),
    )
    .await
}

async fn query(session: &Session, operation: &str, variables: Value) -> Result<Value> {
    let hash = resolve_hash(operation, false).await?;
    match send(session, operation, &hash, &variables).await {
        Ok(data) => Ok(data),
        Err(first) => {
            let latest = resolve_hash(operation, true).await?;
            if latest == hash {
                return Err(first);
            }
            send(session, operation, &latest, &variables).await
        }
    }
}

async fn send(session: &Session, operation: &str, hash: &str, variables: &Value) -> Result<Value> {
    let token = session
        .login5()
        .auth_token()
        .await
        .context("Spotify access token")?;
    let client_token = session
        .spclient()
        .client_token()
        .await
        .context("Spotify client token")?;
    let body = serde_json::to_vec(&json!({
        "operationName": operation,
        "variables": variables,
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": hash } },
    }))?;
    let request = Request::builder()
        .method(Method::POST)
        .uri(ENDPOINT)
        .header(header::ACCEPT, "application/json")
        .header(header::CONTENT_TYPE, "application/json")
        .header("app-platform", "WebPlayer")
        .header("spotify-app-version", "896000000")
        .header(
            header::AUTHORIZATION,
            format!("{} {}", token.token_type, token.access_token),
        )
        .header(CLIENT_TOKEN, client_token)
        .body(Bytes::from(body))?;
    let body = session
        .http_client()
        .request_body(request)
        .await
        .context("Spotify Pathfinder request")?;
    let response: Value = serde_json::from_slice(&body).context("Spotify Pathfinder response")?;
    if let Some(errors) = response.get("errors").and_then(Value::as_array) {
        if !errors.is_empty() {
            bail!(
                "Spotify rejected {operation}: {}",
                errors
                    .iter()
                    .filter_map(|e| e.get("message").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("; ")
            );
        }
    }
    response
        .get("data")
        .cloned()
        .context("Spotify Pathfinder returned no data")
}

async fn resolve_hash(operation: &str, refresh: bool) -> Result<String> {
    let _flight = HASH_FLIGHT.lock().await;
    if !refresh {
        if let Some(hash) = HASHES.lock().unwrap().get(operation).cloned() {
            return Ok(hash);
        }
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
        .build()?;
    let discovered = match discover_bundle_hashes(&client).await {
        Ok(found) if found.contains_key(operation) => found,
        _ => {
            let value: Value = client
                .get(HASH_REGISTRY)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            value
                .get("operations")
                .and_then(Value::as_object)
                .context("Spotify hash registry has no operations")?
                .iter()
                .filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_owned())))
                .collect()
        }
    };
    let hash = discovered
        .get(operation)
        .filter(|hash| valid_hash(hash))
        .cloned()
        .with_context(|| format!("no valid Spotify {operation} query hash"))?;
    HASHES.lock().unwrap().extend(discovered);
    Ok(hash)
}

async fn discover_bundle_hashes(client: &reqwest::Client) -> Result<HashMap<String, String>> {
    let html = client
        .get("https://open.spotify.com/")
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    let bundle = html
        .split('"')
        .find(|part| part.starts_with(WEB_BUNDLE_PREFIX) && part.ends_with(".js"))
        .context("Spotify web player bundle not found")?;
    let script = client
        .get(bundle)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    let mut hashes = HashMap::new();
    for operation in ["home", "browsePage"] {
        if let Some(hash) = operation_hash(&script, operation) {
            hashes.insert(operation.to_owned(), hash.to_owned());
        }
    }
    Ok(hashes)
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn operation_hash<'a>(script: &'a str, operation: &str) -> Option<&'a str> {
    let marker = format!("\"{operation}\",\"query\",\"");
    let (_, after) = script.split_once(&marker)?;
    let hash = after.split('"').next()?;
    valid_hash(hash).then_some(hash)
}

fn parse_home(data: &Value) -> HomeFeed {
    let mut feed = HomeFeed::default();
    if let Some(shelves) = data
        .pointer("/home/sectionContainer/sections/items")
        .and_then(Value::as_array)
    {
        for shelf in shelves {
            let kind = shelf
                .pointer("/data/__typename")
                .and_then(Value::as_str)
                .unwrap_or("");
            if kind == "HomeShortsSectionData" && feed.recent.is_empty() {
                feed.recent = parse_items(shelf.pointer("/sectionItems/items"));
            } else if kind == "HomeGenericSectionData" {
                if let Some(section) = parse_section(shelf) {
                    feed.sections.push(section);
                }
            }
        }
    }
    feed
}

fn parse_sections(value: Option<&Value>) -> Vec<HomeSection> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(parse_section)
        .collect()
}

fn parse_section(value: &Value) -> Option<HomeSection> {
    let items = parse_items(value.pointer("/sectionItems/items"));
    if items.is_empty() {
        return None;
    }
    let title = value
        .pointer("/data/title/transformedLabel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    Some(HomeSection { title, items })
}

fn parse_items(value: Option<&Value>) -> Vec<HomeItem> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(parse_item)
        .collect()
}

fn parse_item(value: &Value) -> Option<HomeItem> {
    let uri = value.get("uri")?.as_str()?;
    let data = value.pointer("/content/data")?;
    let kind = data.get("__typename")?.as_str()?;
    let (kind, prefix, title, subtitle, art) = match kind {
        "Playlist" => (
            "playlist",
            "spotify:playlist:",
            data.get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim(),
            data.pointer("/ownerV2/data/name")
                .and_then(Value::as_str)
                .unwrap_or("Spotify"),
            data.pointer("/images/items/0/sources/0/url"),
        ),
        "Album" => (
            "album",
            "spotify:album:",
            data.get("name")?.as_str()?,
            data.pointer("/artists/items/0/profile/name")
                .and_then(Value::as_str)
                .unwrap_or("Spotify"),
            data.pointer("/coverArt/sources/0/url"),
        ),
        "Artist" => (
            "artist",
            "spotify:artist:",
            data.pointer("/profile/name")?.as_str()?,
            "Spotify",
            data.pointer("/visuals/avatarImage/sources/0/url"),
        ),
        "BrowseSectionContainer" => (
            "page",
            "spotify:page:",
            data.pointer("/data/cardRepresentation/title/transformedLabel")?
                .as_str()?,
            "Spotify",
            data.pointer("/data/cardRepresentation/artwork/sources/0/url"),
        ),
        _ => return None,
    };
    let id = uri.strip_prefix(prefix)?.to_owned();
    if id.is_empty() || (kind != "playlist" && title.trim().is_empty()) {
        return None;
    }
    let cover_url = art
        .and_then(Value::as_str)
        .filter(|url| url.starts_with("https://"))
        .map(str::to_owned);
    Some(HomeItem {
        kind: kind.to_owned(),
        id,
        title: title.to_owned(),
        subtitle: subtitle.to_owned(),
        cover_url,
    })
}

async fn name_blanks(session: &Session, feed: &mut HomeFeed) {
    let ids: HashSet<String> = feed
        .recent
        .iter()
        .chain(feed.sections.iter().flat_map(|s| &s.items))
        .filter(|item| item.kind == "playlist" && item.title.is_empty())
        .map(|item| item.id.clone())
        .take(30)
        .collect();
    if ids.is_empty() {
        return;
    }
    let mut pending = tokio::task::JoinSet::new();
    for id in ids {
        let session = session.clone();
        pending.spawn(async move {
            let spotify_id = SpotifyId::from_base62(&id).ok()?;
            let body = session.spclient().get_playlist(&spotify_id).await.ok()?;
            let list = SelectedListContent::parse_from_bytes(&body).ok()?;
            let title = list.attributes.name().trim().to_owned();
            (!title.is_empty()).then_some((id, title))
        });
    }
    let mut names = HashMap::new();
    while let Some(result) = pending.join_next().await {
        if let Ok(Some((id, title))) = result {
            names.insert(id, title);
        }
    }
    for item in feed
        .recent
        .iter_mut()
        .chain(feed.sections.iter_mut().flat_map(|s| &mut s.items))
    {
        if item.title.is_empty() {
            if let Some(name) = names.get(&item.id) {
                item.title = name.clone();
            }
        }
    }
    feed.recent.retain(|item| !item.title.is_empty());
    for section in &mut feed.sections {
        section.items.retain(|item| !item.title.is_empty());
    }
    feed.sections.retain(|section| !section.items.is_empty());
}

fn append_made_for_you(feed: &mut HomeFeed, sections: Vec<HomeSection>) {
    for section in sections {
        if let Some(existing) = feed
            .sections
            .iter_mut()
            .find(|row| row.title == section.title)
        {
            let mut shown: HashSet<_> = existing
                .items
                .iter()
                .map(|item| (item.kind.clone(), item.id.clone()))
                .collect();
            existing.items.extend(
                section
                    .items
                    .into_iter()
                    .filter(|item| shown.insert((item.kind.clone(), item.id.clone()))),
            );
        } else {
            // Spotify can intentionally include the same playlist in different shelves.
            feed.sections.push(section);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_personalized_home_sections() {
        let data = json!({"home":{"sectionContainer":{"sections":{"items":[{
            "data":{"__typename":"HomeGenericSectionData","title":{"transformedLabel":"Your Daily Mixes"}},
            "sectionItems":{"items":[{"uri":"spotify:playlist:abc","content":{"data":{
                "__typename":"Playlist","name":"Daily Mix 1","ownerV2":{"data":{"name":"Spotify"}},
                "images":{"items":[{"sources":[{"url":"https://image.example/one"}]}]}
            }}}]}
        }]}}}});
        let feed = parse_home(&data);
        assert_eq!(feed.sections[0].title, "Your Daily Mixes");
        assert_eq!(feed.sections[0].items[0].id, "abc");
    }

    #[test]
    fn reads_only_valid_operation_hashes() {
        let hash = "a".repeat(64);
        assert_eq!(
            operation_hash(&format!("x\"home\",\"query\",\"{hash}\""), "home"),
            Some(hash.as_str())
        );
        assert!(operation_hash("\"home\",\"query\",\"bad\"", "home").is_none());
    }

    #[tokio::test]
    #[ignore = "requires a cached Spotify Premium session and network"]
    async fn live_home_feed() {
        let app_data = std::env::var("APPDATA").expect("Windows app data directory");
        let app_dir = std::path::PathBuf::from(app_data).join("com.sadda.desktop");
        let session = crate::spotify_sonora::session::require(&app_dir)
            .await
            .expect("cached Spotify session");
        let feed = fetch(&session).await.expect("Spotify Home feed");
        println!(
            "Spotify Home sections: {:?}",
            feed.sections
                .iter()
                .map(|s| (&s.title, s.items.len()))
                .collect::<Vec<_>>()
        );
        assert!(!feed.sections.is_empty());
        let first_playlist = feed
            .sections
            .iter()
            .flat_map(|section| &section.items)
            .find(|item| item.kind == "playlist")
            .expect("a Spotify playlist card");
        let tracks = crate::spotify_sonora::browse::playlist_tracks(&session, &first_playlist.id)
            .await
            .expect("Spotify playlist tracks");
        println!(
            "Opened '{}' with {} tracks",
            first_playlist.title,
            tracks.len()
        );
        assert!(!tracks.is_empty());
    }
}
