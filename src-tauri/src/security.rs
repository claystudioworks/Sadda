//! Small security helpers shared by the local servers this app spawns.
//!
//! Both the audio stream proxy and the embedded Hi-Fi admin API listen on
//! loopback only, but "loopback" is not a trust boundary: any other process on
//! the machine — and, for the proxy, a web page in the user's browser — can
//! reach 127.0.0.1. Both servers therefore require a per-process secret that a
//! third party cannot guess.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::OnceLock;

/// A per-process random hex token (128 bits of `RandomState` output, which std
/// seeds from the OS). Not dependency-backed crypto, but unguessable and
/// re-generated on every launch.
pub fn random_token() -> String {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| generate_hex(32)).clone()
}

/// Generate `hex_chars` lowercase hex characters of randomness.
pub fn generate_hex(hex_chars: usize) -> String {
    let mut out = String::with_capacity(hex_chars + 16);
    while out.len() < hex_chars {
        let mut hasher = RandomState::new().build_hasher();
        // Mix in a moving value and the current length so repeated calls in the
        // same microsecond cannot collide.
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        hasher.write_u64(nanos);
        hasher.write_u64(out.len() as u64);
        hasher.write_usize(&out as *const _ as usize);
        out.push_str(&format!("{:016x}", hasher.finish()));
    }
    out.truncate(hex_chars);
    out
}

/// Origins allowed to talk to the local loopback servers.
///
/// - `tauri://localhost` / `http(s)://tauri.localhost` are the packaged webview.
/// - `http://localhost:*` / `http://127.0.0.1:*` cover `tauri dev`, where the
///   webview is served by Vite on a loopback port.
pub fn is_allowed_origin(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    if o == "tauri://localhost" || o == "http://tauri.localhost" || o == "https://tauri.localhost" {
        return true;
    }
    if let Some(rest) = o.strip_prefix("http://") {
        let host = rest.split('/').next().unwrap_or("");
        if host.starts_with("localhost:") || host.starts_with("127.0.0.1:") {
            return true;
        }
    }
    false
}

/// True when a `Host:` header targets the loopback interface (DNS-rebinding guard).
pub fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    let name = h.split(':').next().unwrap_or("");
    name == "127.0.0.1" || name == "localhost" || name == "[::1]" || name == "::1"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_hex_and_unique_per_call() {
        let a = generate_hex(32);
        let b = generate_hex(32);
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b, "two tokens must not collide");
    }

    #[test]
    fn process_token_is_stable() {
        assert_eq!(random_token(), random_token());
    }

    #[test]
    fn origins() {
        assert!(is_allowed_origin("tauri://localhost"));
        assert!(is_allowed_origin("http://tauri.localhost"));
        assert!(is_allowed_origin("http://localhost:1420"));
        assert!(is_allowed_origin("http://127.0.0.1:5173"));
        assert!(!is_allowed_origin("https://evil.example"));
        assert!(!is_allowed_origin("http://localhost.evil.com"));
        assert!(!is_allowed_origin(""));
    }

    #[test]
    fn hosts() {
        assert!(is_loopback_host("127.0.0.1:28192"));
        assert!(is_loopback_host("localhost"));
        assert!(!is_loopback_host("evil.example:28192"));
        assert!(!is_loopback_host("127.0.0.1.evil.example"));
    }
}
