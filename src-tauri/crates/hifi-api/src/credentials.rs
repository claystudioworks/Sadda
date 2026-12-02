//! Tidal application credentials (client id/secret pairs used by the device
//! authorization flow and for newly added accounts).
//!
//! Nothing is compiled into the binary. Credentials come from, in order:
//! 1. [`configure`], called by the host app with values the user entered;
//! 2. the `TIDAL_AUTH_CLIENT_ID`, `TIDAL_AUTH_CLIENT_SECRET`,
//!    `TIDAL_REQUEST_CLIENT_ID` and `TIDAL_REQUEST_CLIENT_SECRET` env vars.
//!
//! When neither is set, device setup fails with a clear error instead of
//! silently using someone else's app credentials.

use std::sync::RwLock;

use crate::error::AppError;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TidalAppCredentials {
    pub auth_client_id: String,
    pub auth_client_secret: String,
    pub request_client_id: String,
    pub request_client_secret: String,
}

impl TidalAppCredentials {
    fn is_complete(&self) -> bool {
        !self.auth_client_id.is_empty()
            && !self.auth_client_secret.is_empty()
            && !self.request_client_id.is_empty()
            && !self.request_client_secret.is_empty()
    }
}

static CONFIGURED: RwLock<Option<TidalAppCredentials>> = RwLock::new(None);

/// Set (or clear, with `None`) the runtime credentials. Incomplete sets are
/// treated as absent.
pub fn configure(creds: Option<TidalAppCredentials>) {
    if let Ok(mut slot) = CONFIGURED.write() {
        *slot = creds.filter(TidalAppCredentials::is_complete);
    }
}

fn from_env() -> TidalAppCredentials {
    let var = |k: &str| std::env::var(k).unwrap_or_default().trim().to_string();
    TidalAppCredentials {
        auth_client_id: var("TIDAL_AUTH_CLIENT_ID"),
        auth_client_secret: var("TIDAL_AUTH_CLIENT_SECRET"),
        request_client_id: var("TIDAL_REQUEST_CLIENT_ID"),
        request_client_secret: var("TIDAL_REQUEST_CLIENT_SECRET"),
    }
}

/// The credentials to use right now, or an error explaining how to set them.
pub fn resolve() -> Result<TidalAppCredentials, AppError> {
    if let Some(c) = CONFIGURED.read().ok().and_then(|g| g.clone()) {
        return Ok(c);
    }
    let env = from_env();
    if env.is_complete() {
        return Ok(env);
    }
    Err(AppError::ServiceUnavailable(
        "Tidal app credentials are not configured. Enter them in Settings → Sources → HiFi, \
         or set TIDAL_AUTH_CLIENT_ID, TIDAL_AUTH_CLIENT_SECRET, TIDAL_REQUEST_CLIENT_ID and \
         TIDAL_REQUEST_CLIENT_SECRET."
            .into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn full() -> TidalAppCredentials {
        TidalAppCredentials {
            auth_client_id: "a".into(),
            auth_client_secret: "b".into(),
            request_client_id: "c".into(),
            request_client_secret: "d".into(),
        }
    }

    #[test]
    fn configured_values_win_and_incomplete_sets_are_ignored() {
        configure(Some(full()));
        assert_eq!(resolve().unwrap(), full());

        configure(Some(TidalAppCredentials { auth_client_id: "x".into(), ..Default::default() }));
        // Incomplete config is dropped; env is unset in tests, so resolution fails.
        if from_env().is_complete() {
            return;
        }
        assert!(resolve().is_err());
        configure(None);
    }
}
