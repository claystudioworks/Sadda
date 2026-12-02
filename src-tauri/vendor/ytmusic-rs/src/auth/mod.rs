//! Authentication support: browser headers and OAuth (device code flow).
//!
//! Mirrors `ytmusicapi/auth/`.

use crate::constants::*;
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The detected authentication type - mirrors `auth.types.AuthType`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthType {
    Unauthorized,
    Browser,
    OAuthCustomFull,
    OAuthCustomClient,
}

/// Parsed browser-style auth headers (the contents of `browser.json`).
pub type AuthHeaders = BTreeMap<String, String>;

/// Parse an auth argument: either a path to a JSON file or a raw JSON string.
/// Returns the parsed headers.
pub fn parse_auth_str(auth: &str) -> Result<AuthHeaders> {
    let content = std::fs::read_to_string(auth)
        .unwrap_or_else(|_| auth.to_string()); // fall back to treating it as raw JSON
    let value: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| Error::UserError(format!("Invalid auth JSON provided: {e}")))?;
    let obj = value
        .as_object()
        .ok_or_else(|| Error::UserError("Auth JSON must be an object of header key/value pairs".into()))?;
    let mut headers = AuthHeaders::new();
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            headers.insert(k.to_lowercase(), s.to_string());
        }
    }
    Ok(headers)
}

/// Determine the auth type from parsed headers - mirrors `determine_auth_type`.
pub fn determine_auth_type(headers: &AuthHeaders) -> AuthType {
    if headers.contains_key("authorization") && headers.contains_key("cookie") {
        AuthType::Browser
    } else if headers.contains_key("client_id") && !headers.contains_key("refresh_token") {
        AuthType::OAuthCustomFull
    } else {
        AuthType::OAuthCustomClient
    }
}

/// Run `ytmusicapi setup` equivalent interactively is not supported; construct
/// `browser.json` manually or use [`parse_auth_str`] with pasted JSON.
pub mod browser {
    use super::*;

    /// Check whether raw header lines contain the required browser keys.
    pub fn is_browser(headers: &AuthHeaders) -> bool {
        headers.contains_key("authorization") && headers.contains_key("cookie")
    }
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

/// An OAuth token as stored in e.g. `oauth.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OAuthToken {
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub token_type: Option<String>,
}

impl OAuthToken {
    pub fn members() -> &'static [&'static str] {
        &[
            "access_token",
            "refresh_token",
            "expires_at",
            "scope",
            "token_type",
        ]
    }

    /// Format as a bearer authorization header value.
    pub fn as_auth(&self) -> String {
        format!("Bearer {}", self.access_token)
    }

    pub fn is_expired(&self) -> bool {
        match self.expires_at {
            Some(at) => chrono::Utc::now().timestamp() >= at - 30,
            None => true,
        }
    }
}

/// OAuth client credentials (client id + secret obtained per the ytmusicapi docs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OAuthCredentials {
    pub client_id: String,
    pub client_secret: String,
}

/// Response of the device-code request step.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceCodeResponse {
    pub device_code: String,
    pub user_code: String,
    #[serde(rename = "verification_url", alias = "verification_uri")]
    pub verification_url: String,
    pub expires_in: i64,
    pub interval: Option<u64>,
}

impl OAuthCredentials {
    pub fn new(client_id: impl Into<String>, client_secret: impl Into<String>) -> Self {
        Self {
            client_id: client_id.into(),
            client_secret: client_secret.into(),
        }
    }

    async fn post_form(&self, url: &str, form: &[(&str, &str)]) -> Result<serde_json::Value> {
        let client = reqwest::Client::new();
        let resp = client
            .post(url)
            .header(reqwest::header::USER_AGENT, OAUTH_USER_AGENT)
            .form(&form)
            .send()
            .await?;
        let status = resp.status();
        let body: serde_json::Value = resp.json().await.unwrap_or(serde_json::json!({}));
        if !status.is_success() {
            return Err(Error::ServerError(format!(
                "Server returned HTTP {status}: {body}"
            )));
        }
        Ok(body)
    }

    /// Step 1 of the device code flow: get a verification URL + user code.
    pub async fn get_device_code(&self) -> Result<DeviceCodeResponse> {
        self.post_form(
            OAUTH_CODE_URL,
            &[("client_id", &self.client_id), ("scope", OAUTH_SCOPE)],
        )
        .await?
        .serde_into()
    }

    /// Step 2: exchange the (approved) device code for a token.
    pub async fn get_token_from_device_code(&self, device_code: &str) -> Result<OAuthToken> {
        let body = self
            .post_form(
                OAUTH_TOKEN_URL,
                &[
                    ("client_id", &self.client_id),
                    ("client_secret", &self.client_secret),
                    ("code", device_code),
                    ("grant_type", "http://oauth.net/grant_type/device/1.0"),
                ],
            )
            .await?;
        token_from_response(body)
    }

    /// Refresh an existing token using its refresh token.
    pub async fn refresh_token(&self, refresh_token: &str) -> Result<OAuthToken> {
        let body = self
            .post_form(
                OAUTH_TOKEN_URL,
                &[
                    ("client_id", &self.client_id),
                    ("client_secret", &self.client_secret),
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token),
                ],
            )
            .await?;
        // preserve the original refresh token when Google does not send a new one
        let mut token = token_from_response(body)?;
        if token.refresh_token.is_none() {
            token.refresh_token = Some(refresh_token.to_string());
        }
        Ok(token)
    }
}

fn token_from_response(body: serde_json::Value) -> Result<OAuthToken> {
    if let Some(err) = body.get("error").and_then(|e| e.as_str()) {
        return Err(Error::ServerError(format!("OAuth error: {err}")));
    }
    let obj = body
        .as_object()
        .ok_or_else(|| Error::ServerError("Invalid OAuth response".into()))?;
    let access_token = obj
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| Error::ServerError("Missing access_token in OAuth response".into()))?;
    let expires_in = obj.get("expires_in").and_then(|v| v.as_i64()).unwrap_or(0);
    Ok(OAuthToken {
        access_token: access_token.into(),
        refresh_token: obj
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        expires_at: Some(chrono::Utc::now().timestamp() + expires_in),
        scope: obj.get("scope").and_then(|v| v.as_str()).map(str::to_string),
        token_type: obj
            .get("token_type")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

use serde::de::DeserializeOwned;

trait SerdeInto {
    fn serde_into<T: DeserializeOwned>(self) -> Result<T>;
}

impl SerdeInto for serde_json::Value {
    fn serde_into<T: DeserializeOwned>(self) -> Result<T> {
        serde_json::from_value(self).map_err(Error::Json)
    }
}

// re-export default headers builder used by the client for visitor-id requests
pub use crate::helpers::initialize_headers as default_headers;
