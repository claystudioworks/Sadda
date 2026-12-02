use std::sync::Arc;
use std::sync::OnceLock;
use std::time::Duration;

use chrono::Utc;
use moka::future::Cache;
use reqwest::Client;
use serde_json::Value;
use sqlx::SqlitePool;
use tokio::sync::Mutex;

use crate::account_manager::{AccountManager, AccountState};
use crate::error::AppError;

/// First pause after a refresh that could not reach Tidal (or got a 5xx).
const REFRESH_BACKOFF_BASE: Duration = Duration::from_secs(30);
/// Longest pause between attempts for an account that keeps failing.
const REFRESH_BACKOFF_MAX: Duration = Duration::from_secs(30 * 60);

/// Pause before the next refresh after `failures` consecutive failures:
/// 0 → none, then 30 s doubling up to 30 min.
fn refresh_delay(failures: u32) -> Duration {
    if failures == 0 {
        return Duration::ZERO;
    }
    let factor = 1u32
        .checked_shl(failures - 1)
        .filter(|f| *f != 0)
        .unwrap_or(u32::MAX);
    REFRESH_BACKOFF_BASE
        .saturating_mul(factor)
        .min(REFRESH_BACKOFF_MAX)
}

#[derive(Debug, Clone, Copy)]
struct RefreshFailure {
    failures: u32,
    until: std::time::Instant,
}

pub struct TokenManager {
    db: Option<SqlitePool>,
    #[allow(dead_code)]
    token_cache: Cache<String, (String, i64)>,
    refresh_lock: Mutex<String>,
    account_manager: OnceLock<Arc<AccountManager>>,
    /// Accounts whose refresh keeps failing at the transport level or with a
    /// 5xx. Those were retried by every request and every 5-min pre-warm:
    /// 1,342 failed refreshes in three days for one unreachable account.
    refresh_failures: std::sync::Mutex<std::collections::HashMap<String, RefreshFailure>>,
}

impl TokenManager {
    pub fn new(db: Option<SqlitePool>) -> Self {
        Self {
            db,
            token_cache: Cache::builder()
                .time_to_live(Duration::from_secs(3600))
                .max_capacity(100)
                .build(),
            refresh_lock: Mutex::new(String::new()),
            account_manager: OnceLock::new(),
            refresh_failures: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }

    /// Time left before `account_id` may try a refresh again, if paused.
    fn refresh_paused_for(&self, account_id: &str) -> Option<Duration> {
        let map = self.refresh_failures.lock().unwrap_or_else(|e| e.into_inner());
        map.get(account_id)
            .and_then(|f| f.until.checked_duration_since(std::time::Instant::now()))
            .filter(|left| !left.is_zero())
    }

    /// Counts a failed refresh and returns the pause it starts.
    fn note_refresh_failure(&self, account_id: &str) -> Duration {
        let mut map = self.refresh_failures.lock().unwrap_or_else(|e| e.into_inner());
        let failures = map
            .get(account_id)
            .map_or(1, |f| f.failures.saturating_add(1));
        let delay = refresh_delay(failures);
        map.insert(
            account_id.to_string(),
            RefreshFailure {
                failures,
                until: std::time::Instant::now() + delay,
            },
        );
        delay
    }

    fn note_refresh_success(&self, account_id: &str) {
        self.refresh_failures
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(account_id);
    }

    pub fn set_account_manager(&self, am: Arc<AccountManager>) {
        let _ = self.account_manager.set(am);
    }

    pub async fn get_token(
        &self,
        account: &AccountState,
        http_client: &Client,
    ) -> Result<String, AppError> {
        {
            let access_token = account.access_token.read().await;
            let expires_at = account.token_expires_at.load(std::sync::atomic::Ordering::Relaxed);
            if let Some(token) = access_token.as_ref() {
                if Utc::now().timestamp() < expires_at && !token.is_empty() {
                    return Ok(token.clone());
                }
            }
        }

        self.refresh_token(account, http_client).await
    }

    pub async fn refresh_token(
        &self,
        account: &AccountState,
        http_client: &Client,
    ) -> Result<String, AppError> {
        let _guard = self.refresh_lock.lock().await;

        {
            let access_token = account.access_token.read().await;
            let expires_at = account.token_expires_at.load(std::sync::atomic::Ordering::Relaxed);
            if let Some(token) = access_token.as_ref() {
                if Utc::now().timestamp() < expires_at && !token.is_empty() {
                    return Ok(token.clone());
                }
            }
        }

        // An account that keeps failing waits out its pause instead of
        // hitting auth.tidal.com on every request.
        if let Some(left) = self.refresh_paused_for(&account.id) {
            return Err(AppError::ServiceUnavailable(format!(
                "Tidal token refresh for {} paused for {}s after repeated failures",
                account.label,
                left.as_secs()
            )));
        }

        let res = http_client
            .post("https://auth.tidal.com/v1/oauth2/token")
            .form(&[
                ("client_id", account.client_id.as_str()),
                ("refresh_token", account.refresh_token.as_str()),
                ("grant_type", "refresh_token"),
                ("scope", "r_usr+w_usr+w_sub"),
            ])
            .basic_auth(&account.client_id, Some(&account.client_secret))
            .send()
            .await
            .map_err(|e| {
                // reqwest's Display hides the transport cause ("error sending
                // request for url …"); walk the source chain so the real
                // reason (DNS, TLS, h2 ALPN, reset, proxy) reaches the log.
                let mut chain = String::new();
                let mut src: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(&e);
                while let Some(s) = src {
                    chain.push_str(" -> ");
                    chain.push_str(&s.to_string());
                    src = s.source();
                }
                let pause = self.note_refresh_failure(&account.id);
                tracing::warn!(
                    "Token refresh send failed for account {}: is_connect={} is_timeout={} is_request={} error={}{} — next attempt in {}s",
                    account.label,
                    e.is_connect(),
                    e.is_timeout(),
                    e.is_request(),
                    e,
                    chain,
                    pause.as_secs()
                );
                AppError::from(e)
            })?;

        let status_code = res.status().as_u16();
        if status_code == 400 || status_code == 401 || status_code == 403 {
            let error_data: Value = res.json().await.unwrap_or_default();
            let err_msg = error_data
                .get("error_description")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown auth error");
            tracing::warn!(
                "Refresh token rejected for account {} ({}): {} — deactivating",
                account.label, status_code, err_msg
            );
            account.is_active.store(false, std::sync::atomic::Ordering::Relaxed);
            if let Some(am) = self.account_manager.get() {
                let _ = am.set_account_active(&account.id, false).await;
            }
            // Deactivated: it is skipped from now on, no pause needed.
            self.note_refresh_success(&account.id);
            return Err(AppError::Unauthorized(format!("Tidal Auth Error: {}", err_msg)));
        }

        let status = res.status();
        if !status.is_success() {
            let pause = self.note_refresh_failure(&account.id);
            tracing::warn!(
                "Token refresh for account {} failed with {} — next attempt in {}s",
                account.label,
                status,
                pause.as_secs()
            );
            return Err(AppError::UpstreamError(
                status,
                format!("Token refresh failed with status {}", status),
            ));
        }

        let data: Value = res.json().await?;
        let new_token = data
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Internal("No access_token in response".into()))?
            .to_string();
        let expires_in = data
            .get("expires_in")
            .and_then(|v| v.as_i64())
            .unwrap_or(3600);
        let expires_at = Utc::now().timestamp() + expires_in - 60;

        *account.access_token.write().await = Some(new_token.clone());
        account
            .token_expires_at
            .store(expires_at, std::sync::atomic::Ordering::Relaxed);

        if let Some(db) = &self.db {
            let now = Utc::now().timestamp();
            let _ = sqlx::query(
                "INSERT INTO tokens (account_id, access_token, expires_at, refreshed_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(account_id) DO UPDATE SET access_token = excluded.access_token, expires_at = excluded.expires_at, refreshed_at = excluded.refreshed_at",
            )
            .bind(&account.id)
            .bind(&new_token)
            .bind(expires_at)
            .bind(now)
            .execute(db)
            .await;
        }

        self.note_refresh_success(&account.id);
        Ok(new_token)
    }

    pub async fn prewarm_all(&self, manager: &AccountManager, http_client: &Client) {
        let accounts = manager.list_accounts().await;
        tracing::debug!("Pre-warming tokens for {} accounts", accounts.len());

        for account in &accounts {
            let is_active = account.is_active.load(std::sync::atomic::Ordering::Relaxed);
            if !is_active {
                continue;
            }

            let expires_at = account.token_expires_at.load(std::sync::atomic::Ordering::Relaxed);
            let now = Utc::now().timestamp();

            if expires_at > now + 120 {
                continue;
            }
            // Paused after failures: the pause, not the 5-min loop, decides
            // when to try again (and the failure was already logged).
            if self.refresh_paused_for(&account.id).is_some() {
                continue;
            }

            tokio::time::sleep(Duration::from_millis(
                rand::random::<u64>() % 3000 + 500,
            ))
            .await;

            match self.refresh_token(account, http_client).await {
                Ok(_token) => {
                    tracing::info!(
                        "Pre-warmed token for account {} (expires at {})",
                        account.label,
                        account
                            .token_expires_at
                            .load(std::sync::atomic::Ordering::Relaxed)
                    );
                }
                Err(e) => {
                    tracing::warn!("Failed to pre-warm token for {}: {:?}", account.label, e);
                }
            }
        }
    }

    pub async fn start_prewarm_loop(
        self: Arc<Self>,
        manager: Arc<AccountManager>,
        http_client: Arc<Client>,
    ) {
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(300)).await;
                self.prewarm_all(&manager, &http_client).await;
            }
        });
    }
}

#[cfg(test)]
mod refresh_backoff_tests {
    use super::*;

    #[test]
    fn delay_doubles_from_30s_and_stops_at_30min() {
        assert_eq!(refresh_delay(0), Duration::ZERO);
        assert_eq!(refresh_delay(1), Duration::from_secs(30));
        assert_eq!(refresh_delay(2), Duration::from_secs(60));
        assert_eq!(refresh_delay(3), Duration::from_secs(120));
        assert_eq!(refresh_delay(7), Duration::from_secs(30 * 60));
        assert_eq!(refresh_delay(u32::MAX), Duration::from_secs(30 * 60));
    }

    #[test]
    fn failing_account_is_paused_per_account_until_a_success() {
        let tm = TokenManager::new(None);
        assert!(tm.refresh_paused_for("a").is_none());

        assert_eq!(tm.note_refresh_failure("a"), Duration::from_secs(30));
        assert!(tm.refresh_paused_for("a").is_some(), "a is paused");
        assert!(tm.refresh_paused_for("b").is_none(), "other accounts are not");

        assert_eq!(tm.note_refresh_failure("a"), Duration::from_secs(60));

        tm.note_refresh_success("a");
        assert!(tm.refresh_paused_for("a").is_none());
        assert_eq!(tm.note_refresh_failure("a"), Duration::from_secs(30));
    }
}
