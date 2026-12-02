//! Debug: dump the raw flexColumns of the first song search result.
use ytmusicapi::YTMusic;
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let yt = YTMusic::new()?;
    let body = json!({
        "query": "Oasis Wonderwall",
        "params": "EgWKAQIIAWoMEA4QChADEAQQCRAF"
    }).as_object().cloned().unwrap(); // songs filter
    let resp = yt.debug_send_request("search", body).await?;

    // first musicShelfRenderer -> first MRLIR
    let shelves = resp.pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
        .and_then(|c| c.as_array()).cloned().unwrap_or_default();
    for shelf in &shelves {
        if let Some(msr) = shelf.get("musicShelfRenderer") {
            let first = msr.pointer("/contents/0/musicResponsiveListItemRenderer").unwrap();
            println!("{}", serde_json::to_string_pretty(first)?);
            break;
        }
    }
    Ok(())
}
