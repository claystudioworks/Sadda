//! Artist run parsing - mirrors `ytmusicapi/parsers/artists.py`.

use crate::navigation::{nav_opt, NAVIGATION_BROWSE_ID};
use crate::types::{JsonDict, JsonList};
use serde_json::{json, Value};

/// Returns artist names and IDs. Skips every other run to avoid separators.
pub fn parse_artists_runs(runs: &[Value]) -> JsonList {
    let mut artists = Vec::new();
    let count = runs.len() / 2 + 1;
    for j in 0..count {
        let Some(run) = runs.get(j * 2) else { break };
        let name = run
            .get("text")
            .and_then(|t| t.as_str())
            .unwrap_or_default()
            .to_string();
        let id = nav_opt(run, NAVIGATION_BROWSE_ID)
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let mut artist = JsonDict::new();
        artist.insert("name".into(), json!(name));
        artist.insert("id".into(), id.map(|i| json!(i)).unwrap_or(Value::Null));
        artists.push(json!(artist));
    }
    artists
}
