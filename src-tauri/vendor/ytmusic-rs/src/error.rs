use thiserror::Error;

/// Errors raised by ytmusicapi
#[derive(Debug, Error)]
pub enum Error {
    /// User error - invalid arguments or missing authentication
    #[error("user error: {0}")]
    UserError(String),

    /// The YouTube Music server returned an error response
    #[error("server error: {0}")]
    ServerError(String),

    /// YouTube Music gated the request behind a dialog (e.g. rate limiting / restrictions)
    #[error(
        "gated request: YouTube Music did not perform this request and asked for interaction with \
         its '{0}' dialog. The account may be temporarily restricted from this action."
    )]
    GatedError(String),

    /// Failed to navigate into a response structure (missing key/index)
    #[error("navigation error: {0}")]
    Navigation(String),

    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("invalid header value: {0}")]
    InvalidHeader(#[from] reqwest::header::InvalidHeaderValue),

}

pub type Result<T> = std::result::Result<T, Error>;
