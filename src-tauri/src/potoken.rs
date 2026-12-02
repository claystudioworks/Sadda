//! Non-blocking PO-token hand-off — Sonora port (P2).
//!
//! Direct port of Sonora `crates/music/src/potoken.rs` semantics without any
//! GPUI dependency:
//!   - `token(binding)` NEVER blocks playback: it records the demand and
//!     returns the cached token (if fresh), else `None` so the caller falls
//!     back to a cold-start / guest path.
//!   - `give(binding, token)` is fed by whatever minter exists today (the
//!     existing `rustypipe-botguard` sidecar, later a hidden webview like
//!     Sonora's `state/src/potoken.rs` + `potoken.js` BotGuard interceptor).
//!   - `failed(binding)` applies exponential backoff so a broken minter
//!     doesn't spin.
//!
//! Constants mirror Sonora: `KEEP = 6h`, `SOONEST = 5s`, `SLOWEST = 5min`.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const KEEP: Duration = Duration::from_secs(6 * 60 * 60);
const SOONEST: Duration = Duration::from_secs(5);
const SLOWEST: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone)]
struct Entry {
    token: Option<String>,
    updated_at: Instant,
    failures: u32,
    wanted_at: Option<Instant>,
}

static TABLE: LazyLock<Mutex<HashMap<String, Entry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn hold(failures: u32) -> Duration {
    // Exponential backoff, doubling, capped at SLOWEST (Sonora `hold()`).
    let mut secs = SOONEST.as_secs().saturating_mul(1 << failures.min(6));
    if secs > SLOWEST.as_secs() {
        secs = SLOWEST.as_secs();
    }
    Duration::from_secs(secs)
}

/// Non-blocking token fetch. Returns a fresh cached token or `None` and
/// records demand for the background minter.
pub fn token(binding: &str) -> Option<String> {
    let mut table = TABLE.lock().ok()?;
    let entry = table.entry(binding.to_string()).or_insert(Entry {
        token: None,
        updated_at: Instant::now(),
        failures: 0,
        wanted_at: None,
    });
    entry.wanted_at = Some(Instant::now());
    match (&entry.token, entry.updated_at.elapsed()) {
        (Some(t), age) if age < KEEP => Some(t.clone()),
        _ => None,
    }
}

/// True when some playback recently asked for this binding and no fresh
/// token exists — the sidecar poll loop uses this to avoid useless mints.
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn wanted(binding: &str) -> bool {
    let table = match TABLE.lock() {
        Ok(t) => t,
        Err(_) => return false,
    };
    match table.get(binding) {
        Some(e) => {
            if let Some(t) = &e.token {
                if e.updated_at.elapsed() < KEEP && !t.is_empty() {
                    return false;
                }
            }
            match e.wanted_at {
                Some(w) => w.elapsed() < KEEP,
                None => false,
            }
        }
        None => false,
    }
}

/// Feed a freshly minted token (called by `PotSidecar` poll / webview).
pub fn give(binding: &str, token_value: String) {
    if let Ok(mut table) = TABLE.lock() {
        table.insert(
            binding.to_string(),
            Entry {
                token: Some(token_value),
                updated_at: Instant::now(),
                failures: 0,
                wanted_at: None,
            },
        );
    }
}

/// Record a mint failure (backoff).
#[allow(dead_code)] // D3(audit): kept API surface/scaffolding, not dead by mistake.
pub fn failed(binding: &str) {
    if let Ok(mut table) = TABLE.lock() {
        let entry = table.entry(binding.to_string()).or_insert(Entry {
            token: None,
            updated_at: Instant::now(),
            failures: 0,
            wanted_at: None,
        });
        entry.failures = entry.failures.saturating_add(1);
        entry.updated_at = Instant::now();
        let _ = hold(entry.failures);
    }
}

/// How long the minter should wait before retrying this binding.
#[allow(dead_code)]
pub fn retry_in(binding: &str) -> Duration {
    let table = match TABLE.lock() {
        Ok(t) => t,
        Err(_) => return SOONEST,
    };
    match table.get(binding) {
        Some(e) => hold(e.failures),
        None => SOONEST,
    }
}

/// Drop every cached token after YouTube rejected a stream URL that may
/// have been minted with one (HTTP 403 from googlevideo). Without this,
/// `token()` kept serving the rejected token for up to `KEEP` (6h), so each
/// re-resolve produced another URL that failed the same way. The next
/// `token()` call returns `None` and records demand, so the minter makes a
/// fresh token while playback uses the guest path.
pub fn invalidate_all() {
    if let Ok(mut table) = TABLE.lock() {
        for entry in table.values_mut() {
            entry.token = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Failure class: PO token expiry. A token YouTube rejected must not be
    // served again; the next caller gets `None` (guest path + new mint).
    #[test]
    fn invalidate_all_stops_serving_a_rejected_token() {
        let binding = "test-binding-invalidate";
        give(binding, "tok".to_string());
        assert_eq!(token(binding).as_deref(), Some("tok"));
        invalidate_all();
        assert_eq!(token(binding), None);
        // Demand is recorded, so the minter knows to produce a new one.
        assert!(wanted(binding));
    }
}
