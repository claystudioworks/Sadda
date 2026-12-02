//! Search example: search YouTube Music and print the results.
use ytmusicapi::{SearchFilter, YTMusic};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let yt = YTMusic::new()?;
    let results = yt
        .search("Oasis Wonderwall", Some(SearchFilter::Songs), None, 10, false)
        .await?;
    println!("{}", serde_json::to_string_pretty(&results)?);
    Ok(())
}
