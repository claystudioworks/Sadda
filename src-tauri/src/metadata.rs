use crate::models::{LyricLine, LyricsResult, Track};
use log::{debug, warn};
use reqwest::Client;
use serde::Deserialize;

/// LRC line timestamp `[mm:ss.xx]`, shared by every LRC parser (compiled once).
pub(crate) static LRC_STAMP_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"\[(\d{1,2}):(\d{2})(?:\.(\d{2,3}))?\]").expect("valid LRC regex")
});

/// Genius API token from the user's settings (`genius_access_token`) or the
/// `GENIUS_ACCESS_TOKEN` env var. Never compiled in; without it, Genius
/// lyrics fall back to page-URL guessing.
static GENIUS_TOKEN: std::sync::RwLock<Option<String>> = std::sync::RwLock::new(None);

pub fn set_genius_token(token: Option<String>) {
    if let Ok(mut slot) = GENIUS_TOKEN.write() {
        *slot = token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
    }
}

fn genius_token() -> String {
    GENIUS_TOKEN
        .read()
        .ok()
        .and_then(|g| g.clone())
        .or_else(|| std::env::var("GENIUS_ACCESS_TOKEN").ok())
        .unwrap_or_default()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ITunesResultItem {
    pub track_id: u64,
    pub track_name: String,
    pub artist_name: String,
    pub collection_name: Option<String>,
    pub artwork_url100: Option<String>,
    pub track_time_millis: Option<u64>,
    pub preview_url: Option<String>,
    pub release_date: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ITunesResponse {
    pub results: Option<Vec<ITunesResultItem>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibResponse {
    pub plain_lyrics: Option<String>,
    pub synced_lyrics: Option<String>,
    /// Word-timed LyricsCrafter payload (Sonora `lrclib/filed` parity):
    /// `lines:` YAML with `start_ms`/`end_ms`/`words` — preferred over the
    /// synced LRC whenever it parses.
    #[serde(default)]
    pub lyricsfile: Option<String>,
    #[serde(default)]
    pub instrumental: bool,
    #[serde(default)]
    pub track_name: Option<String>,
    #[serde(default)]
    pub artist_name: Option<String>,
    #[serde(default)]
    pub album_name: Option<String>,
    #[serde(default)]
    pub duration: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct GeniusSearchHitResult {
    pub url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeniusSearchHit {
    pub result: Option<GeniusSearchHitResult>,
}

#[derive(Debug, Deserialize)]
struct GeniusSearchResponseData {
    pub hits: Option<Vec<GeniusSearchHit>>,
}

#[derive(Debug, Deserialize)]
struct GeniusSearchResponse {
    pub response: Option<GeniusSearchResponseData>,
}

pub struct MetadataService;

impl MetadataService {
    pub async fn search_itunes(client: &Client, query: &str) -> Vec<Track> {
        let url = format!(
            "https://itunes.apple.com/search?term={}&media=music&entity=song&limit=25",
            urlencoding::encode(query)
        );

        let mut tracks = Vec::new();
        if let Ok(res) = client.get(&url).send().await {
            if let Ok(data) = res.json::<ITunesResponse>().await {
                if let Some(items) = data.results {
                    for item in items {
                        let duration_sec = item.track_time_millis.unwrap_or(210000) / 1000;
                        let mins = duration_sec / 60;
                        let secs = duration_sec % 60;
                        let duration_str = format!("{}:{:02}", mins, secs);

                        let cover = item
                            .artwork_url100
                            .map(|u| u.replace("100x100bb", "600x600bb"));

                        tracks.push(Track {
                            id: Some(item.track_id.to_string()),
                            t: item.track_name,
                            a: item.artist_name,
                            d: duration_str,
                            album: item.collection_name,
                            duration_sec: Some(duration_sec as u32),
                            cover_url: cover,
                            audio_url: item.preview_url,
                            date_added: item.release_date,
                            ..Default::default()
                        });
                    }
                }
            }
        } else {
            warn!("[Metadata] iTunes search request failed for '{}'", query);
        }
        debug!(
            "[Metadata] iTunes search '{}' -> {} tracks",
            query,
            tracks.len()
        );
        tracks
    }

    fn to_genius_slug(s: &str) -> String {
        let mut res = String::new();
        let mut prev_is_dash = false;
        for c in s.chars() {
            if c.is_alphanumeric() {
                res.push(c);
                prev_is_dash = false;
            } else if !prev_is_dash {
                res.push('-');
                prev_is_dash = true;
            }
        }
        res.trim_matches('-').to_string()
    }

    pub async fn fetch_genius_lyrics(client: &Client, title: &str, artist: &str) -> Option<String> {
        // Clean title & artist of noisy tags
        let clean_title = title
            .replace("yt_", "")
            .replace("(Official Audio)", "")
            .replace("(Official Video)", "")
            .replace("(Official Music Video)", "")
            .replace("(Lyrics)", "")
            .replace("[HD]", "")
            .replace("[HQ]", "")
            .trim()
            .to_string();

        let clean_artist = artist.replace(" - Topic", "").trim().to_string();
        let query = format!("{} {}", clean_artist, clean_title);

        debug!("[Metadata] Searching Genius for '{}'", query);

        let mut candidate_urls: Vec<String> = Vec::new();

        // 1. Direct Canonical URL Probes (Fastest, 0 API key required)
        let artist_slug = Self::to_genius_slug(&clean_artist);
        let title_slug = Self::to_genius_slug(&clean_title);
        if !artist_slug.is_empty() && !title_slug.is_empty() {
            candidate_urls.push(format!(
                "https://genius.com/{}-{}-lyrics",
                artist_slug, title_slug
            ));

            // If artist starts with "The-", also try without "The-"
            if let Some(stripped_artist) = artist_slug.strip_prefix("The-") {
                candidate_urls.push(format!(
                    "https://genius.com/{}-{}-lyrics",
                    stripped_artist, title_slug
                ));
            }
        }

        // 2. Try API search with Bearer Token (if the user configured one)
        let genius_token = genius_token();

        if !genius_token.is_empty() {
            let search_url = format!(
                "https://api.genius.com/search?q={}",
                urlencoding::encode(&query)
            );

            if let Ok(res) = client
                .get(&search_url)
                .header("Authorization", format!("Bearer {}", genius_token))
                .send()
                .await
            {
                if let Ok(data) = res.json::<GeniusSearchResponse>().await {
                    if let Some(hits) = data.response.and_then(|r| r.hits) {
                        for hit in hits {
                            if let Some(url) = hit.result.as_ref().and_then(|r| r.url.clone()) {
                                if !candidate_urls.contains(&url) {
                                    candidate_urls.push(url);
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Public Web Search Fallback (tokenless multi search)
        let web_search_url = format!(
            "https://genius.com/api/search/multi?q={}",
            urlencoding::encode(&query)
        );
        if let Ok(res) = client
            .get(&web_search_url)
            .header(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            )
            .header("Accept", "application/json, text/plain, */*")
            .header("Referer", "https://genius.com/")
            .send()
            .await
        {
            if let Ok(json) = res.json::<serde_json::Value>().await {
                if let Some(sections) = json.get("response").and_then(|r| r.get("sections")).and_then(|s| s.as_array()) {
                    for sec in sections {
                        if let Some(hits) = sec.get("hits").and_then(|h| h.as_array()) {
                            for hit in hits {
                                if let Some(url) = hit.get("result").and_then(|r| r.get("url")).and_then(|u| u.as_str()) {
                                    if url.contains("-lyrics") && !candidate_urls.contains(&url.to_string()) {
                                        candidate_urls.push(url.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Attempt scraping candidate URLs in order
        for song_url in candidate_urls {
            debug!("[Metadata] Probing Genius song URL: {}", song_url);

            let page_res = match client
                .get(&song_url)
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                )
                .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r,
                _ => continue,
            };

            let html = match page_res.text().await {
                Ok(h) => h,
                Err(_) => continue,
            };

            if let Some(lyrics) = Self::extract_genius_lyrics_from_html(&html) {
                debug!(
                    "[Metadata] Genius lyrics successfully extracted from {}",
                    song_url
                );
                return Some(lyrics);
            }
        }

        None
    }

    fn extract_genius_lyrics_from_html(html: &str) -> Option<String> {
        // 1. Try extracting from JSON / __PRELOADED_STATE__ (contains 100% full, untruncated lyrics body)
        if let Some(pos) = html.find(r#""lyricsData""#) {
            let sub = &html[pos..];
            if let Some(html_key_pos) = sub.find(r#""html":""#) {
                let html_val_start = html_key_pos + r#""html":""#.len();
                let html_sub = &sub[html_val_start..];

                // Find closing unescaped quote
                let mut end_pos = 0;
                let bytes = html_sub.as_bytes();
                let mut is_escaped = false;
                while end_pos < bytes.len() {
                    if is_escaped {
                        is_escaped = false;
                    } else if bytes[end_pos] == b'\\' {
                        is_escaped = true;
                    } else if bytes[end_pos] == b'"' {
                        break;
                    }
                    end_pos += 1;
                }

                if end_pos > 0 && end_pos < html_sub.len() {
                    let raw_html = &html_sub[..end_pos];
                    let unescaped = raw_html
                        .replace(r#"\n"#, "\n")
                        .replace(r#"\""#, "\"")
                        .replace(r#"\/"#, "/")
                        .replace(r#"\'"#, "'");

                    let tag_re = regex::Regex::new(r#"<[^>]+>"#).ok();
                    let br_re = regex::Regex::new(r#"(?i)<br\s*/?>"#).ok();
                    let p_end_re = regex::Regex::new(r#"(?i)</p>|</div>"#).ok();

                    let mut text = unescaped;
                    if let Some(p) = p_end_re {
                        text = p.replace_all(&text, "\n\n").to_string();
                    }
                    if let Some(b) = br_re {
                        text = b.replace_all(&text, "\n").to_string();
                    }
                    if let Some(t) = tag_re {
                        text = t.replace_all(&text, "").to_string();
                    }

                    let decoded = text
                        .replace("&amp;", "&")
                        .replace("&#x27;", "'")
                        .replace("&#039;", "'")
                        .replace("&quot;", "\"")
                        .replace("&lt;", "<")
                        .replace("&gt;", ">")
                        .replace("&nbsp;", " ")
                        .replace("&#8212;", "—")
                        .replace("&#8217;", "’")
                        .replace("&#8220;", "“")
                        .replace("&#8221;", "”");

                    let clean_lines: Vec<&str> = decoded
                        .lines()
                        .map(|l| l.trim())
                        .filter(|l| !(l.contains("Contributors") && l.contains("Translations")))
                        .collect();

                    let final_lyrics = clean_lines.join("\n").trim().to_string();
                    if !final_lyrics.is_empty() {
                        return Some(final_lyrics);
                    }
                }
            }
        }

        // 2. Tag-balanced DOM Scanner Fallback (handles nested divs safely)
        let marker = "data-lyrics-container=\"true\"";
        let mut sections = Vec::new();
        let mut search_idx = 0;

        let tag_re = regex::Regex::new(r#"<[^>]+>"#).ok();
        let br_re = regex::Regex::new(r#"(?i)<br\s*/?>"#).ok();

        while let Some(pos) = html[search_idx..].find(marker) {
            let container_start = search_idx + pos;
            if let Some(tag_end_rel) = html[container_start..].find('>') {
                let content_start = container_start + tag_end_rel + 1;
                let mut depth = 1;
                let mut curr = content_start;
                let bytes = html.as_bytes();

                while curr < html.len() && depth > 0 {
                    if !html.is_char_boundary(curr) {
                        curr += 1;
                        continue;
                    }
                    if html[curr..].starts_with("<div")
                        && (curr + 4 >= html.len()
                            || bytes[curr + 4] == b' '
                            || bytes[curr + 4] == b'>')
                    {
                        depth += 1;
                        curr += 4;
                    } else if html[curr..].starts_with("</div>") {
                        depth -= 1;
                        if depth == 0 {
                            let section_raw = &html[content_start..curr];

                            let mut clean_section = section_raw.to_string();
                            if let Some(ex_start) =
                                clean_section.find("data-exclude-from-selection=\"true\"")
                            {
                                if let Some(tag_close) = clean_section[..ex_start].rfind('<') {
                                    if let Some(ex_end) = clean_section[ex_start..].find("</div>") {
                                        let end_idx = ex_start + ex_end + 6;
                                        clean_section
                                            .drain(tag_close..end_idx.min(clean_section.len()));
                                    }
                                }
                            }

                            if let Some(b) = &br_re {
                                clean_section = b.replace_all(&clean_section, "\n").to_string();
                            }
                            if let Some(t) = &tag_re {
                                clean_section = t.replace_all(&clean_section, "").to_string();
                            }

                            let decoded = clean_section
                                .replace("&amp;", "&")
                                .replace("&#x27;", "'")
                                .replace("&#039;", "'")
                                .replace("&quot;", "\"")
                                .replace("&lt;", "<")
                                .replace("&gt;", ">")
                                .replace("&nbsp;", " ")
                                .replace("&#8212;", "—")
                                .replace("&#8217;", "’")
                                .replace("&#8220;", "“")
                                .replace("&#8221;", "”");

                            let trimmed = decoded.trim().to_string();
                            if !trimmed.is_empty() {
                                sections.push(trimmed);
                            }
                            break;
                        }
                        curr += 6;
                    } else {
                        curr += 1;
                    }
                }
                search_idx = curr.max(content_start);
            } else {
                break;
            }
        }

        if !sections.is_empty() {
            let full_text = sections.join("\n\n");
            let clean_lines: Vec<&str> = full_text
                .lines()
                .map(|l| l.trim())
                .filter(|l| {
                    !(l.contains("Contributors")
                        || (l.contains("Lyrics")
                            && (l.starts_with("How to Format") || l.ends_with("Lyrics"))))
                })
                .collect();

            let final_lyrics = clean_lines.join("\n").trim().to_string();
            if !final_lyrics.is_empty() {
                return Some(final_lyrics);
            }
        }

        None
    }

    pub async fn fetch_lyrics(
        client: &Client,
        title: &str,
        artist: &str,
        duration_sec: Option<u32>,
        video_id: Option<&str>,
    ) -> LyricsResult {
        let clean_title = title.replace("yt_", "");
        let clean_artist = artist.replace(" - Topic", "");

        // Word-timed karaoke first (NetEase yrc / Kugou krc, Sonora ports).
        // Falls through to the line-synced chain when nothing worded matches.
        if let Some(hit) =
            crate::lyrics_extra::fetch_word_timed(client, &clean_title, &clean_artist, duration_sec)
                .await
        {
            return hit;
        }

        let mut url = format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}",
            urlencoding::encode(&clean_title),
            urlencoding::encode(&clean_artist)
        );
        if let Some(dur) = duration_sec {
            url.push_str(&format!("&duration={}", dur));
        }

        if let Ok(res) = client.get(&url).send().await {
            if let Ok(data) = res.json::<LrcLibResponse>().await {
                if let Some(result) = Self::lrclib_hit(data, duration_sec) {
                    return result;
                }
            }
        } else {
            warn!(
                "[Metadata] lrclib direct lookup failed for '{}' by '{}'",
                clean_title, clean_artist
            );
        }

        // Search fallback — rank candidates the Sonora way (weighted
        // title/artist/duration score, medium trust for lrclib) instead of
        // blindly taking the first hit.
        let search_url = format!(
            "https://lrclib.net/api/search?q={}",
            urlencoding::encode(&format!("{} {}", clean_artist, clean_title))
        );
        debug!("[Metadata] lrclib direct miss, trying search fallback");
        if let Ok(res) = client.get(&search_url).send().await {
            if let Ok(items) = res.json::<Vec<LrcLibResponse>>().await {
                let mut scored: Vec<(i64, LrcLibResponse)> = items
                    .into_iter()
                    .filter_map(|item| {
                        // No candidate duration means no duration gate
                        // (Sonora `matched`: `is_none_or`).
                        let candidate_secs =
                            item.duration.filter(|secs| secs.is_finite() && *secs > 0.0);
                        let wanted = match candidate_secs {
                            Some(_) => duration_sec,
                            None => None,
                        };
                        crate::lyrics_extra::score_candidate(
                            item.track_name.as_deref().unwrap_or(""),
                            item.artist_name.as_deref().unwrap_or(""),
                            item.album_name.as_deref().filter(|name| !name.is_empty()),
                            candidate_secs
                                .map(|secs| (secs * 1000.0).round() as u64)
                                .unwrap_or(0),
                            &clean_title,
                            &clean_artist,
                            None,
                            wanted,
                            crate::lyrics_extra::TRUST_MEDIUM,
                        )
                        .map(|score| (score, item))
                    })
                    .collect();
                scored.sort_by(|a, b| b.0.cmp(&a.0));
                if let Some((_, winner)) = scored.into_iter().next() {
                    if let Some(result) = Self::lrclib_hit(winner, duration_sec) {
                        return result;
                    }
                }
            }
        } else {
            warn!("[Metadata] lrclib search failed for '{}'", clean_title);
        }

        // Fallback: YouTube Music InnerTube Official Lyrics
        let mut yt_id = video_id.map(|s| s.to_string());
        if yt_id.is_none() {
            if let Some(yt_results) = crate::ytmusic::YtMusicEngine::search_youtube_music(
                client,
                &clean_title,
                &clean_artist,
                None,
            )
            .await
            {
                if let Some(top) = yt_results.first() {
                    yt_id = Some(top.video_id.clone());
                }
            }
        }

        if let Some(ref vid) = yt_id {
            if let Some(yt_lyrics) =
                crate::ytmusic::YtMusicEngine::fetch_youtube_lyrics(client, vid).await
            {
                if !yt_lyrics.trim().is_empty() {
                    return LyricsResult {
                        plain_lyrics: Some(yt_lyrics),
                        synced_lyrics: None,
                        source: "youtube".to_string(),
                        instrumental: false,
                        writers: Vec::new(),
                    };
                }
            }
        }

        // Fallback: Genius API & Scraper
        if let Some(genius_lyrics) =
            Self::fetch_genius_lyrics(client, &clean_title, &clean_artist).await
        {
            return LyricsResult {
                plain_lyrics: Some(genius_lyrics),
                synced_lyrics: None,
                source: "genius".to_string(),
                instrumental: false,
                writers: Vec::new(),
            };
        }

        LyricsResult {
            plain_lyrics: None,
            synced_lyrics: None,
            source: String::new(),
            instrumental: false,
            writers: Vec::new(),
        }
    }

    /// One lrclib payload → `LyricsResult`. Word-timed `lyricsfile` beats
    /// the synced LRC (Sonora `lrclib::hit`: `lyricsfile` → `synced` →
    /// `plain`); lyrics always beat a bare `instrumental` flag, which
    /// otherwise becomes the “♪ Instrumental ♪” placeholder. The wanted
    /// duration re-gates the hit (`score_candidate` `SCORE_OK` window) when
    /// it is known — the `/api/get` server match is validated client-side too.
    fn lrclib_hit(data: LrcLibResponse, duration_sec: Option<u32>) -> Option<LyricsResult> {
        // Re-gate the hit when the wanted duration is known (`score_candidate`
        // `SCORE_OK` window) — the `/api/get` server match is validated
        // client-side too (Sonora `matched`).
        if let Some(target) = duration_sec.filter(|t| *t > 0) {
            let drift = data
                .duration
                .filter(|secs| secs.is_finite() && *secs > 0.0)
                .map(|secs| (secs as i64 - target as i64).unsigned_abs())
                .unwrap_or(0);
            if drift > crate::lyrics_extra::SCORE_OK {
                return None;
            }
        }
        let worded = data
            .lyricsfile
            .as_deref()
            .and_then(crate::lyrics_extra::parse_lyricsfile);
        let synced = data
            .synced_lyrics
            .as_deref()
            .map(Self::parse_lrc)
            .filter(|lines| !lines.is_empty());
        if let Some(lines) = worded.or(synced) {
            return Some(LyricsResult {
                plain_lyrics: None,
                synced_lyrics: Some(lines),
                source: "lrclib".to_string(),
                instrumental: data.instrumental,
                writers: Vec::new(),
            });
        }
        let plain = data
            .plain_lyrics
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned);
        if let Some(plain) = plain {
            return Some(LyricsResult {
                plain_lyrics: Some(plain),
                synced_lyrics: None,
                source: "lrclib".to_string(),
                instrumental: data.instrumental,
                writers: Vec::new(),
            });
        }
        if data.instrumental {
            return Some(crate::lyrics_extra::instrumental("lrclib"));
        }
        None
    }

    /// `[offset:+500]` / `[offset:-250]` global timing tag (Sonora
    /// `lrc.rs::offset_of`): a lone tag line adjusting every timestamp.
    fn lrc_offset(line: &str) -> Option<i64> {
        let rest = line.trim().strip_prefix('[')?;
        let (tag, tail) = rest.split_once(']')?;
        if !tail.trim().is_empty() {
            return None;
        }
        let (name, value) = tag.split_once(':')?;
        if !name.trim().eq_ignore_ascii_case("offset") {
            return None;
        }
        value.trim().parse().ok()
    }

    /// `mm:ss.xx` / `mm:ss.xxx` → seconds; 2-digit fractions are hundredths.
    fn stamp_seconds(minutes: &str, seconds: &str, millis: Option<&str>) -> f64 {
        let mins: f64 = minutes.parse().unwrap_or(0.0);
        let secs: f64 = seconds.parse().unwrap_or(0.0);
        let frac: f64 = match millis {
            Some(ms) if ms.len() == 2 => ms.parse::<f64>().unwrap_or(0.0) / 100.0,
            Some(ms) => ms.parse::<f64>().unwrap_or(0.0) / 1000.0,
            None => 0.0,
        };
        mins * 60.0 + secs + frac
    }

    /// Splits parenthetical background lanes off a lyric line — Sonora
    /// `separate_background` / TTML `x-bg` parity for line-synced LRC:
    /// fullwidth “（…）” anywhere, ASCII “(…)” when whitespace/edge-delimited.
    /// Section labels (`verse`/`chorus`/…/`和声`) stay in the main text, and
    /// a line that is *only* a parenthetical yields an empty main with the
    /// lane as secondary, so `parse_lrc` can attach it to the previous line
    /// (Sonora `a_standalone_parenthetical_line_attaches…`).
    fn split_background(text: &str) -> (String, Option<String>) {
        let chars: Vec<char> = text.chars().collect();
        let mut main = String::with_capacity(text.len());
        let mut lanes: Vec<String> = Vec::new();
        let mut i = 0;
        while i < chars.len() {
            let open = chars[i];
            let fullwidth = open == '（';
            let close = if fullwidth { '）' } else { ')' };
            if open == '(' || fullwidth {
                let mut depth = 1usize;
                let mut j = i + 1;
                while j < chars.len() && depth > 0 {
                    if chars[j] == open {
                        depth += 1;
                    } else if chars[j] == close {
                        depth -= 1;
                    }
                    j += 1;
                }
                if depth == 0 {
                    let inner: String = chars[i + 1..j - 1].iter().collect();
                    let inner = inner.trim();
                    let spaced = !fullwidth
                        && (i == 0 || chars[i - 1].is_whitespace())
                        && (j == chars.len() || chars[j].is_whitespace());
                    if !inner.is_empty()
                        && inner.chars().count() <= 32
                        && !Self::bg_label(inner)
                        && (fullwidth || spaced)
                    {
                        lanes.push(format!("({inner})"));
                        i = j;
                        continue;
                    }
                }
            }
            main.push(open);
            i += 1;
        }
        let secondary = match lanes.is_empty() {
            true => None,
            false => Some(lanes.join(" ")),
        };
        (main.trim().to_string(), secondary)
    }

    fn bg_label(inner: &str) -> bool {
        let folded: String = inner
            .trim()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect();
        const SECTIONS: &[&str] = &[
            "intro",
            "verse",
            "prechorus",
            "chorus",
            "refrain",
            "hook",
            "bridge",
            "breakdown",
            "solo",
            "instrumental",
            "outro",
        ];
        matches!(
            folded.as_str(),
            "feat"
                | "x2"
                | "x3"
                | "x4"
                | "和声"
                | "伴唱"
                | "合唱"
                | "副歌"
                | "前奏"
                | "间奏"
                | "尾奏"
                | "独白"
                | "旁白"
                | "对白"
        ) || folded.starts_with("feat")
            || SECTIONS.iter().any(|label| folded.starts_with(label))
    }

    /// Sonora `lrc.rs::parse` parity (line-synced subset): `[offset:±ms]`
    /// tags, multiple stamps per line, background “（…）/(…)” extraction,
    /// consecutive-duplicate collapse, and each line's `end` closed at the
    /// next timed line — empty timed rows still close the previous line's
    /// highlight window (Sonora `an_empty_timed_line_preserves_…`), they
    /// just don't render.
    pub(crate) fn parse_lrc(lrc_text: &str) -> Vec<LyricLine> {
        let re = &*LRC_STAMP_RE;
        let mut offset_ms: i64 = 0;
        // Clock rows: every timed line, including empty-text pause rows.
        let mut clock: Vec<(f64, String, Option<String>)> = Vec::new();

        for line in lrc_text.lines() {
            if let Some(ms) = Self::lrc_offset(line) {
                offset_ms += ms;
                continue;
            }
            let mut times: Vec<f64> = Vec::new();
            let mut rest = line;
            while let Some(caps) = re.captures(rest) {
                times.push(Self::stamp_seconds(
                    &caps[1],
                    &caps[2],
                    caps.get(3).map(|m| m.as_str()),
                ));
                rest = &rest[caps.get(0).unwrap().end()..];
            }
            if times.is_empty() {
                continue;
            }
            let (main, secondary) = Self::split_background(rest.trim());
            for time in times {
                clock.push((time, main.clone(), secondary.clone()));
            }
        }

        let shift = offset_ms as f64 / 1000.0;
        clock.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        let mut lines: Vec<LyricLine> = Vec::new();
        // Clock-row index each output line originated from — consecutive
        // duplicates only merge when adjacent (a pause row between two
        // identical texts keeps them as separate lines, Sonora gap
        // semantics; adjacent duplicates are double-stamped repeats).
        let mut origins: Vec<usize> = Vec::new();
        for i in 0..clock.len() {
            let (time, text, secondary) = &clock[i];
            let next_time = clock
                .get(i + 1)
                .map(|row| (row.0 - shift).max(0.0))
                .filter(|end| *end > (time - shift).max(0.0));
            if !text.is_empty() {
                let duplicate = origins.last().is_some_and(|origin| *origin + 1 == i)
                    && lines.last().is_some_and(|last| {
                        last.text == *text && last.secondary.as_deref() == secondary.as_deref()
                    });
                if duplicate {
                    if let Some(last) = lines.last_mut() {
                        last.end = next_time.or(last.end);
                    }
                } else {
                    lines.push(LyricLine {
                        time: (time - shift).max(0.0),
                        end: next_time,
                        text: text.clone(),
                        words: Vec::new(),
                        secondary: secondary.clone(),
                    });
                    origins.push(i);
                }
            } else if let Some(lane) = secondary {
                // A standalone parenthetical row attaches to the previous
                // line (Sonora `a_standalone_parenthetical_line_attaches…`).
                if let Some(last) = lines.last_mut() {
                    match last.secondary.as_mut() {
                        Some(existing) => {
                            existing.push(' ');
                            existing.push_str(lane);
                        }
                        None => last.secondary = Some(lane.clone()),
                    }
                    last.end = next_time.or(last.end);
                } else {
                    // Leading parenthetical before any sung line: keep it
                    // visible as its own row.
                    lines.push(LyricLine {
                        time: (time - shift).max(0.0),
                        end: next_time,
                        text: lane.clone(),
                        words: Vec::new(),
                        secondary: None,
                    });
                    origins.push(i);
                }
            }
        }
        lines
    }
}
