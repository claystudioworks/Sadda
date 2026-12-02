//! Growing pause after repeated failures of one remote service.
//!
//! A provider that refuses us (Spotify's anonymous token now answers 403)
//! must not be asked again on every call: the app log showed 1,035 refused
//! Spotify token handshakes in three days, each costing two requests. After
//! a failure the caller skips the service for `base`, then 2x, 4x … up to
//! `max`; one success resets it.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Pause after `failures` consecutive failures: 0 → none, 1 → `base`,
/// doubling each time, never more than `max`.
pub(crate) fn delay_for(failures: u32, base: Duration, max: Duration) -> Duration {
    if failures == 0 {
        return Duration::ZERO;
    }
    let factor = 1u32
        .checked_shl(failures - 1)
        .filter(|f| *f != 0)
        .unwrap_or(u32::MAX);
    base.saturating_mul(factor).min(max)
}

#[derive(Debug, Default)]
struct State {
    failures: u32,
    until: Option<Instant>,
}

/// Failure counter + pause deadline for one service. `const`-constructible
/// so it can live in a `static`.
#[derive(Debug)]
pub(crate) struct Backoff {
    base: Duration,
    max: Duration,
    state: Mutex<State>,
}

impl Backoff {
    pub(crate) const fn new(base: Duration, max: Duration) -> Self {
        Self {
            base,
            max,
            state: Mutex::new(State {
                failures: 0,
                until: None,
            }),
        }
    }

    /// Time left in the current pause; `None` when the service may be asked.
    pub(crate) fn remaining(&self) -> Option<Duration> {
        self.lock()
            .until
            .and_then(|until| until.checked_duration_since(Instant::now()))
            .filter(|left| !left.is_zero())
    }

    /// Records a failure and returns the pause it starts.
    pub(crate) fn record_failure(&self) -> Duration {
        let mut s = self.lock();
        s.failures = s.failures.saturating_add(1);
        let delay = delay_for(s.failures, self.base, self.max);
        s.until = Some(Instant::now() + delay);
        delay
    }

    /// A success ends the pause and resets the count.
    pub(crate) fn record_success(&self) {
        *self.lock() = State::default();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: Duration = Duration::from_secs(60);

    #[test]
    fn delay_doubles_from_base_and_stops_at_max() {
        let (base, max) = (10 * MIN, 60 * MIN);
        assert_eq!(delay_for(0, base, max), Duration::ZERO);
        assert_eq!(delay_for(1, base, max), 10 * MIN);
        assert_eq!(delay_for(2, base, max), 20 * MIN);
        assert_eq!(delay_for(3, base, max), 40 * MIN);
        assert_eq!(delay_for(4, base, max), 60 * MIN);
        assert_eq!(delay_for(u32::MAX, base, max), 60 * MIN);
    }

    #[test]
    fn a_failure_pauses_and_a_success_resumes() {
        let b = Backoff::new(10 * MIN, 60 * MIN);
        assert_eq!(b.remaining(), None, "a fresh service may be asked");

        assert_eq!(b.record_failure(), 10 * MIN);
        let left = b.remaining().expect("paused after a failure");
        assert!(left <= 10 * MIN && left > 9 * MIN, "left = {left:?}");

        assert_eq!(b.record_failure(), 20 * MIN, "second failure doubles");

        b.record_success();
        assert_eq!(b.remaining(), None);
        assert_eq!(b.record_failure(), 10 * MIN, "success resets the count");
    }
}
