use std::collections::HashMap;

use anyhow::{Context as _, Result};
use librespot_core::Session;
use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;

use super::wire;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributor {
    pub id: String,
    pub name: String,
    pub avatar_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    #[serde(flatten)]
    pub user: Contributor,
    pub followers: Option<u64>,
    pub following: Option<u64>,
    pub playlists: Vec<PublicPlaylist>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPlaylist {
    pub id: String,
    pub title: String,
    pub cover_url: Option<String>,
}

#[derive(Deserialize)]
struct ProfileResponse {
    display_name: Option<String>,
    name: Option<String>,
    image_url: Option<String>,
    followers_count: Option<u64>,
    following_count: Option<u64>,
    public_playlists: Option<Vec<PlaylistResponse>>,
}

#[derive(Deserialize)]
struct PlaylistResponse {
    uri: Option<String>,
    name: Option<String>,
    image_url: Option<String>,
}

pub fn username(value: &str) -> Option<&str> {
    let id = value.strip_prefix("spotify:user:").unwrap_or(value).trim();
    (!id.is_empty()
        && id.len() <= 256
        && id != "."
        && id != ".."
        && !id.starts_with("spotify:")
        && !id.contains(['/', '\\'])
        && !id.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then_some(id)
}

fn image(url: Option<String>) -> Option<String> {
    url.filter(|url| wire::fetchable(url))
}

impl ProfileResponse {
    fn contributor(&self, id: &str) -> Contributor {
        Contributor {
            id: id.to_owned(),
            name: self
                .display_name
                .as_deref()
                .filter(|name| !name.trim().is_empty())
                .or_else(|| self.name.as_deref().filter(|name| !name.trim().is_empty()))
                .unwrap_or(id)
                .to_owned(),
            avatar_url: image(self.image_url.clone()),
        }
    }
}

async fn fetch(session: &Session, id: &str, playlist_limit: u32) -> Result<ProfileResponse> {
    let bytes = session
        .spclient()
        .get_user_profile(&urlencoding::encode(id), Some(playlist_limit), Some(0))
        .await
        .context("could not fetch Spotify profile")?;
    serde_json::from_slice(&bytes).context("invalid Spotify profile")
}

pub async fn profile(session: &Session, id: &str) -> Result<UserProfile> {
    let id = username(id).context("invalid Spotify user ID")?;
    let found = fetch(session, id, 50).await?;
    let user = found.contributor(id);
    let playlists = found
        .public_playlists
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| {
            let uri = entry.uri?;
            let id = uri.strip_prefix("spotify:playlist:")?;
            let title = entry.name?;
            if id.len() != 22
                || !id.bytes().all(|byte| byte.is_ascii_alphanumeric())
                || title.trim().is_empty()
            {
                return None;
            }
            Some(PublicPlaylist {
                id: id.to_owned(),
                title,
                cover_url: image(entry.image_url),
            })
        })
        .collect();
    Ok(UserProfile {
        user,
        followers: found.followers_count,
        following: found.following_count,
        playlists,
    })
}

pub async fn contributors(session: &Session, ids: &[String]) -> HashMap<String, Contributor> {
    let mut names = HashMap::new();
    // Contributor lookup is optional. Cap fan-out for large collaborative playlists.
    for chunk in ids.chunks(8).take(4) {
        let mut pending = JoinSet::new();
        for id in chunk.iter().cloned() {
            let session = session.clone();
            pending.spawn(async move {
                tokio::time::timeout(std::time::Duration::from_secs(2), fetch(&session, &id, 0))
                    .await
                    .ok()?
                    .ok()
                    .map(|found| found.contributor(&id))
            });
        }
        while let Some(Ok(found)) = pending.join_next().await {
            if let Some(user) = found {
                names.insert(user.id.clone(), user);
            }
        }
    }
    names
}
