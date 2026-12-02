//! Spotify OAuth — port of `sonora/crates/music/src/spotify/auth.rs`.
//!
//! Same mechanism, adapted to Sadda:
//! - Spotify's OWN web client id (`65b708073fc0480ea92a077233ca87bd`),
//!   redirect `http://127.0.0.1:8989/login`, PKCE S256. Never Web API +
//!   client secret (Sonora rule).
//! - Localhost `TcpListener` callback, browser opened via `open` crate.
//! - Credentials cached under `<app_data>/spotify/credentials.json`
//!   (librespot `Cache`), file locked to 0600 on Unix (Sonora
//!   `credentials::secure` parity — see `secure_file`).
//! - Premium gate: polls `session.user_data()["type"]` up to 5s; non-premium
//!   shuts the session down with a typed `Premium` error.
//!
//! Errors are `anyhow`; the Tauri boundary in `session.rs` maps to `String`.

use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::path::PathBuf;

use anyhow::{anyhow, Context as _, Result};
use librespot_core::authentication::Credentials;
use librespot_core::cache::Cache;
use librespot_core::{Session, SessionConfig};
use oauth2::{
    basic::BasicClient, AuthUrl, AuthorizationCode, ClientId, CsrfToken, PkceCodeChallenge,
    RedirectUrl, Scope, TokenResponse as _, TokenUrl,
};

/// Sonora's public OAuth client ID. A user-supplied desktop client can override it.
pub const DEFAULT_CLIENT_ID: &str = "65b708073fc0480ea92a077233ca87bd";
static CLIENT_ID: std::sync::RwLock<Option<String>> = std::sync::RwLock::new(None);

pub fn set_client_id(id: Option<String>) {
    if let Ok(mut slot) = CLIENT_ID.write() {
        *slot = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    }
}

fn configured_client_id() -> Option<String> {
    CLIENT_ID.read().ok().and_then(|g| g.clone()).or_else(|| {
        std::env::var("SPOTIFY_DESKTOP_CLIENT_ID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }).or_else(|| Some(DEFAULT_CLIENT_ID.to_owned()))
}
pub const DEFAULT_REDIRECT_URI: &str = "http://127.0.0.1:8989/login";
const CREDENTIALS_FILE: &str = "credentials.json";

const PRODUCT_WAIT: std::time::Duration = std::time::Duration::from_secs(5);
const PRODUCT_POLL: std::time::Duration = std::time::Duration::from_millis(100);

pub const SCOPES: &[&str] = &[
    "playlist-read-collaborative",
    "playlist-read-private",
    "streaming",
    "user-follow-read",
    "user-library-read",
    "user-read-email",
    "user-read-playback-state",
    "user-read-private",
    "user-read-recently-played",
    "user-top-read",
];

#[derive(Clone, Debug)]
pub struct AuthConfig {
    /// Empty when no client ID is configured (sign-in is then refused).
    pub client_id: String,
    pub redirect_uri: String,
    pub cache_dir: PathBuf,
}

impl AuthConfig {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self {
            client_id: configured_client_id().unwrap_or_default(),
            redirect_uri: DEFAULT_REDIRECT_URI.to_owned(),
            cache_dir,
        }
    }

    pub fn from_env(cache_dir: PathBuf) -> Self {
        let mut config = Self::new(cache_dir);
        if let Ok(redirect_uri) = std::env::var("SONORA_REDIRECT_URI") {
            if !redirect_uri.trim().is_empty() {
                config.redirect_uri = redirect_uri;
            }
        }
        config
    }

    /// Stored credential librespot writes after a successful connect.
    pub fn file(&self) -> PathBuf {
        self.cache_dir.join(CREDENTIALS_FILE)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignInProblem {
    Premium,
    Cancelled,
    Refused,
    Credentials,
    Region,
    Network,
}

impl std::fmt::Display for SignInProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SignInProblem::Premium => write!(f, "Spotify Premium is required for this sign-in"),
            SignInProblem::Cancelled => write!(f, "Spotify sign-in was cancelled"),
            SignInProblem::Refused => write!(f, "Spotify refused the sign-in"),
            SignInProblem::Credentials => write!(f, "Spotify rejected the stored credentials"),
            SignInProblem::Region => write!(f, "Spotify is not available in this region"),
            SignInProblem::Network => write!(f, "Network error during Spotify sign-in"),
        }
    }
}

impl std::error::Error for SignInProblem {}

/// lib.rs prompt sink: Sonora passes a `PromptSink` that surfaces the URL in
/// the UI. Here we open the browser directly AND return the URL so the Tauri
/// command can surface it when the browser fails to open.
pub type UrlCallback = Box<dyn Fn(String) + Send + Sync>;

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn release(config: &AuthConfig) {
    // Wake any stale localhost listener holding the redirect port (Sonora parity).
    let Some(address) = socket_address(&config.redirect_uri) else {
        log::warn!(
            "spotify_sonora::auth: cannot read a socket address from {}",
            config.redirect_uri
        );
        return;
    };
    let Ok(mut stream) = std::net::TcpStream::connect(&address) else {
        return;
    };
    let _ = std::io::Write::write_all(&mut stream, b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
}

fn socket_address(uri: &str) -> Option<String> {
    let rest = uri
        .strip_prefix("http://")
        .or_else(|| uri.strip_prefix("https://"))?;
    let authority = rest.split('/').next().filter(|host| !host.is_empty())?;
    match authority.rsplit_once(':') {
        Some((_, port)) if port.chars().all(|digit| digit.is_ascii_digit()) => {
            Some(authority.to_owned())
        }
        _ => Some(format!("{authority}:80")),
    }
}

pub async fn restore(config: &AuthConfig) -> Result<Option<Session>> {
    let session = make_session(config)?;
    let Some(credentials) = session.cache().and_then(|cache| cache.credentials()) else {
        return Ok(None);
    };

    session.connect(credentials, true).await.map_err(denied)?;
    secure_file(&config.file());
    premium(&session).await?;
    Ok(Some(session))
}

/// Interactive login. `on_url` receives the Spotify authorize URL (open it in
/// the browser; Sonora also calls `open::that_in_background`).
pub async fn login(config: &AuthConfig, on_url: Option<UrlCallback>) -> Result<Session> {
    if config.client_id.is_empty() {
        return Err(anyhow!(
            "Spotify sign-in needs a client ID. Add it in Settings → Sources → Spotify (or set SPOTIFY_DESKTOP_CLIENT_ID)."
        ));
    }
    let client_id = config.client_id.clone();
    let redirect_uri = config.redirect_uri.clone();

    let access_token =
        tokio::task::spawn_blocking(move || authorize(&client_id, &redirect_uri, on_url)).await??;

    connect_token(config, &access_token).await
}

/// Connects the Sonora-style session after a shared PKCE login has obtained a
/// user token. Free accounts are screened before this call by the Web profile.
pub async fn connect_token(config: &AuthConfig, access_token: &str) -> Result<Session> {
    let session = make_session(config)?;
    session
        .connect(Credentials::with_access_token(access_token.to_owned()), true)
        .await
        .map_err(denied)?;
    secure_file(&config.file());
    premium(&session).await?;
    Ok(session)
}

fn authorize(client_id: &str, redirect_uri: &str, on_url: Option<UrlCallback>) -> Result<String> {
    let client = BasicClient::new(ClientId::new(client_id.to_owned()))
        .set_auth_uri(AuthUrl::new(
            "https://accounts.spotify.com/authorize".to_owned(),
        )?)
        .set_token_uri(TokenUrl::new(
            "https://accounts.spotify.com/api/token".to_owned(),
        )?)
        .set_redirect_uri(RedirectUrl::new(redirect_uri.to_owned())?);
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let scopes = SCOPES.iter().map(|scope| Scope::new((*scope).to_owned()));
    let (url, _) = client
        .authorize_url(CsrfToken::new_random)
        .add_scopes(scopes)
        .set_pkce_challenge(challenge)
        .url();
    if let Some(cb) = on_url {
        cb(url.to_string());
    }
    let address = socket_address(redirect_uri)
        .with_context(|| format!("redirect URI has no socket address: {redirect_uri}"))?;
    let listener = TcpListener::bind(&address)
        .with_context(|| format!("cannot listen for Spotify login at {address}"))?;
    if let Err(error) = open::that(url.as_str()) {
        log::warn!("could not open the Spotify authorization page: {error}");
    }
    // Keep the callback available for the in-app authorization link.
    listener.set_nonblocking(true)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if std::time::Instant::now() >= deadline {
                    anyhow::bail!("Spotify authorization timed out. Try signing in again.");
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(error) => return Err(error.into()),
        }
    };
    stream.set_nonblocking(false)?;
    let mut request = String::new();
    BufReader::new(&stream).read_line(&mut request)?;
    let target = request
        .split_whitespace()
        .nth(1)
        .context("Spotify login callback was malformed")?;
    let callback = oauth2::url::Url::parse(&format!("http://localhost{target}"))?;
    let query = callback
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    let response = "You can return to Sadda.";
    write!(
        stream,
        "HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{response}",
        response.len()
    )?;
    if let Some(error) = query.get("error") {
        if error.as_ref() == "access_denied" {
            anyhow::bail!(SignInProblem::Cancelled);
        }
        anyhow::bail!(SignInProblem::Refused);
    }
    let code = query
        .get("code")
        .context("Spotify login callback had no authorization code")?;
    let token = client
        .exchange_code(AuthorizationCode::new(code.to_string()))
        .set_pkce_verifier(verifier)
        .request(&exchange)
        .map_err(|error| anyhow!("failed to exchange Spotify authorization code: {error}"))?;
    Ok(token.access_token().secret().to_owned())
}

/// Carries one oauth2 request over reqwest (Sonora parity: oauth2 only knows
/// the reqwest it was built against, so the workspace one is handed in here).
fn exchange(request: oauth2::HttpRequest) -> Result<oauth2::HttpResponse, reqwest::Error> {
    let sent = reqwest::blocking::Client::new().execute(request.try_into()?)?;
    let status = sent.status();
    let headers = sent.headers().clone();
    let mut response = http::Response::new(sent.bytes()?.to_vec());
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    Ok(response)
}

async fn premium(session: &Session) -> Result<()> {
    let deadline = tokio::time::Instant::now() + PRODUCT_WAIT;
    loop {
        if let Some(account) = session.user_data().attributes.get("type") {
            match account.as_str() {
                "premium" => return Ok(()),
                _ => {
                    session.shutdown();
                    anyhow::bail!(SignInProblem::Premium);
                }
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(());
        }
        tokio::time::sleep(PRODUCT_POLL).await;
    }
}

fn denied(error: librespot_core::Error) -> anyhow::Error {
    let problem = classify(&error.to_string());
    anyhow::Error::new(error).context(SignInProblemWrapper(problem))
}

#[derive(Debug)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
struct SignInProblemWrapper(SignInProblem);
impl std::error::Error for SignInProblemWrapper {}
impl std::fmt::Display for SignInProblemWrapper {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

fn classify(message: &str) -> SignInProblem {
    let message = message.to_lowercase();
    if message.contains("travel restriction") {
        return SignInProblem::Region;
    }
    if message.contains("bad credentials") || message.contains("invalid credentials") {
        return SignInProblem::Credentials;
    }
    if message.contains("connection")
        || message.contains("timed out")
        || message.contains("dns")
        || message.contains("network")
    {
        return SignInProblem::Network;
    }
    SignInProblem::Refused
}

pub fn forget(config: &AuthConfig) {
    let _ = std::fs::remove_file(config.file());
}

/// chmod 0600 on Unix (Sonora `credentials::secure` parity).
fn secure_file(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o600);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn make_session(config: &AuthConfig) -> Result<Session> {
    let _ = std::fs::create_dir_all(&config.cache_dir);
    let cache = Cache::new(Some(config.cache_dir.as_path()), None, None, None)
        .with_context(|| format!("cannot open cache at {}", config.cache_dir.display()))?;

    let mut session_config = SessionConfig::default();
    if !config.client_id.is_empty() {
        session_config.client_id = config.client_id.clone();
    }

    Ok(Session::new(session_config, Some(cache)))
}

/// Human-readable mapping for the Tauri boundary (`String` errors).
pub fn friendly_error(err: anyhow::Error) -> String {
    if let Some(p) = err.downcast_ref::<SignInProblem>() {
        return p.to_string();
    }
    for cause in err.chain() {
        if let Some(p) = cause.downcast_ref::<SignInProblem>() {
            return p.to_string();
        }
        if let Some(w) = cause.downcast_ref::<SignInProblemWrapper>() {
            return w.0.to_string();
        }
    }
    format!("{err:#}")
}

#[cfg(test)]
mod tests {
    use super::{socket_address, AuthConfig, SCOPES};

    #[test]
    fn connect_uses_sonora_spotify_client_and_scope_set() {
        let config = AuthConfig::new(std::path::PathBuf::from("spotify"));
        assert_eq!(config.client_id, "65b708073fc0480ea92a077233ca87bd");
        assert_eq!(config.redirect_uri, "http://127.0.0.1:8989/login");
        assert!(SCOPES.contains(&"streaming"));
        assert!(SCOPES.contains(&"user-library-read"));
    }

    #[test]
    fn reads_host_and_port() {
        assert_eq!(
            socket_address("http://127.0.0.1:8989/login").as_deref(),
            Some("127.0.0.1:8989")
        );
    }

    #[test]
    fn defaults_a_missing_port() {
        assert_eq!(
            socket_address("http://localhost/login").as_deref(),
            Some("localhost:80")
        );
    }

    #[test]
    fn rejects_a_uri_without_a_scheme() {
        assert!(socket_address("127.0.0.1:8989/login").is_none());
    }
}
