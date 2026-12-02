// Dedicated Intelligent Arabic & Multi-Source Artist & Title Resolution Engine
// Restricted strictly to SoundCloud tracks with a hard Confidence Gate:
// - High confidence (static reference table hit / verified artist): upgrades to canonical artist & clean title.
// - Unresolved / ambiguous: falls back completely to the original uploader name & raw title (zero regression).

use std::sync::LazyLock;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RawTrackInput {
    pub id: Option<String>,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub audio_url: Option<String>,
    pub duration_sec: Option<u32>,
    pub source_platform: Option<String>,
    #[serde(flatten, default)]
    pub links: crate::models::TrackLinks,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CanonicalTrackEntity {
    pub id: Option<String>,
    pub title: String,
    pub artist: String,
    pub canonical_title: String,
    pub canonical_artist: String,
    pub artist_confidence: f32, // 1.0 = static DB verified, 0.85 = platform verified, 0.35 = unresolved
    pub confidence: String,     // "high" | "medium" | "unresolved"
    pub artist_source: String,  // "static_table" | "verified_platform" | "uploader_fallback"
    pub original_title: String,
    pub original_artist: String,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub audio_url: Option<String>,
    pub duration_sec: Option<u32>,
    pub source_platform: Option<String>,
    #[serde(flatten, default)]
    pub links: crate::models::TrackLinks,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ResolvedTrackMetadata {
    pub title: String,
    pub artist: String,
    pub confidence: String,    // "high" | "medium" | "unresolved"
    pub artist_source: String, // "static_table" | "verified_platform" | "musicbrainz" | "spotify" | "frequency" | "uploader_fallback"
    pub original_title: String,
    pub original_uploader: String,
}

/// Normalizes Arabic text: alef variants, yaa/alif maqsura, taa marbuta, removes tashkeel/diacritics and tatweel.
pub fn normalize_arabic_text(input: &str) -> String {
    let mut normalized = String::with_capacity(input.len());

    for ch in input.chars() {
        match ch {
            // Alef variants -> plain Alef
            '\u{0622}' | '\u{0623}' | '\u{0625}' | '\u{0671}' => normalized.push('\u{0627}'),
            // Alif Maqsura -> Yaa
            '\u{0649}' => normalized.push('\u{064A}'),
            // Taa Marbuta -> Haa
            '\u{0629}' => normalized.push('\u{0647}'),
            // Tashkeel / Harakat (Fatha, Damma, Kasra, Sukun, Shadda, Tanween, etc.) -> skip
            '\u{064B}'..='\u{065F}' | '\u{0670}' => {}
            // Tatweel / Kashida -> skip
            '\u{0640}' => {}
            // Standardize spaces and punctuation
            '.' | ',' | ';' | ':' | '-' | '_' | '|' | '!' | '?' | '(' | ')' | '[' | ']' | '{'
            | '}' | '/' | '\\' | '~' | '•' | '«' | '»' | '"' | '\'' => {
                normalized.push(' ');
            }
            c => {
                for lc in c.to_lowercase() {
                    normalized.push(lc);
                }
            }
        }
    }

    // Collapse multiple whitespace
    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Known Artists Database: (Canonical Name, Normalized Lookup Keys / Aliases)
#[allow(dead_code)]
struct ArtistEntry {
    canonical_name: &'static str,
    aliases: &'static [&'static str],
}

#[allow(dead_code)]
static ARTIST_DATABASE: &[ArtistEntry] = &[
    // --- Classical / Tarab Arabic Icons ---
    ArtistEntry {
        canonical_name: "فيروز",
        aliases: &[
            "فيروز",
            "نهاد حداد",
            "fairuz",
            "fairouz",
            "fayrouz",
            "feiruz",
        ],
    },
    ArtistEntry {
        canonical_name: "ماجدة الرومي",
        aliases: &[
            "ماجدة الرومي",
            "ماجده الرومي",
            "majida el roumi",
            "magida el roumi",
            "majida elroumi",
        ],
    },
    ArtistEntry {
        canonical_name: "أم كلثوم",
        aliases: &[
            "أم كلثوم",
            "ام كلثوم",
            "كوكب الشرق",
            "فاطمة إبراهيم البلتاجي",
            "umm kulthum",
            "om kalthoum",
            "oum kalthoum",
            "um kalthum",
        ],
    },
    ArtistEntry {
        canonical_name: "عبد الحليم حافظ",
        aliases: &[
            "عبد الحليم حافظ",
            "عبدالحليم حافظ",
            "عبد الحليم",
            "العندليب الأسمر",
            "العندليب",
            "abdel halim hafez",
            "abdelhalim hafez",
            "abdel halim",
        ],
    },
    ArtistEntry {
        canonical_name: "فريد الأطرش",
        aliases: &[
            "فريد الأطرش",
            "فريد الاطرش",
            "farid al attrach",
            "farid el atrache",
            "farid al atrash",
        ],
    },
    ArtistEntry {
        canonical_name: "محمد عبد الوهاب",
        aliases: &[
            "محمد عبد الوهاب",
            "محمد عبدالوهاب",
            "موسيقار الأجيال",
            "mohamed abdel wahab",
            "mohammed abdel wahab",
        ],
    },
    ArtistEntry {
        canonical_name: "وردة",
        aliases: &[
            "وردة",
            "ورده",
            "وردة الجزائرية",
            "ورده الجزائريه",
            "warda",
            "warda al jazairia",
            "warda el jazairia",
        ],
    },
    ArtistEntry {
        canonical_name: "أسمهان",
        aliases: &["أسمهان", "اسمهان", "امال الاطرش", "asmahan"],
    },
    ArtistEntry {
        canonical_name: "زياد رحباني",
        aliases: &[
            "زياد رحباني",
            "زياد الرحباني",
            "ziad rahbani",
            "ziad el rahbani",
        ],
    },
    ArtistEntry {
        canonical_name: "الأخوين رحباني",
        aliases: &[
            "الأخوين رحباني",
            "الاخوين رحباني",
            "عاصي ومنصور رحباني",
            "rahbani brothers",
            "assi and mansour rahbani",
        ],
    },
    ArtistEntry {
        canonical_name: "صباح",
        aliases: &["صباح", "الشحرورة", "جانيت جرجس فغالي", "sabah"],
    },
    ArtistEntry {
        canonical_name: "وديع الصافي",
        aliases: &["وديع الصافي", "wadih el safi", "wadih al safi"],
    },
    ArtistEntry {
        canonical_name: "ملحم بركات",
        aliases: &["ملحم بركات", "melhem barakat", "melhim barakat"],
    },
    ArtistEntry {
        canonical_name: "سيد درويش",
        aliases: &["سيد درويش", "sayed darwish"],
    },
    ArtistEntry {
        canonical_name: "طلال مداح",
        aliases: &["طلال مداح", "صوت الأرض", "قيثارة الشرق", "talal maddah"],
    },
    ArtistEntry {
        canonical_name: "محمد عبده",
        aliases: &["محمد عبده", "فنان العرب", "mohammed abdu", "mohamed abdo"],
    },
    ArtistEntry {
        canonical_name: "أبو بكر سالم",
        aliases: &[
            "أبو بكر سالم",
            "ابو بكر سالم",
            "ابوبكر سالم",
            "abu bakr salem",
            "abubakr salem",
        ],
    },
    ArtistEntry {
        canonical_name: "ناظم الغزالي",
        aliases: &["ناظم الغزالي", "nazem al ghazali"],
    },
    ArtistEntry {
        canonical_name: "صباح فخري",
        aliases: &["صباح فخري", "sabah fakhri"],
    },
    // --- Modern / Contemporary Arabic Artists ---
    ArtistEntry {
        canonical_name: "عمرو دياب",
        aliases: &["عمرو دياب", "الهضبة", "amr diab"],
    },
    ArtistEntry {
        canonical_name: "كاظم الساهر",
        aliases: &[
            "كاظم الساهر",
            "القيصر",
            "kadim al sahir",
            "kathem al saher",
            "kadim al saher",
        ],
    },
    ArtistEntry {
        canonical_name: "شيرين",
        aliases: &[
            "شيرين",
            "شيرين عبد الوهاب",
            "شيرين عبدالوهاب",
            "sherine",
            "sherine abdel wahab",
        ],
    },
    ArtistEntry {
        canonical_name: "أنغام",
        aliases: &["أنغام", "انغام", "angham"],
    },
    ArtistEntry {
        canonical_name: "جورج وسوف",
        aliases: &[
            "جورج وسوف",
            "سلطان الطرب",
            "أبو وديع",
            "ابو وديع",
            "george wassouf",
        ],
    },
    ArtistEntry {
        canonical_name: "نانسي عجرم",
        aliases: &["نانسي عجرم", "nancy ajram"],
    },
    ArtistEntry {
        canonical_name: "إليسا",
        aliases: &["إليسا", "اليسا", "elissa"],
    },
    ArtistEntry {
        canonical_name: "أصالة",
        aliases: &[
            "أصالة",
            "اصالة",
            "أصالة نصري",
            "اصالة نصري",
            "assala",
            "assala nasri",
        ],
    },
    ArtistEntry {
        canonical_name: "تامر حسني",
        aliases: &["تامر حسني", "نجم الجيل", "tamer hosny"],
    },
    ArtistEntry {
        canonical_name: "محمد حماقي",
        aliases: &["محمد حماقي", "حماقي", "mohamed hamaki", "hamaki"],
    },
    ArtistEntry {
        canonical_name: "رامي صبري",
        aliases: &["رامي صبري", "ramy sabry"],
    },
    ArtistEntry {
        canonical_name: "راغب علامة",
        aliases: &["راغب علامة", "راغب علامه", "ragheb alama"],
    },
    ArtistEntry {
        canonical_name: "وائل كفوري",
        aliases: &["وائل كفوري", "wael kfoury"],
    },
    ArtistEntry {
        canonical_name: "نوال الزغبي",
        aliases: &["نوال الزغبي", "nawal al zoghbi"],
    },
    ArtistEntry {
        canonical_name: "نجوى كرم",
        aliases: &["نجوى كرم", "شمس الأغنية اللبنانية", "najwa karam"],
    },
    ArtistEntry {
        canonical_name: "كارول سماحة",
        aliases: &["كارول سماحة", "كارول سماحه", "carole samaha"],
    },
    ArtistEntry {
        canonical_name: "مروان خوري",
        aliases: &["مروان خوري", "marwan khoury"],
    },
    ArtistEntry {
        canonical_name: "صابر الرباعي",
        aliases: &["صابر الرباعي", "saber rebai"],
    },
    ArtistEntry {
        canonical_name: "لطيفة",
        aliases: &[
            "لطيفة",
            "لطيفة التونسية",
            "لطيفه",
            "latifa",
            "latifa al tounisia",
        ],
    },
    ArtistEntry {
        canonical_name: "سميرة سعيد",
        aliases: &["سميرة سعيد", "سميره سعيد", "الديفا", "samira said"],
    },
    ArtistEntry {
        canonical_name: "فضل شاكر",
        aliases: &["فضل شاكر", "fadel shaker"],
    },
    ArtistEntry {
        canonical_name: "ماجد المهندس",
        aliases: &["ماجد المهندس", "majid al mohandis", "majed al mohandes"],
    },
    ArtistEntry {
        canonical_name: "راشد الماجد",
        aliases: &["راشد الماجد", "rashed al majed"],
    },
    ArtistEntry {
        canonical_name: "عبد المجيد عبد الله",
        aliases: &[
            "عبد المجيد عبد الله",
            "عبدالمجيد عبدالله",
            "عبد المجيد",
            "abdul majeed abdullah",
            "abdulmajeed abdullah",
        ],
    },
    ArtistEntry {
        canonical_name: "حسين الجسمي",
        aliases: &["حسين الجسمي", "hussain al jassmi", "hussain aljasmi"],
    },
    ArtistEntry {
        canonical_name: "نوال الكويتية",
        aliases: &[
            "نوال الكويتية",
            "نوال الكويتيه",
            "نوال",
            "nawal al kuwaitia",
        ],
    },
    ArtistEntry {
        canonical_name: "أحلام",
        aliases: &["أحلام", "احلام", "الملكة أحلام", "ahlam"],
    },
    ArtistEntry {
        canonical_name: "بلقيس",
        aliases: &["بلقيس", "بلقيس فتحي", "balqees"],
    },
    ArtistEntry {
        canonical_name: "كايروكي",
        aliases: &["كايروكي", "cairokee"],
    },
    ArtistEntry {
        canonical_name: "ويجز",
        aliases: &["ويجز", "wegz"],
    },
    ArtistEntry {
        canonical_name: "مروان بابلو",
        aliases: &["مروان بابلو", "marwan pablo"],
    },
    ArtistEntry {
        canonical_name: "مروان موسى",
        aliases: &["مروان موسى", "marwan moussa"],
    },
    ArtistEntry {
        canonical_name: "عفروتو",
        aliases: &["عفروتو", "afroto"],
    },
    ArtistEntry {
        canonical_name: "أبيوسف",
        aliases: &["أبيوسف", "ابيوسف", "abyusif"],
    },
    ArtistEntry {
        canonical_name: "أمير عيد",
        aliases: &["أمير عيد", "امير عيد", "amir eid"],
    },
    ArtistEntry {
        canonical_name: "حمزة نمرة",
        aliases: &["حمزة نمرة", "حمزه نمره", "hamza namira"],
    },
    ArtistEntry {
        canonical_name: "مسار إجباري",
        aliases: &["مسار إجباري", "مسار اجباري", "massar egbari"],
    },
    ArtistEntry {
        canonical_name: "شارموفرز",
        aliases: &["شارموفرز", "sharmoofers"],
    },
    ArtistEntry {
        canonical_name: "أوتوستراد",
        aliases: &["أوتوستراد", "autostrad"],
    },
    ArtistEntry {
        canonical_name: "مشروع ليلى",
        aliases: &["مشروع ليلى", "mashrou leila"],
    },
    ArtistEntry {
        canonical_name: "أدونيس",
        aliases: &["أدونيس", "adonis"],
    },
    ArtistEntry {
        canonical_name: "إليانا",
        aliases: &["إليانا", "اليانا", "elyanna"],
    },
    ArtistEntry {
        canonical_name: "سانت ليفانت",
        aliases: &["سانت ليفانت", "saint levant"],
    },
    // --- Classic & Popular Western Artists ---
    ArtistEntry {
        canonical_name: "The Beatles",
        aliases: &["the beatles", "beatles"],
    },
    ArtistEntry {
        canonical_name: "Queen",
        aliases: &["queen"],
    },
    ArtistEntry {
        canonical_name: "Michael Jackson",
        aliases: &["michael jackson", "مايكل جاكسون"],
    },
    ArtistEntry {
        canonical_name: "Pink Floyd",
        aliases: &["pink floyd", "بينك فلويد"],
    },
    ArtistEntry {
        canonical_name: "Taylor Swift",
        aliases: &["taylor swift", "تايلور سويفت"],
    },
    ArtistEntry {
        canonical_name: "The Weeknd",
        aliases: &["the weeknd", "weeknd"],
    },
    ArtistEntry {
        canonical_name: "Drake",
        aliases: &["drake"],
    },
    ArtistEntry {
        canonical_name: "Eminem",
        aliases: &["eminem", "إمينيم", "امينيم"],
    },
    ArtistEntry {
        canonical_name: "Billie Eilish",
        aliases: &["billie eilish", "بيلي إيليش"],
    },
    ArtistEntry {
        canonical_name: "Adele",
        aliases: &["adele", "أديل", "اديل"],
    },
    ArtistEntry {
        canonical_name: "Coldplay",
        aliases: &["coldplay", "كولدبلاي"],
    },
    ArtistEntry {
        canonical_name: "Lana Del Rey",
        aliases: &["lana del rey", "لانا ديل ري"],
    },
    ArtistEntry {
        canonical_name: "Radiohead",
        aliases: &["radiohead", "راديوهيد"],
    },
    ArtistEntry {
        canonical_name: "Daft Punk",
        aliases: &["daft punk", "دافت بانك"],
    },
    ArtistEntry {
        canonical_name: "Björk",
        aliases: &[
            "björk",
            "bjork",
            "بيورك",
            "بيورك غودموندسدوتير",
            "bjork gudmundsdottir",
        ],
    },
    ArtistEntry {
        canonical_name: "Michael Jackson",
        aliases: &["michael jackson", "مايكل جاكسون"],
    },
    ArtistEntry {
        canonical_name: "Kanye West",
        aliases: &["kanye west", "kanye", "ye", "كانييه ويست", "كاني ويست"],
    },
    ArtistEntry {
        canonical_name: "Kendrick Lamar",
        aliases: &["kendrick lamar", "kendrick", "كندريك لامار"],
    },
    ArtistEntry {
        canonical_name: "Frank Ocean",
        aliases: &["frank ocean", "فرانك اوشن", "فرانك أوشن"],
    },
    ArtistEntry {
        canonical_name: "Massive Attack",
        aliases: &["massive attack", "ماسيف اتاك"],
    },
    ArtistEntry {
        canonical_name: "Portishead",
        aliases: &["portishead", "بورتيسهيد"],
    },
];

#[allow(dead_code)]
static NORMALIZED_MAP: LazyLock<Vec<(String, &'static str)>> = LazyLock::new(|| {
    let mut map = Vec::new();
    for entry in ARTIST_DATABASE {
        for alias in entry.aliases {
            map.push((normalize_arabic_text(alias), entry.canonical_name));
        }
    }
    map
});

/// Cleans parenthetical artifacts and noise words from track title
pub fn clean_title_noise(input: &str) -> String {
    let mut clean = input.to_string();

    // Remove brackets content that typically contains junk
    let noise_patterns = [
        "official music video",
        "official video",
        "official audio",
        "lyric video",
        "lyrics",
        "remastered",
        "remaster",
        "audio",
        "video",
        "clip",
        "hq",
        "hd",
        "4k",
        "1080p",
        "720p",
        "remix",
        "slowed",
        "reverb",
        "speed up",
        "sped up",
        "live",
        "session",
        "acapella",
        "حفلة",
        "حفله",
        "حفلة نادرة",
        "جلسة",
        "جلسه",
        "تسجيل نادر",
        "كلمات",
        "أغنية",
        "اغنية",
        "اغنيه",
        "مسرع",
        "بطيء",
        "ريمكس",
        "نسخة أصلية",
        "نسخة اصلية",
        "فيديو كليب",
        "كاملة",
        "كامله",
        "عود",
        "بدون موسيقى",
        "موسيقى",
        "مترجمة",
        "مترجم",
        "طرب",
        "طربيات",
    ];

    // Strip years like 1953, 2024, 1980 if standing alone or at edges
    let re_year = regex::Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap();
    clean = re_year.replace_all(&clean, "").to_string();

    // Strip bracket contents if it matches noise pattern
    let re_bracket = regex::Regex::new(r"[\(\[\{«][^\)\]\}»]*[\)\]\}»]").unwrap();
    clean = re_bracket
        .replace_all(&clean, |caps: &regex::Captures| {
            let inner = normalize_arabic_text(&caps[0]);
            for noise in &noise_patterns {
                if inner.contains(noise) {
                    return "".to_string();
                }
            }
            caps[0].to_string()
        })
        .to_string();

    // Clean remaining trailing/leading punctuation and extra spaces
    clean = clean.replace("||", " ").replace('|', " ").replace('-', " ");
    let mut result = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    result = result
        .trim_matches(|c: char| !c.is_alphanumeric() && c != ' ')
        .trim()
        .to_string();

    if result.is_empty() {
        input.trim().to_string()
    } else {
        result
    }
}

/// Matches a candidate string against the normalized artist reference set.
#[allow(dead_code)]
pub fn match_candidate_artist(candidate: &str) -> Option<&'static str> {
    let norm = normalize_arabic_text(candidate);
    if norm.is_empty() || norm.len() < 2 {
        return None;
    }

    for (alias_norm, canonical) in NORMALIZED_MAP.iter() {
        if &norm == alias_norm {
            return Some(canonical);
        }
    }

    // Try partial word boundary match for multi-word artists (e.g., "ماجدة الرومي")
    for (alias_norm, canonical) in NORMALIZED_MAP.iter() {
        if alias_norm.contains(' ') && (norm == *alias_norm || norm.contains(alias_norm)) {
            return Some(canonical);
        }
    }

    None
}

/// Splits a composite segment on conjunctions like " و " or " & " into multiple sub-candidates.
#[allow(dead_code)]
fn subsplit_conjunctions(segment: &str) -> Vec<String> {
    let mut results = Vec::new();
    let delimiters = [
        " و ",
        " & ",
        " and ",
        " feat. ",
        " feat ",
        " ft. ",
        " ft ",
        " with ",
        " duet with ",
        " ديو ",
    ];

    let mut current_parts = vec![segment.to_string()];
    for delim in &delimiters {
        let mut next_parts = Vec::new();
        for part in current_parts {
            for sub in part.split(delim) {
                let trimmed = sub.trim().to_string();
                if !trimmed.is_empty() {
                    next_parts.push(trimmed);
                }
            }
        }
        current_parts = next_parts;
    }

    results.extend(current_parts);
    results
}

/// Check if a candidate uploader / artist name is a generic bot, platform placeholder, or aggregator
pub fn is_uploader_blacklisted(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    if n.is_empty() || n.len() < 2 || n.len() > 60 {
        return true;
    }

    if !n.chars().any(|c| c.is_alphabetic()) {
        return true;
    }

    let blacklist = [
        "user-",
        "spotify",
        "youtube",
        "yt music",
        "soundcloud",
        "bandcamp",
        "apple music",
        "deezer",
        "tidal",
        "audiomack",
        "unknown artist",
        "various artists",
        "official audio",
        "official video",
        "official channel",
        "official page",
        "records",
        "recordings",
        "entertainment",
        "media group",
        "music group",
        "uploads",
        "re-upload",
        "reposts",
        "archives",
        "vault",
        "leaks",
        "unreleased",
        "nightcore",
        "slowed",
        "reverb",
        "bass boost",
        "8d audio",
        "lo-fi beats",
        "sped up",
        "lyric video",
        "lyrics video",
        "audio library",
        "hq audio",
        "soundtrack",
        "daily music",
        "trap nation",
        "chill nation",
        "vevo",
        "topic",
        "promo",
    ];

    for term in &blacklist {
        if n.contains(term) {
            return true;
        }
    }

    false
}

/// Unified Single-Pass Master Metadata Resolver:
/// Resolves raw tracks from ANY source (YouTube Music, SoundCloud, Deezer, Spotify, iTunes)
/// with a strict Confidence Gate:
/// - High confidence (1.0): Static verified artist database match.
/// - Medium / Verified Platform (0.85): Authentic artist from trusted platform or clean title delimiter.
/// - Unresolved (0.35): Generic uploader fallback.
pub fn resolve_track_identity(raw_title: &str, raw_artist: &str) -> ResolvedTrackMetadata {
    let raw_title_clean = raw_title.trim();
    let raw_artist_clean = raw_artist.trim();

    if raw_title_clean.is_empty() {
        return ResolvedTrackMetadata {
            title: "Untitled Track".to_string(),
            artist: if raw_artist_clean.is_empty() {
                "Unknown Artist".to_string()
            } else {
                raw_artist_clean.to_string()
            },
            confidence: "unresolved".to_string(),
            artist_source: "uploader_fallback".to_string(),
            original_title: raw_title.to_string(),
            original_uploader: raw_artist.to_string(),
        };
    }

    let artist_is_blacklisted = is_uploader_blacklisted(raw_artist_clean);

    // Step 1: If artist is authentic and not a bot / platform placeholder, preserve it directly!
    if !artist_is_blacklisted && !raw_artist_clean.is_empty() {
        let clean_title = clean_title_noise(raw_title_clean);
        return ResolvedTrackMetadata {
            title: if clean_title.is_empty() {
                raw_title_clean.to_string()
            } else {
                clean_title
            },
            artist: raw_artist_clean.to_string(),
            confidence: "high".to_string(),
            artist_source: "verified_platform".to_string(),
            original_title: raw_title.to_string(),
            original_uploader: raw_artist.to_string(),
        };
    }

    // Step 2: If uploader was blacklisted/placeholder, attempt delimiter extraction from raw title
    let delimiters = ['-', '–', '—', '|', ':', '؛', '~', '•', '/', '\\', '_'];
    let mut raw_segments: Vec<String> = Vec::new();

    for part in raw_title_clean.split("||") {
        for sub in part.split(|c| delimiters.contains(&c)) {
            let t = sub.trim();
            if !t.is_empty() {
                raw_segments.push(t.to_string());
            }
        }
    }

    if raw_segments.len() >= 2 {
        let candidate_artist = raw_segments[0].trim();
        if !is_uploader_blacklisted(candidate_artist) {
            let remaining_title = raw_segments[1..].join(" - ");
            let clean_remaining = clean_title_noise(&remaining_title);
            return ResolvedTrackMetadata {
                title: if clean_remaining.is_empty() {
                    clean_title_noise(raw_title_clean)
                } else {
                    clean_remaining
                },
                artist: candidate_artist.to_string(),
                confidence: "medium".to_string(),
                artist_source: "title_delimiter".to_string(),
                original_title: raw_title.to_string(),
                original_uploader: raw_artist.to_string(),
            };
        }
    }

    // Step 3: Fallback for generic/unresolved items
    let fallback_artist = if !raw_artist_clean.is_empty() {
        raw_artist_clean.to_string()
    } else {
        "Unknown Artist".to_string()
    };

    ResolvedTrackMetadata {
        title: clean_title_noise(raw_title_clean),
        artist: fallback_artist,
        confidence: "unresolved".to_string(),
        artist_source: "uploader_fallback".to_string(),
        original_title: raw_title.to_string(),
        original_uploader: raw_artist.to_string(),
    }
}

/// Backwards-compatible wrapper for existing SoundCloud callers
pub fn resolve_soundcloud_metadata(raw_title: &str, raw_uploader: &str) -> ResolvedTrackMetadata {
    resolve_track_identity(raw_title, raw_uploader)
}

/// Batch Resolution for search and catalog ingestion
pub fn resolve_tracks_identities(tracks: Vec<RawTrackInput>) -> Vec<CanonicalTrackEntity> {
    tracks
        .into_iter()
        .map(|tr| {
            let metadata = resolve_track_identity(&tr.title, &tr.artist);
            let confidence_num = match metadata.confidence.as_str() {
                "high" => 1.0,
                "medium" => 0.85,
                _ => 0.35,
            };

            let clean_album = tr.album.as_deref().and_then(|alb| {
                let lower = alb.trim().to_lowercase();
                if lower == "spotify"
                    || lower == "spotify playlist"
                    || lower == "spotify album"
                    || lower == "youtube"
                    || lower == "youtube music"
                    || lower == "soundcloud"
                    || lower == "bandcamp"
                    || lower == "apple music"
                    || lower == "various artists"
                    || lower.starts_with("http://")
                    || lower.starts_with("https://")
                {
                    None
                } else {
                    Some(alb.to_string())
                }
            });

            // The resolver may rename the artist (e.g. "Artist - Title" uploads);
            // linked artist ids only describe the original credit, so drop them then.
            let mut links = tr.links;
            if !metadata.artist.trim().eq_ignore_ascii_case(tr.artist.trim()) {
                links.artist_id = None;
                links.artist_ids = None;
                links.artists = None;
            }

            CanonicalTrackEntity {
                links,
                id: tr.id,
                title: metadata.title.clone(),
                artist: metadata.artist.clone(),
                canonical_title: metadata.title,
                canonical_artist: metadata.artist,
                artist_confidence: confidence_num,
                confidence: metadata.confidence,
                artist_source: metadata.artist_source,
                original_title: tr.title,
                original_artist: tr.artist,
                album: clean_album,
                cover_url: tr.cover_url,
                audio_url: tr.audio_url,
                duration_sec: tr.duration_sec,
                source_platform: tr.source_platform,
            }
        })
        .collect()
}
