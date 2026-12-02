use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;
use tracing::info;

use crate::account_manager::AccountManager;
use crate::error::AppError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct DeviceAuthorization {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: String,
    interval: i64,
    expires_in: i64,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct TokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: i64,
    token_type: String,
    user: UserInfo,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct UserInfo {
    #[serde(rename = "userId")]
    user_id: String,
    #[serde(default)]
    country_code: String,
}

pub async fn run_setup(
    account_manager: &AccountManager,
    http_client: &Client,
) -> Result<(), AppError> {
    let creds = crate::credentials::resolve()?;
    let auth_resp: DeviceAuthorization = http_client
        .post("https://auth.tidal.com/v1/oauth2/device_authorization")
        .form(&[("client_id", creds.auth_client_id.as_str()), ("scope", "r_usr+w_usr+w_sub")])
        .send()
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("Device auth request failed: {}", e)))?
        .json()
        .await
        .map_err(|e| AppError::ServiceUnavailable(format!("Device auth parse failed: {}", e)))?;

    let url = &auth_resp.verification_uri_complete;
    let device_code = &auth_resp.device_code;

    let full_url = if url.starts_with("http") {
        url.clone()
    } else {
        format!("https://{}", url)
    };

    info!("========================================================");
    info!("  TIDAL AUTHORIZATION REQUIRED");
    info!("  Open this URL in your browser to authorize:");
    info!("  {}", full_url);
    info!("========================================================");

    let deadline = tokio::time::Instant::now() + Duration::from_secs(600);

    let token_resp: TokenResponse = loop {
        if tokio::time::Instant::now() > deadline {
            return Err(AppError::Timeout);
        }

        tokio::time::sleep(Duration::from_secs(5)).await;

        let res = http_client
            .post("https://auth.tidal.com/v1/oauth2/token")
            .form(&[
                ("client_id", creds.auth_client_id.as_str()),
                ("scope", "r_usr+w_usr+w_sub"),
                ("device_code", device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ])
            .basic_auth(creds.auth_client_id.as_str(), Some(creds.auth_client_secret.as_str()))
            .send()
            .await
            .map_err(|e| AppError::ServiceUnavailable(format!("Token poll failed: {}", e)))?;

        if res.status().is_success() {
            break res
                .json()
                .await
                .map_err(|e| AppError::ServiceUnavailable(format!("Token parse failed: {}", e)))?;
        }
    };

    let refresh_token = token_resp.refresh_token;
    let user_id = token_resp.user.user_id;

    account_manager
        .add_account(
            format!("Tidal Account ({})", user_id),
            creds.request_client_id.clone(),
            creds.request_client_secret.clone(),
            refresh_token,
            Some(user_id.to_string()),
        )
        .await?;

    info!("Tidal account {} added successfully", user_id);
    Ok(())
}
