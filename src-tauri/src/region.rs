//! Region / locale for InnerTube — Sonora port (P5).
//!
//! Sonora hardcodes `hl=en, gl=US` inside its `ytmusic-rs` fork (see
//! inspection report). Sadda does the same today in
//! `YtMusicEngine::innertube_context()`. This module makes the pair
//! **dynamic per country** so home / charts / mixes / moods-and-genres follow
//! the user instead of always returning US content.
//!
//! Precedence: explicit override (settings UI / `SADDA_REGION`) → OS locale
//! (`LANG`/`LC_ALL`, e.g. `ar_LB`, `fr-FR`) → `en/US` fallback.
//!
//! `hl` = 2-letter language (YouTube `hl`), `gl` = 2-letter territory
//! (YouTube `gl`). `utc_offset_minutes` mirrors the web client so geo logic
//! keys correctly (Sonora's fork hardcodes 0).

use serde_json::Value;
use std::sync::{LazyLock, RwLock};

static OVERRIDE: LazyLock<RwLock<Option<(String, String)>>> = LazyLock::new(|| RwLock::new(None));

/// Set an explicit region from the frontend settings page.
/// Pass e.g. `("ar", "LB")`, `("en", "US")`, `("fr", "FR")`.
pub fn set_region(hl: String, gl: String) {
    let hl = hl.trim().to_lowercase();
    let gl = gl.trim().to_uppercase();
    if hl.is_empty() || gl.is_empty() {
        return;
    }
    if let Ok(mut slot) = OVERRIDE.write() {
        *slot = Some((hl, gl));
    }
}

/// Clear an explicit region override (back to automatic detection:
/// override → SADDA_REGION → OS locale).
pub fn clear_override() {
    if let Ok(mut slot) = OVERRIDE.write() {
        *slot = None;
    }
}

fn override_region() -> Option<(String, String)> {
    if let Ok(slot) = OVERRIDE.read() {
        return slot.clone();
    }
    None
}

fn env_region() -> Option<(String, String)> {
    if let Ok(v) = std::env::var("SADDA_REGION") {
        // Accepted: "ar-LB", "ar_LB", "ar/LB", "LB", "ar"
        let clean = v.trim().replace('_', "-").replace('/', "-");
        let mut parts = clean.split('-').filter(|s| !s.is_empty());
        let first = parts.next()?.trim().to_string();
        let second = parts.next().map(|s| s.trim().to_string());
        if first.len() == 2 && second.is_none() {
            // Bare territory like "LB" → hl from locale, gl = LB
            let (hl, _) = os_locale();
            return Some((hl, first.to_uppercase()));
        }
        if first.len() == 2 {
            let hl = first.to_lowercase();
            let gl = second
                .filter(|s| s.len() == 2)
                .map(|s| s.to_uppercase())
                .unwrap_or_else(|| country_for_lang(&hl).to_string());
            return Some((hl, gl));
        }
    }
    None
}

/// Map a lowercased 2- or 3-letter language token to a 2-letter hl code.
/// Crude mapping for common cases; unknown 3-letter codes keep the first
/// two CHARACTERS - byte slicing panicked on single 3-byte chars from a
/// mis-set locale (LANG=中.UTF-8) during startup region detection.
fn lang_to_hl(lang: &str) -> String {
    if lang.len() == 2 {
        return lang.to_string();
    }
    match lang {
        "ara" => "ar".to_string(),
        "eng" => "en".to_string(),
        "fra" | "fre" => "fr".to_string(),
        "deu" | "ger" => "de".to_string(),
        "spa" => "es".to_string(),
        _ => lang.chars().take(2).collect(),
    }
}

#[cfg(windows)]
fn windows_locale() -> Option<(String, String)> {
    use windows_sys::Win32::Globalization::{
        GetGeoInfoW, GetUserDefaultLocaleName, GetUserGeoID, GEOCLASS_NATION, GEO_ISO2,
    };

    let mut locale = [0u16; 85];
    let locale_len = unsafe { GetUserDefaultLocaleName(locale.as_mut_ptr(), locale.len() as i32) };
    let locale_name = if locale_len > 0 {
        String::from_utf16_lossy(&locale[..locale_len as usize - 1])
    } else {
        String::new()
    };
    let hl = locale_name.split('-').next().filter(|s| s.len() == 2).unwrap_or("en").to_lowercase();

    let geo_id = unsafe { GetUserGeoID(GEOCLASS_NATION) };
    let mut country = [0u16; 4];
    let country_len = unsafe {
        GetGeoInfoW(geo_id, GEO_ISO2, country.as_mut_ptr(), country.len() as i32, 0)
    };
    let gl = if country_len > 0 {
        String::from_utf16_lossy(&country[..country_len as usize - 1]).to_uppercase()
    } else {
        locale_name.split('-').nth(1).unwrap_or("US").to_uppercase()
    };
    Some((hl, gl))
}

fn os_locale() -> (String, String) {
    #[cfg(windows)]
    if let Some(region) = windows_locale() {
        return region;
    }
    for key in ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"] {
        if let Ok(v) = std::env::var(key) {
            let v = v.trim().replace('_', "-");
            if v.is_empty() {
                continue;
            }
            // "ar_LB.UTF-8" → ["ar","LB.UTF-8"] ; "fr-FR" → ["fr","FR"]
            let mut parts = v.split(['-', '.']).filter(|s| !s.is_empty());
            if let Some(lang) = parts.next() {
                let lang = lang.to_lowercase();
                if lang.len() == 2 || lang.len() == 3 {
                    let hl = lang_to_hl(&lang);
                    let gl = parts
                        .next()
                        .filter(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()))
                        .map(|s| s.to_uppercase())
                        .unwrap_or_else(|| country_for_lang(&hl).to_string());
                    return (hl, gl);
                }
            }
        }
    }
    ("en".to_string(), "US".to_string())
}

fn country_for_lang(hl: &str) -> &str {
    match hl {
        "ar" => "LB",
        "de" => "DE",
        "es" => "ES",
        "fr" => "FR",
        "it" => "IT",
        "pt" => "BR",
        "ru" => "RU",
        "uk" => "UA",
        "pl" => "PL",
        "id" => "ID",
        "ja" => "JP",
        _ => "US",
    }
}

/// Current `(hl, gl)`.
pub fn current() -> (String, String) {
    if let Some(o) = override_region() {
        return o;
    }
    if let Some(e) = env_region() {
        return e;
    }
    os_locale()
}

#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn hl() -> String {
    current().0
}

pub fn gl() -> String {
    current().1
}

/// Sonora-matching InnerTube context with dynamic `hl`/`gl`.
/// Drop-in replacement for `YtMusicEngine::innertube_context()`.
pub fn innertube_context() -> Value {
    let (hl, gl) = current();
    serde_json::json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": "1.20250715.01.00",
            "hl": hl,
            "gl": gl,
            "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        }
    })
}

/// Legacy fixed US context (for A/B comparisons / debugging).
#[allow(dead_code)]
pub fn innertube_context_us() -> Value {
    serde_json::json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": "1.20250715.01.00",
            "hl": "en",
            "gl": "US",
            "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        }
    })
}

#[cfg(test)]
mod tests {
    use super::lang_to_hl;

    #[test]
    fn lang_to_hl_known_mappings() {
        assert_eq!(lang_to_hl("en"), "en");
        assert_eq!(lang_to_hl("ara"), "ar");
        assert_eq!(lang_to_hl("fre"), "fr");
        assert_eq!(lang_to_hl("zzz"), "zz");
    }

    #[test]
    fn lang_to_hl_never_panics_on_multibyte_tokens() {
        // LANG=中.UTF-8 yields the 3-byte single-char token "中"; the old
        // byte slice [..2] panicked during startup region detection.
        assert_eq!(lang_to_hl("中"), "中");
    }
}
