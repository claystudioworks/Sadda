//! The main [`YTMusic`] client - mirrors `ytmusicapi/ytmusic.py`.

use crate::types::PointerExt;
use crate::auth::{determine_auth_type, parse_auth_str, AuthHeaders, AuthType, OAuthCredentials, OAuthToken};
use crate::constants::*;
use crate::error::{Error, Result};
use crate::helpers::{get_authorization, initialize_context, initialize_headers, sapisid_from_cookie};
use crate::types::JsonDict;
use serde_json::json;

/// Allows automated interactions with YouTube Music by emulating the YouTube web
/// client's requests. Permits both authenticated and non-authenticated requests.
pub struct YTMusic {
    pub(crate) http: reqwest::Client,
    pub(crate) auth_type: AuthType,
    /// Raw browser-style auth headers (browser auth / custom full oauth)
    pub(crate) auth_headers: Option<AuthHeaders>,
    /// OAuth credentials + current token (custom client oauth)
    pub(crate) oauth: Option<(OAuthCredentials, tokio::sync::Mutex<OAuthToken>)>,
    /// Optional cache file for refreshed oauth tokens
    pub(crate) auth_path: Option<String>,
    pub(crate) context: JsonDict,
    pub(crate) params: String,
    pub(crate) sapisid: Option<String>,
    pub(crate) origin: Option<String>,
    pub(crate) base_headers: tokio::sync::OnceCell<reqwest::header::HeaderMap>,
}

impl YTMusic {
    /// Create a new instance to interact with YouTube Music without authentication.
    ///
    /// Authentication credentials are needed to manage your library.
    pub fn new() -> Result<Self> {
        Self::new_inner(None, None, None)
    }

    /// Create an authenticated instance.
    ///
    /// :param auth: path to a JSON file with request headers (`browser.json`) or raw JSON string.
    ///   See the ytmusicapi documentation for how to obtain it.
    pub fn with_auth(auth: &str) -> Result<Self> {
        Self::new_inner(Some(auth), None, None)
    }

    /// Create an instance with explicit OAuth credentials (for refreshing tokens).
    pub fn with_auth_and_oauth(
        auth: &str,
        oauth_credentials: OAuthCredentials,
    ) -> Result<Self> {
        Self::new_inner(Some(auth), Some(oauth_credentials), None)
    }

    fn new_inner(
        auth: Option<&str>,
        oauth_credentials: Option<OAuthCredentials>,
        auth_path: Option<&str>,
    ) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(std::time::Duration::from_secs(30))
            .build()?;

        let mut auth_type = AuthType::Unauthorized;
        let mut auth_headers: Option<AuthHeaders> = None;
        let mut oauth = None;
        let mut sapisid = None;
        let mut origin = None;

        if let Some(auth_str) = auth {
            let headers = parse_auth_str(auth_str)?;
            auth_type = determine_auth_type(&headers);

            match auth_type {
                AuthType::OAuthCustomClient => {
                    let creds = oauth_credentials.ok_or_else(|| {
                        Error::UserError(
                            "oauth JSON provided via auth argument, but oauth_credentials not provided.\n\
                             Please provide oauth_credentials as specified in the OAuth setup documentation."
                                .into(),
                        )
                    })?;
                    // filter unknown keys so previously saved oauth.json files load cleanly
                    let token = OAuthToken {
                        access_token: headers.get("access_token").cloned().unwrap_or_default(),
                        refresh_token: headers.get("refresh_token").cloned(),
                        expires_at: headers
                            .get("expires_at")
                            .and_then(|v| v.parse::<i64>().ok()),
                        scope: headers.get("scope").cloned(),
                        token_type: headers.get("token_type").cloned(),
                    };
                    oauth = Some((creds, tokio::sync::Mutex::new(token)));
                }
                AuthType::Browser => {
                    let cookie = headers
                        .get("cookie")
                        .ok_or_else(|| {
                            Error::UserError(
                                "Your cookie is missing the required value __Secure-3PAPISID".into(),
                            )
                        })?;
                    sapisid = Some(sapisid_from_cookie(cookie)?);
                    origin = Some(
                        headers
                            .get("origin")
                            .or_else(|| headers.get("x-origin"))
                            .cloned()
                            .unwrap_or_else(|| YTM_DOMAIN.to_string()),
                    );
                    auth_headers = Some(headers);
                }
                AuthType::OAuthCustomFull => {
                    auth_headers = Some(headers);
                }
                AuthType::Unauthorized => {}
            }
        }

        let context = initialize_context();

        let params = if auth_type == AuthType::Browser {
            format!("{YTM_PARAMS}{YTM_PARAMS_KEY}")
        } else {
            YTM_PARAMS.to_string()
        };

        Ok(Self {
            http,
            auth_type,
            auth_headers,
            oauth,
            auth_path: auth_path.map(str::to_string),
            context,
            params,
            sapisid,
            origin,
            base_headers: tokio::sync::OnceCell::new(),
        })
    }

    /// Set the interface language (e.g. `"en"`, `"de"`).
    pub fn set_language(&mut self, language: &str) -> Result<()> {
        if !SUPPORTED_LANGUAGES.contains(&language) {
            return Err(Error::UserError(format!(
                "Language not supported. Supported languages are {}.",
                SUPPORTED_LANGUAGES.join(", ")
            )));
        }
        self.context
            .pointer_mut("/context/client/hl")
            .map(|v| *v = json!(language));
        Ok(())
    }

    /// Set the user location (e.g. `"US"`, `"DE"`).
    pub fn set_location(&mut self, location: &str) -> Result<()> {
        if !is_supported_location(location) {
            return Err(Error::UserError(
                "Location not supported. Check the FAQ for supported locations.".into(),
            ));
        }
        self.context
            .pointer_mut("/context/client/gl")
            .map(|v| *v = json!(location));
        Ok(())
    }

    /// Specify a user ID string to send requests on behalf of a brand account.
    pub fn set_user(&mut self, user: &str) {
        self.context
            .pointer_mut("/context/user/onBehalfOfUser")
            .map(|v| *v = json!(user));
    }

    /// Whether this instance is authenticated.
    pub fn is_authenticated(&self) -> bool {
        self.auth_type != AuthType::Unauthorized
    }

    /// Checks if the user has provided authorization credentials.
    pub(crate) fn check_auth(&self) -> Result<()> {
        if self.auth_type == AuthType::Unauthorized {
            return Err(Error::UserError(
                "Please provide authentication before using this function".into(),
            ));
        }
        Ok(())
    }

    /// Fetch the X-Goog-Visitor-Id from the YTM homepage.
    async fn get_visitor_id(&self) -> String {
        let default = initialize_headers();
        let mut headers = reqwest::header::HeaderMap::new();
        for (k, v) in default {
            if let (Ok(name), Ok(value)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                reqwest::header::HeaderValue::from_str(&v),
            ) {
                headers.insert(name, value);
            }
        }
        let resp = self
            .http
            .get(YTM_DOMAIN)
            .header("cookie", "SOCS=CAI")
            .headers(headers)
            .send()
            .await;
        if let Ok(resp) = resp {
            if let Ok(text) = resp.text().await {
                let re = regex::Regex::new(r"ytcfg\.set\s*\(\s*(\{.+?\})\s*\)\s*;").unwrap();
                if let Some(m) = re.captures(&text) {
                    if let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&m[1]) {
                        if let Some(visitor) =
                            cfg.get("VISITOR_DATA").and_then(|v| v.as_str())
                        {
                            return visitor.to_string();
                        }
                    }
                }
            }
        }
        String::new()
    }

    /// Base headers including the visitor id.
    async fn base_header_map(&self) -> reqwest::header::HeaderMap {
        self.base_headers
            .get_or_init(|| async {
                let mut map = reqwest::header::HeaderMap::new();

                let pairs: Vec<(String, String)> = match (self.auth_type, &self.auth_headers) {
                    (AuthType::Browser, Some(h)) | (AuthType::OAuthCustomFull, Some(h)) => h
                        .iter()
                        .filter(|(k, _)| k.as_str() != "access_token" && k.as_str() != "expires_at")
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect(),
                    _ => initialize_headers(),
                };

                let mut has_visitor_id = false;
                for (k, v) in pairs {
                    if k.eq_ignore_ascii_case("x-goog-visitor-id") {
                        has_visitor_id = true;
                    }
                    if let (Ok(name), Ok(value)) = (
                        reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                        reqwest::header::HeaderValue::from_str(&v),
                    ) {
                        map.insert(name, value);
                    }
                }

                if !has_visitor_id {
                    let visitor = self.get_visitor_id().await;
                    if !visitor.is_empty() {
                        if let Ok(value) = reqwest::header::HeaderValue::from_str(&visitor) {
                            map.insert("X-Goog-Visitor-Id", value);
                        }
                    }
                }

                map
            })
            .await
            .clone()
    }

    /// Full request headers, updated per request (authorization may rotate).
    pub(crate) async fn request_headers(&self) -> Result<reqwest::header::HeaderMap> {
        let mut headers = self.base_header_map().await;

        match self.auth_type {
            AuthType::Browser => {
                let auth = get_authorization(&format!(
                    "{} {}",
                    self.sapisid.clone().unwrap_or_default(),
                    self.origin.clone().unwrap_or_default()
                ));
                headers.insert(
                    "authorization",
                    reqwest::header::HeaderValue::from_str(&auth)?,
                );
            }
            AuthType::OAuthCustomClient => {
                let (creds, token_mutex) = self.oauth.as_ref().unwrap();
                let mut token = token_mutex.lock().await;
                if token.is_expired() {
                    let refresh = token
                        .refresh_token
                        .clone()
                        .ok_or_else(|| Error::UserError("OAuth token expired and no refresh_token available".into()))?;
                    *token = creds.refresh_token(&refresh).await?;
                    // persist refreshed token if we know the source file
                    if let Some(path) = &self.auth_path {
                        let _ = std::fs::write(
                            path,
                            serde_json::to_string_pretty(&*token).unwrap_or_default(),
                        );
                    }
                }
                headers.insert("authorization", token.as_auth().try_into()?);
                let ts = chrono::Utc::now().timestamp().to_string();
                headers.insert(
                    "X-Goog-Request-Time",
                    reqwest::header::HeaderValue::from_str(&ts)?,
                );
            }
            _ => {}
        }

        // google cookie docs: https://policies.google.com/technologies/cookies
        if !headers.contains_key("cookie") {
            headers.insert("cookie", reqwest::header::HeaderValue::from_static("SOCS=CAI"));
        }

        Ok(headers)
    }

    /// Send a POST request to an InnerTube endpoint.
    /// Hidden debug access to raw InnerTube responses.
    #[doc(hidden)]
    pub async fn debug_send_request(
        &self,
        endpoint: &str,
        body: JsonDict,
    ) -> Result<serde_json::Value> {
        self.send_request(endpoint, body, "").await
    }

    pub(crate) async fn send_request(
        &self,
        endpoint: &str,
        body: JsonDict,
        additional_params: &str,
    ) -> Result<serde_json::Value> {
        let mut body = body;
        body.insert("context".into(), json!(self.context["context"]));

        let url = format!("{YTM_BASE_API}{endpoint}{}{additional_params}", self.params);
        let response = self
            .http
            .post(&url)
            .json(&body)
            .headers(self.request_headers().await?)
            .send()
            .await?;

        let status = response.status();
        let text: serde_json::Value = response.json().await.unwrap_or(json!({}));
        if status.as_u16() >= 400 {
            let message = text
                .pointer("/error/message")
                .and_then(|m| m.as_str())
                .unwrap_or_default();
            return Err(Error::ServerError(format!(
                "Server returned HTTP {status}: {}.\n{message}",
                status.canonical_reason().unwrap_or("")
            )));
        }
        Ok(text)
    }

    /// Send a GET request (used e.g. for visitor id and playlist lookups).
    pub(crate) async fn send_get_request(
        &self,
        url: &str,
        params: &[(&str, &str)],
    ) -> Result<String> {
        let mut req = self.http.get(url).headers(self.request_headers().await?);
        for (k, v) in params {
            req = req.query(&[(k, v)]);
        }
        let response = req.send().await?;
        Ok(response.text().await?)
    }

    /// Send a GET request with default (unauthenticated) headers.
    #[allow(dead_code)]
    pub(crate) async fn send_get_request_base(&self, url: &str, params: &[(&str, &str)]) -> Result<String> {
        let mut req = self.http.get(url);
        for (k, v) in initialize_headers() {
            req = req.header(k.as_str(), v.as_str());
        }
        for (k, v) in params {
            req = req.query(&[(k, v)]);
        }
        req = req.header("cookie", "SOCS=CAI");
        let response = req.send().await?;
        Ok(response.text().await?)
    }

    /// Extract the URL for the `base.js` script from YouTube Music.
    ///
    /// Mirror of `get_basejs_url`.
    pub async fn get_basejs_url(&self) -> Result<String> {
        let response = self.send_get_request_base(YTM_DOMAIN, &[]).await?;
        let re = regex::Regex::new(r#"jsUrl"\s*:\s*"([^"]+)""#).unwrap();
        let captures = re.captures(&response).ok_or_else(|| {
            Error::UserError("Could not identify the URL for base.js player.".into())
        })?;
        Ok(format!("{YTM_DOMAIN}{}", &captures[1]))
    }

    /// Fetch the `base.js` script from YouTube Music and parse out the
    /// `signatureTimestamp` for use with the streaming requests.
    ///
    /// Mirror of `get_signatureTimestamp`. Use [`Self::get_basejs_url`] first
    /// if you want to cache the script URL; otherwise it is resolved here.
    pub async fn get_signature_timestamp(&self, url: Option<&str>) -> Result<i64> {
        let response = match url {
            Some(u) => self.send_get_request_base(u, &[]).await?,
            None => {
                let url = self.get_basejs_url().await?;
                self.send_get_request_base(&url, &[]).await?
            }
        };
        let re = regex::Regex::new(r"signatureTimestamp[:=](\d+)").unwrap();
        let captures = re.captures(&response).ok_or_else(|| {
            Error::UserError("Unable to identify the signatureTimestamp.".into())
        })?;
        captures[1]
            .parse::<i64>()
            .map_err(|_| Error::UserError("Unable to identify the signatureTimestamp.".into()))
    }
}

