//! The one error type that crosses the Tauri boundary.
//!
//! Every `#[tauri::command]` returns `Result<T, AppError>`. It serializes as
//! `{ "code": "<snake_case>", "detail": "<message>" }`, so the frontend
//! (`src/utils/backend/errors.ts`) switches on `code` and never has to parse
//! a message string. `detail` is for logs and "show the technical reason"
//! surfaces; do not branch on it.
//!
//! Adding a code: add the variant here, add it to `ALL_CODES` and to the
//! `BackendErrorCode` union in `errors.ts` (the `codes_match_the_frontend`
//! test fails until both agree).

use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", content = "detail", rename_all = "snake_case")]
pub enum AppError {
    /// Bad input from the caller: empty, malformed or refused (private URL…).
    InvalidInput(String),
    /// The thing asked for does not exist (HTTP 404, unknown id…).
    NotFound(String),
    /// Could not reach the remote service (DNS, connect, TLS, offline).
    Network(String),
    /// The call exceeded its time budget.
    Timeout(String),
    /// The remote service throttled us (HTTP 429).
    RateLimited(String),
    /// Not signed in, token expired or rejected (HTTP 401/403 on an API call).
    Auth(String),
    /// YouTube requires a browser session before it will serve this video.
    YoutubeBotChallenge(String),
    /// The source cannot serve this (unsupported URL/format, region or age lock).
    Unsupported(String),
    /// A signed stream URL is no longer valid (expired signature, stale token).
    StreamExpired(String),
    /// A bundled helper (yt-dlp…) is too old to parse the target any more.
    ToolOutdated(String),
    /// A local feature or service is not running / not configured.
    Unavailable(String),
    /// The remote service answered with an error we cannot classify further.
    Upstream(String),
    /// Local file-system failure.
    Io(String),
    /// Local database / keychain failure.
    Storage(String),
    /// Everything else: a bug or an error nobody classified yet.
    Internal(String),
}

/// Every wire code, for the frontend-contract test.
#[cfg(test)]
pub const ALL_CODES: [&str; 15] = [
    "invalid_input",
    "not_found",
    "network",
    "timeout",
    "rate_limited",
    "auth",
    "youtube_bot_challenge",
    "unsupported",
    "stream_expired",
    "tool_outdated",
    "unavailable",
    "upstream",
    "io",
    "storage",
    "internal",
];

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::InvalidInput(_) => "invalid_input",
            AppError::NotFound(_) => "not_found",
            AppError::Network(_) => "network",
            AppError::Timeout(_) => "timeout",
            AppError::RateLimited(_) => "rate_limited",
            AppError::Auth(_) => "auth",
            AppError::YoutubeBotChallenge(_) => "youtube_bot_challenge",
            AppError::Unsupported(_) => "unsupported",
            AppError::StreamExpired(_) => "stream_expired",
            AppError::ToolOutdated(_) => "tool_outdated",
            AppError::Unavailable(_) => "unavailable",
            AppError::Upstream(_) => "upstream",
            AppError::Io(_) => "io",
            AppError::Storage(_) => "storage",
            AppError::Internal(_) => "internal",
        }
    }

    pub fn detail(&self) -> &str {
        match self {
            AppError::InvalidInput(d)
            | AppError::NotFound(d)
            | AppError::Network(d)
            | AppError::Timeout(d)
            | AppError::RateLimited(d)
            | AppError::Auth(d)
            | AppError::YoutubeBotChallenge(d)
            | AppError::Unsupported(d)
            | AppError::StreamExpired(d)
            | AppError::ToolOutdated(d)
            | AppError::Unavailable(d)
            | AppError::Upstream(d)
            | AppError::Io(d)
            | AppError::Storage(d)
            | AppError::Internal(d) => d,
        }
    }

    /// Classify an HTTP status from a remote API.
    pub fn from_http_status(status: u16, what: impl Into<String>) -> Self {
        let what = what.into();
        match status {
            401 | 403 => AppError::Auth(format!("HTTP {status}: {what}")),
            404 | 410 => AppError::NotFound(format!("HTTP {status}: {what}")),
            408 | 504 => AppError::Timeout(format!("HTTP {status}: {what}")),
            429 => AppError::RateLimited(format!("HTTP {status}: {what}")),
            _ => AppError::Upstream(format!("HTTP {status}: {what}")),
        }
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.detail())
    }
}

impl std::error::Error for AppError {}

/// Plain messages keep working with `?` and `.into()`; they are `internal`
/// until a call site classifies them with a real variant.
impl From<String> for AppError {
    fn from(s: String) -> Self {
        AppError::Internal(s)
    }
}

impl From<&str> for AppError {
    fn from(s: &str) -> Self {
        AppError::Internal(s.to_string())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() {
            AppError::Timeout(e.to_string())
        } else if e.is_connect() || e.is_request() {
            AppError::Network(e.to_string())
        } else if let Some(status) = e.status() {
            AppError::from_http_status(status.as_u16(), e.to_string())
        } else {
            AppError::Upstream(e.to_string())
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::Io(e.to_string())
    }
}

impl From<crate::ytdlp_stream::StreamError> for AppError {
    fn from(e: crate::ytdlp_stream::StreamError) -> Self {
        use crate::ytdlp_stream::StreamError as S;
        match e {
            S::BotChallenge(m) => AppError::YoutubeBotChallenge(m),
            S::Expired(m) => AppError::StreamExpired(m),
            S::Unsupported(m) => AppError::Unsupported(m),
            S::Network(m) => AppError::Network(m),
            S::YtdlpOutdated(m) => AppError::ToolOutdated(m),
            S::Timeout => AppError::Timeout("yt-dlp timed out".into()),
            S::Extraction(m) => AppError::Upstream(m),
        }
    }
}

/// `expr.app_err()` turns any `Result<T, E: Into<AppError>>` (notably the
/// `Result<T, String>` that engine helpers still return) into
/// `Result<T, AppError>` at the command boundary.
pub trait IntoAppResult<T> {
    fn app_err(self) -> Result<T, AppError>;
}

impl<T, E: Into<AppError>> IntoAppResult<T> for Result<T, E> {
    fn app_err(self) -> Result<T, AppError> {
        self.map_err(Into::into)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_as_code_and_detail() {
        let v = serde_json::to_value(AppError::Network("dns failure".into())).unwrap();
        assert_eq!(v, json!({ "code": "network", "detail": "dns failure" }));
        let v = serde_json::to_value(AppError::StreamExpired("403".into())).unwrap();
        assert_eq!(v, json!({ "code": "stream_expired", "detail": "403" }));
    }

    #[test]
    fn every_variant_serializes_to_its_listed_code() {
        let all = [
            AppError::InvalidInput(String::new()),
            AppError::NotFound(String::new()),
            AppError::Network(String::new()),
            AppError::Timeout(String::new()),
            AppError::RateLimited(String::new()),
            AppError::Auth(String::new()),
            AppError::YoutubeBotChallenge(String::new()),
            AppError::Unsupported(String::new()),
            AppError::StreamExpired(String::new()),
            AppError::ToolOutdated(String::new()),
            AppError::Unavailable(String::new()),
            AppError::Upstream(String::new()),
            AppError::Io(String::new()),
            AppError::Storage(String::new()),
            AppError::Internal(String::new()),
        ];
        assert_eq!(all.len(), ALL_CODES.len());
        for (e, code) in all.iter().zip(ALL_CODES) {
            assert_eq!(e.code(), code);
            assert_eq!(serde_json::to_value(e).unwrap()["code"], code);
        }
    }

    #[test]
    fn http_statuses_map_to_the_code_the_frontend_branches_on() {
        assert_eq!(AppError::from_http_status(404, "x").code(), "not_found");
        assert_eq!(AppError::from_http_status(429, "x").code(), "rate_limited");
        assert_eq!(AppError::from_http_status(401, "x").code(), "auth");
        assert_eq!(AppError::from_http_status(403, "x").code(), "auth");
        assert_eq!(AppError::from_http_status(504, "x").code(), "timeout");
        assert_eq!(AppError::from_http_status(500, "x").code(), "upstream");
    }

    #[test]
    fn plain_strings_become_internal_so_question_mark_keeps_working() {
        fn inner() -> Result<(), String> {
            Err("boom".into())
        }
        fn outer() -> Result<(), AppError> {
            inner()?;
            Ok(())
        }
        assert_eq!(outer().unwrap_err(), AppError::Internal("boom".into()));
    }

    #[test]
    fn yt_dlp_failures_keep_their_class() {
        use crate::ytdlp_stream::StreamError as S;
        assert_eq!(
            AppError::from(S::Expired("403".into())).code(),
            "stream_expired"
        );
        assert_eq!(
            AppError::from(S::YtdlpOutdated("old".into())).code(),
            "tool_outdated"
        );
        assert_eq!(AppError::from(S::Timeout).code(), "timeout");
        assert_eq!(AppError::from(S::Network("dns".into())).code(), "network");
    }
}
