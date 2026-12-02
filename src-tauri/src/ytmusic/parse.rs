//! InnerTube response parsing helpers shared by the other ytmusic modules.
//!
//! Moved out of ytmusic.rs unchanged: pure move, no behaviour change.

use super::*;

impl YtMusicEngine {
    pub(super) fn extract_text_from_val(v: &Value) -> Option<String> {
        if let Some(s) = v.as_str() {
            if !s.trim().is_empty() {
                return Some(s.trim().to_string());
            }
        }
        if let Some(runs) = v.get("runs").and_then(|r| r.as_array()) {
            let mut full = String::new();
            for r in runs {
                if let Some(t) = r.get("text").and_then(|txt| txt.as_str()) {
                    full.push_str(t);
                }
            }
            if !full.trim().is_empty() {
                return Some(full.trim().to_string());
            }
        }
        if let Some(simple) = v.get("simpleText").and_then(|s| s.as_str()) {
            if !simple.trim().is_empty() {
                return Some(simple.trim().to_string());
            }
        }
        if let Some(t) = v
            .get("text")
            .and_then(|txt| Self::extract_text_from_val(txt))
        {
            if !t.trim().is_empty() {
                return Some(t);
            }
        }
        None
    }

    pub(super) fn extract_runs_index(v: &Value, index: usize) -> Option<String> {
        if let Some(runs) = v.get("runs").and_then(|r| r.as_array()) {
            if let Some(item) = runs.get(index) {
                if let Some(t) = item.get("text").and_then(|txt| txt.as_str()) {
                    let trimmed = t.trim();
                    if !trimmed.is_empty() && trimmed != "•" && trimmed != "&" && trimmed != "• "
                    {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
        Self::extract_text_from_val(v)
    }

    pub(super) fn parse_duration_to_sec(dur_str: &str) -> u32 {
        let parts: Vec<&str> = dur_str.split(':').map(|s| s.trim()).collect();
        if parts.len() == 2 {
            let m: u32 = parts[0].parse().unwrap_or(3);
            let s: u32 = parts[1].parse().unwrap_or(30);
            m * 60 + s
        } else if parts.len() == 3 {
            let h: u32 = parts[0].parse().unwrap_or(0);
            let m: u32 = parts[1].parse().unwrap_or(0);
            let s: u32 = parts[2].parse().unwrap_or(0);
            h * 3600 + m * 60 + s
        } else {
            210
        }
    }

    /// Parses human durations like "2 hr 54 min", "45 min", "30 sec".
    /// Falls back to `parse_duration_to_sec` for "mm:ss" style strings.
    pub(super) fn parse_human_duration_to_sec(text: &str) -> u32 {
        let lower = text.to_lowercase();
        let tokens: Vec<&str> = lower.split_whitespace().collect();
        let mut total: u32 = 0;
        let mut matched = false;
        let mut i = 0;
        while i < tokens.len() {
            if let Ok(num) = tokens[i].parse::<u32>() {
                if let Some(unit) = tokens.get(i + 1) {
                    let unit = unit.trim_end_matches(',');
                    if unit.starts_with("hr") || unit.starts_with("hour") {
                        total += num * 3600;
                        matched = true;
                        i += 2;
                        continue;
                    }
                    if unit.starts_with("min") {
                        total += num * 60;
                        matched = true;
                        i += 2;
                        continue;
                    }
                    if unit.starts_with("sec") {
                        total += num;
                        matched = true;
                        i += 2;
                        continue;
                    }
                }
            }
            i += 1;
        }
        if matched {
            total
        } else {
            Self::parse_duration_to_sec(text)
        }
    }

    /// Artist / album / plays from a YT Music subtitle ("•"-separated runs).
    ///
    /// Runs that link somewhere say what they are (`pageType` ARTIST / ALBUM),
    /// so those win over position: the old "first thing after the bullet is
    /// the album" rule turned "Song • Artist • Album" into artist="Song",
    /// album="Artist", and stored years and durations as album names.
    /// Rows with no links fall back to position, minus type labels and noise.
    pub fn extract_artist_and_album_runs(val: &Value) -> (String, Option<String>, Option<String>) {
        let Some(runs) = Self::subtitle_runs(val) else {
            return (String::new(), None, None);
        };

        // Split into bullet segments of (text, pageType) runs.
        let mut segments: Vec<Vec<(&str, Option<&str>)>> = vec![Vec::new()];
        for r in runs {
            let Some(txt) = r.get("text").and_then(|t| t.as_str()) else {
                continue;
            };
            if txt.trim() == "•" {
                segments.push(Vec::new());
                continue;
            }
            let page_type = r
                .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(|p| p.as_str());
            if let Some(seg) = segments.last_mut() {
                seg.push((txt, page_type));
            }
        }
        let seg_text = |seg: &Vec<(&str, Option<&str>)>| -> String {
            seg.iter()
                .map(|(t, _)| *t)
                .collect::<String>()
                .trim()
                .to_string()
        };
        let is_artist_page = |p: Option<&str>| {
            matches!(
                p,
                Some("MUSIC_PAGE_TYPE_ARTIST") | Some("MUSIC_PAGE_TYPE_USER_CHANNEL")
            )
        };

        let mut plays = None;
        for seg in &segments {
            let text = seg_text(seg);
            if Self::is_play_count(&text) {
                plays = Some(text);
            }
        }

        let has_links = segments
            .iter()
            .flatten()
            .any(|(_, p)| is_artist_page(*p) || *p == Some("MUSIC_PAGE_TYPE_ALBUM"));
        if has_links {
            let artist = segments
                .iter()
                .find(|seg| seg.iter().any(|(_, p)| is_artist_page(*p)))
                .map(seg_text)
                .unwrap_or_default();
            let album = segments
                .iter()
                .flatten()
                .find(|(_, p)| *p == Some("MUSIC_PAGE_TYPE_ALBUM"))
                .map(|(t, _)| t.trim().to_string())
                .filter(|t| !t.is_empty());
            return (artist, album, plays);
        }

        // No links: positional, skipping a leading type label.
        let mut texts: Vec<String> = segments
            .iter()
            .map(seg_text)
            .filter(|t| !t.is_empty())
            .collect();
        if texts.len() > 1 && Self::is_type_label(&texts[0]) {
            texts.remove(0);
        }
        let artist = texts.first().cloned().unwrap_or_default();
        let album = texts
            .get(1)
            .filter(|t| !Self::is_subtitle_noise(t))
            .cloned();
        (artist, album, plays)
    }

    /// Linked ids in a YT Music subtitle: every artist run that browses to an
    /// artist/channel page as (name, browseId), plus the album run's browseId.
    /// Companion to `extract_artist_and_album_runs`, which keeps only text.
    pub fn extract_link_ids(val: &Value) -> (Vec<(String, String)>, Option<String>) {
        let Some(runs) = Self::subtitle_runs(val) else {
            return (Vec::new(), None);
        };
        let mut artists: Vec<(String, String)> = Vec::new();
        let mut album_id = None;
        for r in runs {
            let Some(endpoint) = r.pointer("/navigationEndpoint/browseEndpoint") else {
                continue;
            };
            let Some(id) = endpoint.get("browseId").and_then(|v| v.as_str()) else {
                continue;
            };
            let page_type = endpoint
                .pointer("/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
                .and_then(|p| p.as_str());
            let name = r
                .get("text")
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            match page_type {
                Some("MUSIC_PAGE_TYPE_ARTIST") | Some("MUSIC_PAGE_TYPE_USER_CHANNEL") => {
                    if !name.is_empty() && !artists.iter().any(|(_, a)| a == id) {
                        artists.push((name, id.to_string()));
                    }
                }
                Some("MUSIC_PAGE_TYPE_ALBUM") if album_id.is_none() => {
                    album_id = Some(id.to_string());
                }
                _ => {}
            }
        }
        (artists, album_id)
    }

    /// Linked ids for a whole list row: every flex column after the title
    /// (artist column, album column) plus playlist-panel byline text.
    pub fn row_link_ids(row: &Value) -> (Vec<(String, String)>, Option<String>) {
        let mut artists: Vec<(String, String)> = Vec::new();
        let mut album = None;
        let mut take = |col: &Value| {
            let (a, al) = Self::extract_link_ids(col);
            for x in a {
                if !artists.iter().any(|(_, id)| *id == x.1) {
                    artists.push(x);
                }
            }
            if album.is_none() {
                album = al;
            }
        };
        if let Some(cols) = row.get("flexColumns").and_then(|c| c.as_array()) {
            for col in cols.iter().skip(1) {
                if let Some(c) = col.get("musicResponsiveListItemFlexColumnRenderer") {
                    take(c);
                }
            }
        }
        for key in ["longBylineText", "shortBylineText"] {
            if let Some(c) = row.get(key) {
                take(c);
            }
        }
        (artists, album)
    }

    /// `track` with the row's linked artist/album ids applied.
    pub fn with_row_ids(mut track: Track, row: &Value) -> Track {
        let (artists, album) = Self::row_link_ids(row);
        super::apply_link_ids(&mut track, &artists, album);
        track
    }

    fn subtitle_runs(val: &Value) -> Option<&Vec<Value>> {
        val.pointer("/runs")
            .or_else(|| val.pointer("/text/runs"))
            .and_then(|r| r.as_array())
    }

    fn is_play_count(text: &str) -> bool {
        let lc = text.to_lowercase();
        lc.contains("view")
            || lc.contains("play")
            || lc.contains("مشاهدة")
            || lc.contains("استماع")
            || lc.contains("تشغيل")
    }

    /// Result-type labels YT Music puts first in a subtitle.
    fn is_type_label(text: &str) -> bool {
        matches!(
            text.to_lowercase().as_str(),
            "song"
                | "video"
                | "single"
                | "ep"
                | "album"
                | "playlist"
                | "artist"
                | "أغنية"
                | "فيديو"
                | "أغنية منفردة"
                | "ألبوم"
                | "قائمة تشغيل"
        )
    }

    /// Text that sits where an album would but is not one.
    fn is_subtitle_noise(text: &str) -> bool {
        let t = text.trim();
        let is_year = t.len() == 4
            && t.chars().all(|c| c.is_ascii_digit())
            && (t.starts_with("19") || t.starts_with("20"));
        let is_clock = !t.is_empty()
            && t.split(':').count() >= 2
            && t.split(':')
                .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
        let lc = t.to_lowercase();
        let is_count = t.chars().next().is_some_and(|c| c.is_ascii_digit())
            && ["song", "track", "subscriber", "like", "episode"]
                .iter()
                .any(|w| lc.contains(w));
        is_year || is_clock || is_count || Self::is_play_count(t) || Self::is_type_label(t)
    }

    /// The old position-only reading, kept for podcast rows where the layout
    /// really is positional ("Podcast • Host", "Host • Show").
    pub fn extract_runs_positional(val: &Value) -> (String, Option<String>, Option<String>) {
        let mut artist_parts = Vec::new();
        let mut album_name = None;
        let mut plays = None;
        let mut passed_bullet = false;

        let runs_opt = val
            .pointer("/runs")
            .or_else(|| val.pointer("/text/runs"))
            .and_then(|r| r.as_array());

        if let Some(runs) = runs_opt {
            for r in runs {
                if let Some(txt) = r.get("text").and_then(|t| t.as_str()) {
                    let trimmed = txt.trim();
                    if trimmed == "•" {
                        passed_bullet = true;
                        continue;
                    }
                    if !passed_bullet {
                        artist_parts.push(txt);
                    } else {
                        let txt_lc = trimmed.to_lowercase();
                        if txt_lc.contains("view")
                            || txt_lc.contains("play")
                            || txt_lc.contains("مشاهدة")
                            || txt_lc.contains("استماع")
                            || txt_lc.contains("تشغيل")
                        {
                            plays = Some(trimmed.to_string());
                        } else if album_name.is_none() && !trimmed.is_empty() {
                            album_name = Some(trimmed.to_string());
                        }
                    }
                }
            }
        }

        let combined_artist = artist_parts.concat().trim().to_string();
        (combined_artist, album_name, plays)
    }

    /// Helper to upscale YouTube Music thumbnail URLs to high-res
    pub fn upscale_thumbnail(url: &str) -> String {
        let mut s = url.trim().to_string();
        if s.starts_with("//") {
            s = format!("https:{}", s);
        }
        // Compiled once: this runs for every search / browse row.
        static SIZE_WH_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"=w\d+-h\d+[^?&=]*").expect("valid thumbnail regex")
        });
        static SIZE_S_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"=s\d+[^?&=]*").expect("valid thumbnail regex")
        });
        if s.contains("=w") && s.contains("-h") {
            s = SIZE_WH_RE.replace(&s, "=w800-h800-l90-rj").to_string();
        } else if s.contains("=s") {
            s = SIZE_S_RE.replace(&s, "=s800-c").to_string();
        }
        s
    }

    /// Helper to extract highest-resolution thumbnail from JSON
    pub(super) fn extract_best_thumbnail(val: &Value) -> Option<String> {
        let thumbnails = val
            .get("thumbnails")
            .and_then(|t| t.as_array())
            .or_else(|| {
                val.pointer("/musicThumbnailRenderer/thumbnail/thumbnails")
                    .and_then(|t| t.as_array())
            })
            .or_else(|| {
                val.pointer("/thumbnail/thumbnails")
                    .and_then(|t| t.as_array())
            })?;

        let last = thumbnails.last()?;
        let url = last.get("url").and_then(|u| u.as_str())?;
        Some(Self::upscale_thumbnail(url))
    }

    pub(super) fn innertube_context() -> Value {
        // Sonora-port P5: dynamic hl/gl per country (was hardcoded en/US).
        // `crate::region` resolves override → SADDA_REGION → OS locale → en/US.
        crate::region::innertube_context()
    }

    pub(super) async fn innertube_post(
        client: &Client,
        endpoint: &str,
        body: &Value,
    ) -> Option<Value> {
        // Hard deadline: the shared client has no total timeout (full-file
        // downloads need none), so a stalled InnerTube connection would hang
        // artist/album/home pages forever. 25s bounds every browse/search.
        let fut = async {
            let url = format!(
            "https://music.youtube.com/youtubei/v1/{}?key=AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30",
            endpoint
        );
            let res = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .header("X-Goog-Api-Key", "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .json(body)
            .send()
            .await
            .ok()?;

            if !res.status().is_success() {
                return None;
            }

            res.json::<Value>().await.ok()
        };
        match tokio::time::timeout(std::time::Duration::from_secs(25), fut).await {
            Ok(v) => v,
            Err(_) => {
                log::warn!("[YTMusic] innertube '{}' timed out after 25s", endpoint);
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_durations_parse_to_seconds() {
        assert_eq!(YtMusicEngine::parse_duration_to_sec("3:45"), 225);
        assert_eq!(YtMusicEngine::parse_duration_to_sec("1:02:03"), 3723);
        // Anything that is not m:ss or h:mm:ss falls back to 3:30.
        assert_eq!(YtMusicEngine::parse_duration_to_sec("soon"), 210);
    }

    #[test]
    fn spoken_durations_parse_to_seconds() {
        assert_eq!(
            YtMusicEngine::parse_human_duration_to_sec("1 hr 5 min"),
            3900
        );
        assert_eq!(YtMusicEngine::parse_human_duration_to_sec("45 sec"), 45);
        // No unit words: it is a clock string after all.
        assert_eq!(YtMusicEngine::parse_human_duration_to_sec("2:10"), 130);
    }

    fn link(text: &str, page_type: &str) -> Value {
        serde_json::json!({
            "text": text,
            "navigationEndpoint": { "browseEndpoint": {
                "browseId": "X",
                "browseEndpointContextSupportedConfigs": {
                    "browseEndpointContextMusicConfig": { "pageType": page_type }
                }
            }}
        })
    }
    fn link_with_id(text: &str, page_type: &str, id: &str) -> Value {
        serde_json::json!({
            "text": text,
            "navigationEndpoint": { "browseEndpoint": {
                "browseId": id,
                "browseEndpointContextSupportedConfigs": {
                    "browseEndpointContextMusicConfig": { "pageType": page_type }
                }
            }}
        })
    }
    fn plain(text: &str) -> Value {
        serde_json::json!({ "text": text })
    }
    fn runs(r: Vec<Value>) -> Value {
        serde_json::json!({ "text": { "runs": r } })
    }
    const ARTIST: &str = "MUSIC_PAGE_TYPE_ARTIST";
    const ALBUM: &str = "MUSIC_PAGE_TYPE_ALBUM";

    #[test]
    fn unfiltered_search_row_uses_links_not_positions() {
        // "Song • Artist • Album • 3:42": the type label must not become the
        // artist, and the artist must not become the album.
        let v = runs(vec![
            plain("Song"),
            plain(" • "),
            link("Amr Diab", ARTIST),
            plain(" • "),
            link("Nour El Ein", ALBUM),
            plain(" • "),
            plain("4:12"),
        ]);
        let (artist, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(artist, "Amr Diab");
        assert_eq!(album.as_deref(), Some("Nour El Ein"));
    }

    #[test]
    fn linked_ids_are_kept_per_artist_and_album() {
        let col = runs(vec![
            link_with_id("Calvin Harris", "MUSIC_PAGE_TYPE_ARTIST", "UCaaa"),
            plain(" & "),
            link_with_id("Dua Lipa", "MUSIC_PAGE_TYPE_ARTIST", "UCbbb"),
            plain(" • "),
            link_with_id("One Kiss", "MUSIC_PAGE_TYPE_ALBUM", "MPREb_x"),
        ]);
        let (artists, album) = YtMusicEngine::extract_link_ids(&col);
        assert_eq!(
            artists,
            vec![
                ("Calvin Harris".to_string(), "UCaaa".to_string()),
                ("Dua Lipa".to_string(), "UCbbb".to_string())
            ]
        );
        assert_eq!(album.as_deref(), Some("MPREb_x"));
    }

    #[test]
    fn several_linked_artists_keep_their_separators() {
        let v = runs(vec![
            link("A", ARTIST),
            plain(" & "),
            link("B", ARTIST),
            plain(" • "),
            link("LP", ALBUM),
        ]);
        let (artist, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(artist, "A & B");
        assert_eq!(album.as_deref(), Some("LP"));
    }

    #[test]
    fn linked_row_without_album_link_has_no_album() {
        let v = runs(vec![link("Artist", ARTIST), plain(" • "), plain("3:42")]);
        let (artist, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(artist, "Artist");
        assert_eq!(album, None);
    }

    #[test]
    fn plain_rows_never_take_a_year_or_duration_as_album() {
        for noise in ["2019", "3:42", "12 songs"] {
            let v = runs(vec![plain("Fairuz"), plain(" • "), plain(noise)]);
            let (artist, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
            assert_eq!(artist, "Fairuz");
            assert_eq!(album, None, "noise {noise:?} became the album");
        }
    }

    #[test]
    fn plain_rows_still_report_plays_and_a_real_album() {
        let v = runs(vec![plain("Fairuz"), plain(" • "), plain("1.2M plays")]);
        let (_, album, plays) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(album, None);
        assert_eq!(plays.as_deref(), Some("1.2M plays"));

        let v = runs(vec![plain("Fairuz"), plain(" • "), plain("Some Album")]);
        let (_, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(album.as_deref(), Some("Some Album"));
    }

    #[test]
    fn a_leading_type_label_is_not_the_artist() {
        let v = runs(vec![plain("Single"), plain(" • "), plain("Fairuz")]);
        let (artist, album, _) = YtMusicEngine::extract_artist_and_album_runs(&v);
        assert_eq!(artist, "Fairuz");
        assert_eq!(album, None);
    }

    #[test]
    fn thumbnails_are_upscaled_and_made_absolute() {
        assert_eq!(
            YtMusicEngine::upscale_thumbnail("//lh3.googleusercontent.com/abc=w60-h60-l90-rj"),
            "https://lh3.googleusercontent.com/abc=w800-h800-l90-rj"
        );
        assert_eq!(
            YtMusicEngine::upscale_thumbnail("https://lh3.googleusercontent.com/abc=s90-c"),
            "https://lh3.googleusercontent.com/abc=s800-c"
        );
        assert_eq!(
            YtMusicEngine::upscale_thumbnail("https://i.ytimg.com/vi/x/hqdefault.jpg"),
            "https://i.ytimg.com/vi/x/hqdefault.jpg"
        );
    }
}
