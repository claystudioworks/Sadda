//! Helpers mirroring `ytmusicapi/helpers.py`.

use crate::constants::{USER_AGENT, YTM_DOMAIN};
use crate::error::Result;
use crate::navigation::{nav_opt, Seg};
use crate::types::{Json, JsonDict};
use serde_json::json;
use sha1::{Digest, Sha1};

/// Build the default request headers (unauthenticated).
pub fn initialize_headers() -> Vec<(String, String)> {
    vec![
        ("user-agent".into(), USER_AGENT.into()),
        ("accept".into(), "*/*".into()),
        ("accept-encoding".into(), "gzip, deflate".into()),
        ("content-type".into(), "application/json".into()),
        ("content-encoding".into(), "gzip".into()),
        ("origin".into(), YTM_DOMAIN.into()),
    ]
}

/// Build the InnerTube client context.
pub fn initialize_context() -> JsonDict {
    let date = chrono::Utc::now().format("%Y%m%d");
    json!({
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": format!("1.{date}.01.00"),
            },
            "user": {},
        }
    })
    .as_object()
    .cloned()
    .unwrap()
}

/// Extract the SAPISID cookie value from a raw cookie header string.
pub fn sapisid_from_cookie(raw_cookie: &str) -> Result<String> {
    let cleaned = raw_cookie.replace('"', "");
    for pair in cleaned.split(';') {
        let pair = pair.trim();
        if let Some((name, value)) = pair.split_once('=') {
            if name.trim() == "__Secure-3PAPISID" {
                return Ok(value.to_string());
            }
        }
    }
    Err(crate::error::Error::UserError(
        "Your cookie is missing the required value __Secure-3PAPISID".into(),
    ))
}

/// Returns SAPISIDHASH value based on headers and current time.
///
/// SAPISID Hash reverse engineered by <https://stackoverflow.com/a/32065323/5726546>
///
/// :param auth: SAPISID and Origin value from headers concatenated with space
pub fn get_authorization(auth: &str) -> String {
    let unix_timestamp = chrono::Utc::now().timestamp().to_string();
    let mut hasher = Sha1::new();
    hasher.update(format!("{unix_timestamp} {auth}").as_bytes());
    let digest = hasher.finalize();
    format!("SAPISIDHASH {unix_timestamp}_{}", hex::encode(digest))
}

/// Attempts to cast a localized number-ish string to an integer by stripping
/// everything that is not a digit.
pub fn to_int(s: &str) -> Option<i64> {
    // NFKD normalization is approximated by filtering out non-digits
    let digits: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<i64>().ok()
    }
}

/// Sum of all track `duration_seconds` in a playlist/album dict.
pub fn sum_total_duration(item: &Json) -> u64 {
    item.get("tracks")
        .and_then(|t| t.as_array())
        .map(|tracks| {
            tracks
                .iter()
                .filter_map(|t| t.get("duration_seconds"))
                .filter_map(|d| d.as_u64())
                .sum()
        })
        .unwrap_or(0)
}

/// A text run with an optional hyperlink.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TextRun {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// Parse description runs into `(plain_text, runs)` - mirrors `parse_description_runs`.
pub fn parse_description_runs(description_runs_list: Option<&Json>) -> (String, Vec<TextRun>) {
    let mut description = String::new();
    let mut runs = Vec::new();
    let Some(list) = description_runs_list.and_then(|v| v.as_array()) else {
        return (description, runs);
    };
    for run in list {
        let text = run.get("text").and_then(|t| t.as_str()).unwrap_or_default();
        description.push_str(text);

        // hashtag runs carry a searchEndpoint instead of a urlEndpoint - plain text
        let link = nav_opt(
            run,
            &[Seg::K("navigationEndpoint"), Seg::K("urlEndpoint"), Seg::K("url")],
        )
        .and_then(|v| v.as_str());
        runs.push(TextRun {
            text: text.to_string(),
            url: link.map(str::to_string),
        });
    }
    (description, runs)
}

/// Number of days since January 1, 1970. Used for the signature timestamp.
pub fn get_datestamp() -> i64 {
    chrono::Utc::now().timestamp().div_euclid(86_400)
}
