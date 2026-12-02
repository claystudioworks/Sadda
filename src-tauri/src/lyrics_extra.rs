//! Extra lyrics providers — Sonora ports (word-timed karaoke fuel).
//!
//! - NetEase (`music.163.com` public search + lyric endpoints, no auth).
//!   Prefers `yrc` (per-word timing) over `lrc`, mirroring Sonora
//!   `crates/music/src/netease/mod.rs` (`hit()` + `parse_yrc`/`read_yrc`).
//! - Kugou (public mobile search → lyric index by file hash → KRC download,
//!   XOR + zlib inflate, per-word `<at,len>` stamps), mirroring Sonora
//!   `crates/music/src/kugou/mod.rs` (`decode` + `read`).
//! Both feed `LyricLine.words` (absolute seconds); the player renders
//! karaoke word highlighting when words are present, line sync otherwise.

use std::io::Read as _;

use reqwest::Client;

use crate::metadata::MetadataService;
use crate::models::{LyricLine, LyricWord, LyricsResult};

const NE_SEARCH: &str = "https://music.163.com/api/search/get";
const NE_LYRIC: &str = "https://music.163.com/api/song/lyric/v1";
const KG_SEARCH: &str = "https://mobiles.kugou.com/api/v3/search/song";
const KG_CANDIDATES: &str = "https://lyrics.kugou.com/search";
const KG_DOWNLOAD: &str = "https://lyrics.kugou.com/download";
/// KRC stream cipher (Sonora `CIPHER`).
const KG_CIPHER: [u8; 16] = [
    0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
];
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// Sonora `lyrics/mod.rs` ranking constants (`TITLE` 40 / `ARTIST` 30 /
/// `ALBUM` 15, drift ≤ 3s → `100 − 10·drift`, `WAY_OFF` 10s → −50 penalty).
/// Sadda widens the ok-window to 15s (`CLOSE` ≤ 5s best) per the parity plan;
/// anything farther is rejected outright (`dur_close` was ±25s — the source
/// of mismatched karaoke).
const SCORE_TITLE: i64 = 40;
const SCORE_ARTIST: i64 = 30;
const SCORE_ALBUM: i64 = 15;
const SCORE_CLOSE: u64 = 5;
/// Ok-window: |Δ| ≤ 15s is acceptable; beyond is rejected (Sonora
/// `WAY_OFF`-style cutoff). Shared with `metadata.rs` lrclib gating.
pub(crate) const SCORE_OK: u64 = 15;
/// `TRUSTED` 25 — NetEase / Kugou / Musixmatch (word-timed karaoke).
const TRUST_HIGH: i64 = 25;
/// LrcLib medium trust: synced/word-timed community submissions.
pub(crate) const TRUST_MEDIUM: i64 = 12;

/// Sonora `undecorated`: cut at the first ` - ` (live/remaster suffixes),
/// drop parenthetical/bracket decorations entirely, fold to lowercase
/// alphanumerics.
pub(crate) fn undecorated(text: &str) -> String {
    let text = text.split(" - ").next().unwrap_or(text);
    let mut depth = 0usize;
    text.chars()
        .filter(|letter| match letter {
            '(' | '[' => {
                depth += 1;
                false
            }
            ')' | ']' => {
                depth = depth.saturating_sub(1);
                false
            }
            _ => depth == 0,
        })
        .filter(|letter| letter.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Sonora `alike`: equal, or the shorter string is contained in the longer
/// and is at least half its length.
pub(crate) fn alike(left: &str, right: &str) -> bool {
    let (left, right) = (undecorated(left), undecorated(right));
    if left.is_empty() || right.is_empty() {
        return false;
    }
    if left == right {
        return true;
    }
    let (short, long) = match left.len() <= right.len() {
        true => (&left, &right),
        false => (&right, &left),
    };
    long.contains(short.as_str()) && short.len() * 2 >= long.len()
}

/// Sonora `artists_alike`: whole-string or any name pair on `, & ;` splits.
pub(crate) fn artists_alike(left: &str, right: &str) -> bool {
    alike(left, right)
        || artist_names(left).any(|left| artist_names(right).any(|right| alike(left, right)))
}

fn artist_names(artists: &str) -> impl Iterator<Item = &str> {
    artists
        .split([',', '&', ';'])
        .map(str::trim)
        .filter(|artist| !artist.is_empty())
}

/// Weighted candidate score (Sonora `score` + `eligible`). `None` rejects:
/// title or artist mismatch, or duration drift beyond `SCORE_OK` when the
/// wanted duration is known. Within `SCORE_CLOSE` seconds the drift earns
/// `100 − 10·drift`; between `SCORE_CLOSE` and `SCORE_OK` the candidate is
/// acceptable without bonus. `trust` ranks the provider (Sonora `TRUSTED`).
pub(crate) fn score_candidate(
    candidate_title: &str,
    candidate_artist: &str,
    candidate_album: Option<&str>,
    candidate_ms: u64,
    wanted_title: &str,
    wanted_artist: &str,
    wanted_album: Option<&str>,
    wanted_secs: Option<u32>,
    trust: i64,
) -> Option<i64> {
    if !alike(candidate_title, wanted_title) || !artists_alike(candidate_artist, wanted_artist) {
        return None;
    }
    let mut score = trust;
    if let Some(target) = wanted_secs.filter(|t| *t > 0) {
        let drift = (candidate_ms as i64 / 1000 - target as i64).unsigned_abs();
        if drift <= SCORE_CLOSE {
            score += 100 - 10 * drift as i64;
        } else if drift > SCORE_OK {
            return None;
        }
    }
    score += SCORE_TITLE + SCORE_ARTIST;
    if let (Some(album), Some(wanted)) = (candidate_album, wanted_album) {
        if alike(album, wanted) {
            score += SCORE_ALBUM;
        }
    }
    Some(score)
}

// ── NetEase ───────────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
struct NeSearch {
    result: Option<NeResult>,
}
#[derive(serde::Deserialize)]
struct NeResult {
    #[serde(default)]
    songs: Vec<NeSong>,
}
#[derive(serde::Deserialize)]
struct NeSong {
    id: u64,
    name: String,
    #[serde(default)]
    duration: u64,
    #[serde(default)]
    artists: Vec<NeNamed>,
    album: Option<NeNamed>,
}
#[derive(serde::Deserialize, Clone)]
struct NeNamed {
    name: Option<String>,
}
#[derive(serde::Deserialize)]
struct NeSheet {
    lrc: Option<NeVerse>,
    yrc: Option<NeVerse>,
    #[serde(default, rename = "pureMusic")]
    pure_music: bool,
}
#[derive(serde::Deserialize)]
struct NeVerse {
    lyric: Option<String>,
}

async fn netease_hit(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<LyricsResult> {
    let wanted = format!("{title} {artist}");
    let res = client
        .get(NE_SEARCH)
        .query(&[("s", wanted.as_str()), ("type", "1"), ("limit", "5")])
        .header("User-Agent", UA)
        .header("Referer", "https://music.163.com")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let answer: NeSearch = res.json().await.ok()?;
    let mut scored: Vec<(i64, NeSong)> = answer
        .result
        .map(|r| r.songs)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|song| {
            let artists = song
                .artists
                .iter()
                .filter_map(|a| a.name.clone())
                .collect::<Vec<_>>()
                .join(", ");
            let album_name = song.album.as_ref().and_then(|a| a.name.clone());
            score_candidate(
                &song.name,
                &artists,
                album_name.as_deref(),
                song.duration,
                title,
                artist,
                None,
                duration_sec,
                TRUST_HIGH,
            )
            .map(|score| (score, song))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, song) in scored.into_iter().take(3) {
        let res = client
            .get(NE_LYRIC)
            .query(&[
                ("id", song.id.to_string().as_str()),
                ("cp", "false"),
                ("lv", "0"),
                ("tv", "0"),
                ("rv", "0"),
                ("kv", "0"),
                ("yv", "0"),
                ("ytv", "0"),
                ("yrv", "0"),
            ])
            .header("User-Agent", UA)
            .header("Referer", "https://music.163.com")
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            continue;
        }
        let sheet: NeSheet = res.json().await.ok()?;
        let text_of = |v: &Option<NeVerse>| {
            v.as_ref()
                .and_then(|v| v.lyric.clone())
                .filter(|t| !t.trim().is_empty())
        };
        // Prefer word-timed yrc (karaoke), fall back to lrc.
        let writers = [&sheet.yrc, &sheet.lrc]
            .into_iter()
            .filter_map(text_of)
            .flat_map(|text| yrc_writers(&text))
            .fold(Vec::new(), |mut writers, name| {
                if !writers.contains(&name) {
                    writers.push(name);
                }
                writers
            });
        if let Some(yrc) = text_of(&sheet.yrc) {
            let lines = parse_yrc(&yrc);
            if !lines.is_empty() {
                if sheet.pure_music {
                    return Some(instrumental("netease"));
                }
                return Some(LyricsResult {
                    plain_lyrics: None,
                    synced_lyrics: Some(lines),
                    source: "netease".to_string(),
                    instrumental: false,
                    writers,
                });
            }
        }
        if sheet.pure_music {
            return Some(instrumental("netease"));
        }
        if let Some(lrc) = text_of(&sheet.lrc) {
            let lines = MetadataService::parse_lrc(&lrc);
            if !lines.is_empty() {
                return Some(LyricsResult {
                    plain_lyrics: None,
                    synced_lyrics: Some(lines),
                    source: "netease".to_string(),
                    instrumental: false,
                    writers,
                });
            }
        }
    }
    None
}

/// Sonora `netease::writers` parity: YRC credit headers are `{…}` JSON
/// lines whose `c[].tx` fragments concatenate into `作词: A/B` (`作词` =
/// lyricists, `作曲` = composers); names split on `/`.
fn yrc_writers(text: &str) -> Vec<String> {
    #[derive(serde::Deserialize)]
    struct Credit {
        #[serde(default)]
        c: Vec<Piece>,
    }
    #[derive(serde::Deserialize)]
    struct Piece {
        tx: Option<String>,
    }
    let mut writers = Vec::new();
    for line in text.lines().filter(|line| line.starts_with('{')) {
        let Ok(credit) = serde_json::from_str::<Credit>(line) else {
            continue;
        };
        let credit: String = credit.c.into_iter().filter_map(|p| p.tx).collect();
        let Some((label, names)) = credit.split_once(':').or_else(|| credit.split_once('：'))
        else {
            continue;
        };
        if !label.contains("作词") && !label.contains("作曲") {
            continue;
        }
        for name in names.split('/') {
            let name = name.trim().to_owned();
            if !name.is_empty() && !writers.contains(&name) {
                writers.push(name);
            }
        }
    }
    writers
}

/// YRC `[start_ms,span_ms](at_ms,len_ms)word…` — stamps are ABSOLUTE ms
/// (Sonora `read_yrc`; KRC below is line-relative — do not unify).
fn parse_yrc(yrc: &str) -> Vec<LyricLine> {
    yrc.lines().filter_map(read_yrc).collect()
}

fn read_yrc(line: &str) -> Option<LyricLine> {
    let (header, rest) = line.strip_prefix('[')?.split_once(']')?;
    let (start, span) = pair_of(header)?;
    let mut words = Vec::new();
    let mut text = String::new();
    let mut secondary: Vec<String> = Vec::new();
    let mut rest = rest;
    while let Some(open) = rest.find('(') {
        let tail = &rest[open + 1..];
        let Some(shut) = tail.find(')') else { break };
        match stamp_of(&tail[..shut]) {
            Some((at, length)) => {
                text.push_str(&rest[..open]);
                rest = &tail[shut + 1..];
                let spoken = rest.find('(').map(|next| &rest[..next]).unwrap_or(rest);
                // Untimed fullwidth “（la）” ad-libs can sit inside the spoken
                // chunk (Sonora `separate_background`): lift them into the
                // background lane, keep the rest as the timed word.
                let (lead, lifted) = split_background(spoken);
                if !lead.is_empty() {
                    words.push(LyricWord {
                        start: at,
                        end: at + length,
                        text: lead.to_owned(),
                    });
                    text.push_str(lead);
                }
                secondary.extend(lifted);
                rest = &rest[spoken.len()..];
            }
            None => {
                // Untimed parens — “（la）” or “(la)” — are a background lane,
                // not part of the sung line (Sonora `untimed_parentheses_…`).
                if let Some(lane) = background_lane(&tail[..shut]) {
                    text.push_str(&rest[..open]);
                    secondary.push(lane);
                } else {
                    text.push_str(&rest[..open + shut + 2]);
                }
                rest = &tail[shut + 1..];
            }
        }
    }
    text.push_str(rest);
    let text = text.trim().to_owned();
    if text.is_empty() {
        return None;
    }
    let secondary = match secondary.is_empty() {
        true => None,
        false => Some(secondary.join(" ")),
    };
    Some(LyricLine {
        time: start,
        end: Some(start + span),
        text,
        words,
        secondary,
    })
}

/// Lifts untimed “（…）” groups out of a spoken chunk, returning the
/// remainder and the lifted lane texts (already parenthesised).
fn split_background(spoken: &str) -> (&str, Vec<String>) {
    let mut lead = spoken;
    let mut lifted = Vec::new();
    loop {
        let Some(open) = lead.find('（') else { break };
        let Some(shut_rel) = lead[open..].find('）') else {
            break;
        };
        // `open` is the byte index of “（” (3 bytes); `shut_rel` is the
        // offset of “）” inside `lead[open..]` — both char boundaries.
        let inner = &lead[open + '（'.len_utf8()..open + shut_rel];
        if inner.trim().is_empty() {
            break;
        }
        let lane = format!("({})", inner.trim());
        lifted.push(lane);
        lead = &lead[..open];
    }
    (lead, lifted)
}

/// A parenthesised background lane from an untimed paren pair.
fn background_lane(inner: &str) -> Option<String> {
    let inner = inner.trim();
    if inner.is_empty() {
        return None;
    }
    // A fake stamp (numbers/commas that failed to parse) is decorative junk.
    if inner
        .chars()
        .all(|c| c.is_ascii_digit() || c == ',' || c == ' ')
    {
        return None;
    }
    Some(format!("({inner})"))
}

// ── Kugou ─────────────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
struct KgSearch {
    data: Option<KgData>,
}
#[derive(serde::Deserialize)]
struct KgData {
    #[serde(default)]
    info: Vec<KgSong>,
}
#[derive(serde::Deserialize, Clone)]
struct KgSong {
    #[serde(default)]
    hash: String,
    #[serde(default)]
    singer: String,
    #[serde(default)]
    songname: String,
    #[serde(default)]
    duration: u64,
    #[serde(default)]
    album: String,
}
#[derive(serde::Deserialize)]
struct KgCandidates {
    #[serde(default)]
    candidates: Vec<KgCandidate>,
}
#[derive(serde::Deserialize, Clone)]
struct KgCandidate {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    accesskey: String,
}
#[derive(serde::Deserialize)]
struct KgDownload {
    #[serde(default)]
    content: String,
}

async fn kugou_hit(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<LyricsResult> {
    let wanted = format!("{title} {artist}");
    let res = client
        .get(KG_SEARCH)
        .query(&[
            ("format", "json"),
            ("keyword", &wanted),
            ("page", "1"),
            ("pagesize", "20"),
            ("showtype", "1"),
        ])
        .header("User-Agent", UA)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let answer: KgSearch = res.json().await.ok()?;
    let mut scored: Vec<(i64, KgSong)> = answer
        .data
        .map(|d| d.info)
        .unwrap_or_default()
        .into_iter()
        .filter(|song| !song.hash.is_empty())
        .filter_map(|song| {
            score_candidate(
                &song.songname,
                &song.singer,
                (!song.album.is_empty()).then_some(song.album.as_str()),
                song.duration.saturating_mul(1000),
                title,
                artist,
                None,
                duration_sec,
                TRUST_HIGH,
            )
            .map(|score| (score, song))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, song) in scored.into_iter().take(4) {
        let res = client
            .get(KG_CANDIDATES)
            .query(&[
                ("ver", "1"),
                ("man", "yes"),
                ("client", "mobi"),
                ("hash", song.hash.as_str()),
                ("duration", &(song.duration * 1000).to_string()),
            ])
            .header("User-Agent", UA)
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            continue;
        }
        let answer: KgCandidates = res.json().await.ok()?;
        for cand in answer.candidates.into_iter().take(2) {
            let res = client
                .get(KG_DOWNLOAD)
                .query(&[
                    ("ver", "1"),
                    ("client", "pc"),
                    ("id", &cand.id.to_string()),
                    ("accesskey", cand.accesskey.as_str()),
                    ("fmt", "krc"),
                    ("charset", "utf8"),
                ])
                .header("User-Agent", UA)
                .send()
                .await
                .ok()?;
            if !res.status().is_success() {
                continue;
            }
            let answer: KgDownload = res.json().await.ok()?;
            if answer.content.is_empty() {
                continue;
            }
            let Ok(krc) = decode_krc(&answer.content) else {
                continue;
            };
            let lines = parse_krc(&krc);
            if !lines.is_empty() {
                return Some(LyricsResult {
                    plain_lyrics: None,
                    synced_lyrics: Some(lines),
                    source: "kugou".to_string(),
                    instrumental: false,
                    writers: Vec::new(),
                });
            }
        }
    }
    None
}

/// KRC download: base64 → skip 4-byte header → XOR cipher → zlib inflate.
fn decode_krc(content: &str) -> Result<String, Box<dyn std::error::Error>> {
    use base64::Engine as _;
    let packed: Vec<u8> = base64::engine::general_purpose::STANDARD.decode(content)?;
    if packed.len() <= 4 {
        return Err("kugou sheet missing header".into());
    }
    let body: &[u8] = &packed[4..];
    let unmasked: Vec<u8> = body
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ KG_CIPHER[i % KG_CIPHER.len()])
        .collect();
    let mut text = String::new();
    flate2::read::ZlibDecoder::new(unmasked.as_slice()).read_to_string(&mut text)?;
    Ok(text)
}

/// KRC `[start_ms,span_ms]<at_ms,len_ms>word…` — stamps are LINE-RELATIVE
/// (Sonora `read`: `start: start + at`).
fn parse_krc(krc: &str) -> Vec<LyricLine> {
    krc.lines().filter_map(read_krc).collect()
}

fn read_krc(line: &str) -> Option<LyricLine> {
    let (header, rest) = line.strip_prefix('[')?.split_once(']')?;
    let (start_ms, span_ms) = pair_of_ms(header)?;
    let start = start_ms as f64 / 1000.0;
    let span = span_ms as f64 / 1000.0;
    let mut words = Vec::new();
    let mut text = String::new();
    let mut rest = rest;
    while let Some(open) = rest.find('<') {
        let tail = &rest[open + 1..];
        let Some(shut) = tail.find('>') else { break };
        if !text.is_empty() || open > 0 {
            text.push_str(&rest[..open]);
        }
        let stamp = stamp_of_ms(&tail[..shut]);
        rest = &tail[shut + 1..];
        let spoken = rest.find('<').map(|next| &rest[..next]).unwrap_or(rest);
        if let Some((at, length)) = stamp {
            words.push(LyricWord {
                start: start + at as f64 / 1000.0,
                end: start + (at + length) as f64 / 1000.0,
                text: spoken.to_owned(),
            });
        }
        text.push_str(spoken);
        rest = &rest[spoken.len()..];
    }
    text.push_str(rest);
    let text = text.trim().to_owned();
    if text.is_empty() {
        return None;
    }
    Some(LyricLine {
        time: start,
        end: Some(start + span),
        text,
        words,
        secondary: None,
    })
}

fn pair_of(header: &str) -> Option<(f64, f64)> {
    let (a, b) = header.split_once(',')?;
    Some((
        a.trim().parse::<u64>().ok()? as f64 / 1000.0,
        b.trim().parse::<u64>().ok()? as f64 / 1000.0,
    ))
}

fn pair_of_ms(header: &str) -> Option<(u64, u64)> {
    let (a, b) = header.split_once(',')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
}

fn stamp_of(stamp: &str) -> Option<(f64, f64)> {
    let mut parts = stamp.split(',');
    let at = parts.next()?.trim().parse::<u64>().ok()? as f64 / 1000.0;
    let length = parts.next()?.trim().parse::<u64>().ok()? as f64 / 1000.0;
    Some((at, length))
}

fn stamp_of_ms(stamp: &str) -> Option<(u64, u64)> {
    let mut parts = stamp.split(',');
    Some((
        parts.next()?.trim().parse().ok()?,
        parts.next()?.trim().parse().ok()?,
    ))
}

pub(crate) fn instrumental(source: &str) -> LyricsResult {
    LyricsResult {
        plain_lyrics: Some("♪ Instrumental ♪".to_string()),
        synced_lyrics: None,
        source: source.to_string(),
        instrumental: true,
        writers: Vec::new(),
    }
}

/// Word-timed fan-out: NetEase + Kugou + Musixmatch concurrently (12s each).
/// Returns the first word-timed hit; line-only or nothing falls through to
/// the existing LRCLib → YouTube → Genius chain in
/// `MetadataService::fetch_lyrics`.
pub async fn fetch_word_timed(
    client: &Client,
    title: &str,
    artist: &str,
    duration_sec: Option<u32>,
) -> Option<LyricsResult> {
    let clean_title = title.replace("yt_", "");
    let clean_artist = artist.replace(" - Topic", "");
    let (ne, kg, mxm) = tokio::join!(
        tokio::time::timeout(
            std::time::Duration::from_secs(12),
            netease_hit(client, &clean_title, &clean_artist, duration_sec)
        ),
        tokio::time::timeout(
            std::time::Duration::from_secs(12),
            kugou_hit(client, &clean_title, &clean_artist, duration_sec)
        ),
        tokio::time::timeout(
            std::time::Duration::from_secs(12),
            musixmatch_hit(client, &clean_title, &clean_artist, None, duration_sec)
        )
    );
    for hit in [ne.ok().flatten(), kg.ok().flatten(), mxm.ok().flatten()]
        .into_iter()
        .flatten()
    {
        let worded = hit
            .synced_lyrics
            .as_ref()
            .map(|lines| lines.iter().any(|l| !l.words.is_empty()))
            .unwrap_or(false);
        if worded {
            log::info!("[lyrics] word-timed hit via {}", hit.source);
            return Some(hit);
        }
    }
    None
}

// ── Musixmatch ────────────────────────────────────────────────────────────
// Desktop endpoints + token dance, mirroring Sonora
// `crates/music/src/musixmatch/mod.rs`: `token.get` (app_id
// `web-desktop-app-v1.0`, empty guid cookie) → `macro.subtitles.get`
// (`lyrics_richsynched` + `track.richsync` calls). Same throttling contract:
// 1.5s spacing between calls, 10-min block on 401/402/403/429, one token
// renewal retry. Richsync verses carry absolute-second word timings.

const MXM_TOKENS: &str = "https://apic-desktop.musixmatch.com/ws/1.1/token.get";
const MXM_SUBTITLES: &str = "https://apic-desktop.musixmatch.com/ws/1.1/macro.subtitles.get";
const MXM_APP: &str = "web-desktop-app-v1.0";
const MXM_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

struct MxmGate {
    token: Option<String>,
    blocked_until: Option<std::time::Instant>,
    last_call: Option<std::time::Instant>,
}
static MXM_GATE: std::sync::LazyLock<tokio::sync::Mutex<MxmGate>> =
    std::sync::LazyLock::new(|| {
        tokio::sync::Mutex::new(MxmGate {
            token: None,
            blocked_until: None,
            last_call: None,
        })
    });

async fn mxm_ready() -> bool {
    let mut gate = MXM_GATE.lock().await;
    if let Some(until) = gate.blocked_until {
        if std::time::Instant::now() < until {
            return false;
        }
        gate.blocked_until = None;
    }
    if let Some(last) = gate.last_call {
        let elapsed = last.elapsed();
        let spacing = std::time::Duration::from_millis(1500);
        if elapsed < spacing {
            tokio::time::sleep(spacing - elapsed).await;
        }
    }
    gate.last_call = Some(std::time::Instant::now());
    true
}

async fn mxm_block() {
    let mut gate = MXM_GATE.lock().await;
    gate.blocked_until = Some(std::time::Instant::now() + std::time::Duration::from_secs(600));
}

async fn mxm_token(client: &Client) -> Option<String> {
    if let Some(t) = MXM_GATE.lock().await.token.clone() {
        return Some(t);
    }
    let res = client
        .get(MXM_TOKENS)
        .query(&[("format", "json"), ("app_id", MXM_APP)])
        .header("User-Agent", MXM_AGENT)
        .header("Cookie", "x-mxm-token-guid=")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let answer: MxmAnswer = res.json().await.ok()?;
    if answer.message.header.status_code != 200 {
        return None;
    }
    let token = answer
        .message
        .body
        .and_then(|b| b.user_token)
        .filter(|t| !t.is_empty() && !t.contains("UpgradeOnly"))?;
    MXM_GATE.lock().await.token = Some(token.clone());
    Some(token)
}

async fn mxm_renew(client: &Client) -> Option<String> {
    MXM_GATE.lock().await.token = None;
    mxm_token(client).await
}

#[derive(serde::Deserialize)]
struct MxmAnswer {
    message: MxmMessage,
}
#[derive(serde::Deserialize)]
struct MxmMessage {
    header: MxmHeader,
    #[serde(default, deserialize_with = "mxm_lenient")]
    body: Option<MxmBody>,
}
#[derive(serde::Deserialize)]
struct MxmHeader {
    status_code: i64,
    #[serde(default)]
    hint: Option<String>,
}
#[derive(serde::Deserialize, Default)]
struct MxmBody {
    #[serde(default)]
    user_token: Option<String>,
    #[serde(default)]
    macro_calls: Option<MxmCalls>,
}
#[derive(serde::Deserialize)]
struct MxmCalls {
    #[serde(rename = "matcher.track.get")]
    matcher: Option<MxmWrapped<MxmMatched>>,
    #[serde(rename = "track.richsync.get")]
    richsync: Option<MxmWrapped<MxmRichBody>>,
    #[serde(rename = "track.subtitles.get")]
    subtitles: Option<MxmWrapped<MxmSubBody>>,
}
#[derive(serde::Deserialize)]
#[serde(bound(deserialize = "T: serde::de::DeserializeOwned"))]
struct MxmWrapped<T> {
    message: MxmEnvelope<T>,
}
#[derive(serde::Deserialize)]
#[serde(bound(deserialize = "T: serde::de::DeserializeOwned"))]
struct MxmEnvelope<T> {
    header: MxmHeader,
    #[serde(default, deserialize_with = "mxm_lenient")]
    body: Option<T>,
}
#[derive(serde::Deserialize)]
struct MxmMatched {
    track: Option<MxmTrack>,
}
#[derive(serde::Deserialize, Default)]
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
struct MxmTrack {
    #[serde(default)]
    track_name: String,
    #[serde(default)]
    artist_name: String,
    #[serde(default)]
    album_name: String,
    #[serde(default)]
    track_length: u64,
    #[serde(default)]
    instrumental: u8,
}
#[derive(serde::Deserialize)]
struct MxmRichBody {
    richsync: Option<MxmRichSync>,
}
#[derive(serde::Deserialize)]
struct MxmRichSync {
    richsync_body: String,
    #[serde(default)]
    lyrics_copyright: Option<String>,
}
#[derive(serde::Deserialize)]
struct MxmSubBody {
    #[serde(default)]
    subtitle_list: Vec<MxmSubEntry>,
}
#[derive(serde::Deserialize)]
struct MxmSubEntry {
    subtitle: MxmSubtitle,
}
#[derive(serde::Deserialize)]
struct MxmSubtitle {
    subtitle_body: String,
    #[serde(default)]
    lyrics_copyright: Option<String>,
}
#[derive(serde::Deserialize)]
struct MxmRich {
    ts: f64,
    te: f64,
    #[serde(rename = "x")]
    text: String,
    #[serde(default, rename = "l")]
    tokens: Vec<MxmRichToken>,
}
#[derive(serde::Deserialize)]
struct MxmRichToken {
    #[serde(rename = "c")]
    text: String,
    #[serde(rename = "o")]
    offset: f64,
}
#[derive(serde::Deserialize)]
struct MxmCue {
    text: String,
    time: MxmStamp,
}
#[derive(serde::Deserialize)]
struct MxmStamp {
    total: f64,
}

fn mxm_lenient<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    use serde::Deserialize as _;
    Ok(Option::<T>::deserialize(d).unwrap_or(None))
}

fn mxm_answered<T>(w: &Option<MxmWrapped<T>>) -> Option<&T> {
    w.as_ref().and_then(|x| {
        (x.message.header.status_code == 200)
            .then_some(x.message.body.as_ref())
            .flatten()
    })
}

async fn mxm_lookup(
    client: &Client,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_sec: Option<u32>,
) -> Option<MxmCalls> {
    for renewed in [false, true] {
        if !mxm_ready().await {
            return None;
        }
        let token = match renewed {
            true => mxm_renew(client).await?,
            false => mxm_token(client).await?,
        };
        let mut params: Vec<(&str, String)> = vec![
            ("format", "json".to_string()),
            ("namespace", "lyrics_richsynched".to_string()),
            ("subtitle_format", "mxm".to_string()),
            ("optional_calls", "track.richsync".to_string()),
            ("app_id", MXM_APP.to_string()),
            ("usertoken", token),
            ("q_track", title.to_string()),
            ("q_artist", artist.to_string()),
        ];
        if let Some(album) = album.filter(|a| !a.trim().is_empty()) {
            params.push(("q_album", album.to_string()));
        }
        if let Some(d) = duration_sec.filter(|d| *d > 0) {
            params.push(("q_duration", d.to_string()));
        }
        let res = client
            .get(MXM_SUBTITLES)
            .query(&params)
            .header("User-Agent", MXM_AGENT)
            .header("Cookie", "x-mxm-token-guid=")
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let answer: MxmAnswer = res.json().await.ok()?;
        let header = &answer.message.header;
        match (header.status_code, header.hint.as_deref()) {
            (200, _) => return answer.message.body.and_then(|b| b.macro_calls),
            (401, Some("renew")) => continue,
            (401, _) | (402, _) | (403, _) | (429, _) => {
                mxm_block().await;
                log::warn!("[lyrics] musixmatch throttling this network");
                return None;
            }
            (404, _) => return None,
            (status, _) => {
                log::warn!("[lyrics] musixmatch answered {status}");
                return None;
            }
        }
    }
    log::warn!("[lyrics] musixmatch keeps rejecting the token");
    None
}

fn mxm_richsync_verse(sung: MxmRich) -> LyricLine {
    let start = sung.ts.max(0.0);
    let end = sung.te.max(start);
    let mut words: Vec<LyricWord> = Vec::new();
    for (index, token) in sung.tokens.iter().enumerate() {
        let opened = start + token.offset.max(0.0);
        let closed = match sung.tokens.get(index + 1) {
            Some(next) => start + next.offset.max(0.0),
            None => end,
        }
        .max(opened);
        match words.last_mut() {
            Some(word) if token.text.chars().all(char::is_whitespace) => {
                word.text.push_str(&token.text);
                word.end = word.end.max(closed);
            }
            _ => words.push(LyricWord {
                start: opened,
                end: closed,
                text: token.text.clone(),
            }),
        }
    }
    LyricLine {
        time: start,
        end: Some(end),
        text: sung.text,
        words,
        secondary: None,
    }
}

fn mxm_hit(calls: &MxmCalls) -> Option<LyricsResult> {
    let track = mxm_answered(&calls.matcher)?.track.as_ref()?;
    let quiet = track.instrumental == 1;
    let mut lines: Vec<LyricLine> = Vec::new();
    if !quiet {
        if let Some(body) = mxm_answered(&calls.richsync).and_then(|b| b.richsync.as_ref()) {
            if let Ok(sung) = serde_json::from_str::<Vec<MxmRich>>(&body.richsync_body) {
                lines = sung.into_iter().map(mxm_richsync_verse).collect();
            }
        }
        if lines.is_empty() {
            if let Some(entry) =
                mxm_answered(&calls.subtitles).and_then(|b| b.subtitle_list.first())
            {
                let text = entry.subtitle.subtitle_body.trim();
                if let Ok(cues) = serde_json::from_str::<Vec<MxmCue>>(text) {
                    let starts: Vec<f64> = cues.iter().map(|c| c.time.total.max(0.0)).collect();
                    lines = cues
                        .iter()
                        .enumerate()
                        .map(|(i, cue)| LyricLine {
                            time: starts[i],
                            // Close the highlight window at the next cue
                            // (Sonora `lrc::close` semantics via `end`).
                            end: starts.get(i + 1).copied(),
                            text: cue.text.clone(),
                            words: Vec::new(),
                            secondary: None,
                        })
                        .collect();
                }
            }
        }
    }
    if lines.is_empty() && !quiet {
        return None;
    }
    let writers = mxm_writers(calls);
    Some(if quiet {
        instrumental("musixmatch")
    } else {
        LyricsResult {
            plain_lyrics: None,
            synced_lyrics: Some(lines),
            source: "musixmatch".to_string(),
            instrumental: false,
            writers,
        }
    })
}

/// Sonora `musixmatch::credited` parity: `Writer(s): A, B` lines from the
/// `lyrics_copyright` payload (richsync or subtitle).
fn mxm_writers(calls: &MxmCalls) -> Vec<String> {
    let credit = mxm_answered(&calls.richsync)
        .and_then(|body| body.richsync.as_ref())
        .and_then(|rich| rich.lyrics_copyright.as_deref())
        .or_else(|| {
            mxm_answered(&calls.subtitles)
                .and_then(|body| body.subtitle_list.first())
                .and_then(|entry| entry.subtitle.lyrics_copyright.as_deref())
        })
        .unwrap_or_default();
    credit
        .lines()
        .filter_map(|line| line.trim().strip_prefix("Writer(s):"))
        .flat_map(|names| names.split(','))
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

async fn musixmatch_hit(
    client: &Client,
    title: &str,
    artist: &str,
    album: Option<&str>,
    duration_sec: Option<u32>,
) -> Option<LyricsResult> {
    let calls = mxm_lookup(client, title, artist, album, duration_sec).await?;
    mxm_hit(&calls)
}

// ── LrcLib lyricsfile (word-timed) ────────────────────────────────────────
// Sonora `lrclib/filed` parity for the `lyricsfile` payload: lyrics in the
// LyricsCrafter YAML shape (`lines:` of `text`/`start_ms`/`end_ms`/`words`).
// Sadda has no YAML dependency, so a small parser covers the fixed document
// shape; when that fails we fall back to the legacy `<mm:ss.xx>` inline
// word-tag flavor, and finally `None` so callers fall back to `syncedLyrics`
// (Sonora `hit`: broken lyricsfile → the LRC).

/// Parses a LrcLib `lyricsfile` into word-timed lines; `None` when the text
/// is not a usable lyricsfile (caller falls back to `syncedLyrics`).
pub(crate) fn parse_lyricsfile(text: &str) -> Option<Vec<LyricLine>> {
    if let Some(lines) = lyricsfile_yaml(text) {
        if !lines.is_empty() {
            return Some(lines);
        }
    }
    inline_timed(text)
}

/// `lines:` list of `text` / `start_ms` / `end_ms` / `words:` blocks.
fn lyricsfile_yaml(text: &str) -> Option<Vec<LyricLine>> {
    struct Word {
        text: String,
        start_ms: u64,
        end_ms: Option<u64>,
    }
    struct Row {
        text: String,
        start_ms: u64,
        end_ms: Option<u64>,
        words: Vec<Word>,
    }

    let mut rows: Vec<Row> = Vec::new();
    let mut row: Option<Row> = None;
    let mut word: Option<Word> = None;
    let mut word_section = false;
    let mut row_indent = 0usize;
    let mut in_lines = false;

    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !in_lines {
            in_lines = trimmed == "lines:";
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();
        let (key, value) = match trimmed.strip_prefix("- ").and_then(split_key) {
            Some(kv) => kv,
            None => match split_key(trimmed) {
                Some(kv) => kv,
                // Unknown/scalar-only lines (e.g. trailing garbage): keep the
                // rows already read; a caller falling back to LRC only needs
                // the file to parse as a whole.
                None => continue,
            },
        };
        match key {
            "text" if trimmed.starts_with("- ") => {
                // Bulleted text: a line row at the list indent, a word row
                // deeper inside `words:`.
                if word_section && indent > row_indent {
                    if let Some(w) = word.take() {
                        if let Some(r) = row.as_mut() {
                            r.words.push(w);
                        }
                    }
                    word = Some(Word {
                        text: yaml_scalar(value),
                        start_ms: 0,
                        end_ms: None,
                    });
                } else {
                    if let Some(w) = word.take() {
                        if let Some(r) = row.as_mut() {
                            r.words.push(w);
                        }
                    }
                    if let Some(r) = row.take() {
                        rows.push(r);
                    }
                    row_indent = indent;
                    row = Some(Row {
                        text: yaml_scalar(value),
                        start_ms: 0,
                        end_ms: None,
                        words: Vec::new(),
                    });
                }
            }
            "words" => word_section = true,
            "start_ms" | "end_ms" => {
                let ms = value.trim().parse::<u64>().ok();
                if let Some(w) = word.as_mut() {
                    if indent > row_indent {
                        match key {
                            "start_ms" => w.start_ms = ms.unwrap_or(0),
                            _ => w.end_ms = ms,
                        }
                        continue;
                    }
                }
                if let Some(r) = row.as_mut() {
                    match key {
                        "start_ms" => r.start_ms = ms.unwrap_or(0),
                        _ => r.end_ms = ms,
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(w) = word {
        if let Some(r) = row.as_mut() {
            r.words.push(w);
        }
    }
    if let Some(r) = row {
        rows.push(r);
    }

    let mut lines: Vec<LyricLine> = rows
        .into_iter()
        .map(|row| LyricLine {
            time: row.start_ms as f64 / 1000.0,
            end: row.end_ms.map(|ms| ms as f64 / 1000.0),
            text: row.text,
            words: row
                .words
                .into_iter()
                .filter(|w| !w.text.trim().is_empty())
                .map(|w| {
                    let start = w.start_ms as f64 / 1000.0;
                    LyricWord {
                        start,
                        end: w.end_ms.map(|ms| ms as f64 / 1000.0).unwrap_or(start),
                        text: w.text,
                    }
                })
                .collect(),
            secondary: None,
        })
        .collect();
    if lines.is_empty() {
        return None;
    }
    // Sonora `lrc::close`: lines without an explicit end close at the next
    // line's start; the final word clamps to the (fallback) line end too.
    let next_start = |lines: &[LyricLine], index: usize| {
        lines
            .get(index + 1)
            .map(|next| next.time)
            .filter(|end| *end > lines[index].time)
    };
    for index in 0..lines.len() {
        if lines[index].end.is_none() {
            lines[index].end = next_start(&lines, index);
        }
        // The final word clamps to the (fallback) line end too.
        let line_end = lines[index].end;
        if let Some(last) = lines[index].words.last_mut() {
            if last.end <= last.start {
                last.end = line_end.unwrap_or(last.start).max(last.start);
            }
        }
    }
    Some(lines)
}

fn split_key(entry: &str) -> Option<(&str, &str)> {
    let (key, value) = entry.split_once(':')?;
    Some((key.trim(), value.trim()))
}

/// Single-quoted (`'…'` with `\'`/`''` escapes), double-quoted, or bare.
fn yaml_scalar(value: &str) -> String {
    let value = value.trim();
    if let Some(inner) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => match chars.next() {
                    Some('\'') => out.push('\''),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => out.push('\\'),
                },
                '\'' => {
                    // YAML doubles single quotes inside single-quoted scalars.
                    if chars.clone().next() == Some('\'') {
                        chars.next();
                    }
                    out.push('\'');
                }
                _ => out.push(c),
            }
        }
        out
    } else if let Some(inner) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        inner.replace("\\\"", "\"").replace("\\\\", "\\")
    } else {
        value.to_string()
    }
}

/// Legacy word-tag flavor: line stamps `[mm:ss.xx]` with `<mm:ss.xx>` tags
/// marking word starts inline. `None` when no line carries a word tag (caller
/// falls back to the synced LRC, which is finer here).
fn inline_timed(text: &str) -> Option<Vec<LyricLine>> {
    let stamp = &*crate::metadata::LRC_STAMP_RE;
    let word = regex::Regex::new(r"<(\d{1,2}):(\d{2})(?:\.(\d{2,3}))?>").ok()?;
    let mut lines: Vec<LyricLine> = Vec::new();
    for raw in text.lines() {
        let Some(caps) = stamp.captures(raw) else {
            continue;
        };
        let time = stamp_seconds(&caps[1], &caps[2], caps.get(3).map(|m| m.as_str()));
        let rest = &raw[caps.get(0).unwrap().end()..];
        let mut words: Vec<LyricWord> = Vec::new();
        let mut cursor = rest;
        let mut plain = String::new();
        while let Some(m) = word.find(cursor) {
            // Everything before the tag stays in the plain text.
            plain.push_str(&cursor[..m.start()]);
            let tag = word.captures(&cursor[m.range()]).unwrap();
            let start = stamp_seconds(&tag[1], &tag[2], tag.get(3).map(|m| m.as_str()));
            let ahead = &cursor[m.end()..];
            let spoken = ahead.find('<').map(|next| &ahead[..next]).unwrap_or(ahead);
            if let Some(previous) = words.last_mut() {
                // Close the previous word at this word's start (Sonora
                // `active_word`: `at < end` never lights two words at once).
                previous.end = start;
            }
            if !spoken.trim().is_empty() {
                words.push(LyricWord {
                    start,
                    end: start,
                    text: spoken.to_owned(),
                });
            }
            cursor = &ahead[spoken.len()..];
        }
        if words.is_empty() {
            continue;
        }
        plain.push_str(cursor);
        let text = format!(
            "{}{}",
            plain,
            words.iter().map(|w| w.text.as_str()).collect::<String>()
        )
        .trim()
        .to_owned();
        if text.is_empty() {
            continue;
        }
        lines.push(LyricLine {
            time,
            end: None,
            text,
            words,
            secondary: None,
        });
    }
    if lines.is_empty() {
        return None;
    }
    lines.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap());
    for index in 0..lines.len() {
        if lines[index].end.is_none() {
            lines[index].end = lines
                .get(index + 1)
                .map(|next| next.time)
                .filter(|end| *end > lines[index].time);
        }
        // The final word clamps to the fallback line end.
        let line_end = lines[index].end;
        if let Some(last) = lines[index].words.last_mut() {
            if last.end <= last.start {
                last.end = line_end.unwrap_or(last.start).max(last.start);
            }
        }
    }
    Some(lines)
}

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
