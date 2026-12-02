//! Continuation handling - mirrors `ytmusicapi/continuations.py`.

use crate::error::{Error, Result};
use crate::navigation::{nav_opt, Seg};
use crate::types::{JsonDict, JsonList};
use serde_json::{json, Value};

const CONTINUATION_TOKEN: &[Seg] = &[
    Seg::K("continuationItemRenderer"),
    Seg::K("continuationEndpoint"),
    Seg::K("continuationCommand"),
    Seg::K("token"),
];
const COMMAND_EXECUTOR_COMMANDS: &[Seg] = &[
    Seg::K("continuationItemRenderer"),
    Seg::K("continuationEndpoint"),
    Seg::K("commandExecutorCommand"),
    Seg::K("commands"),
];
pub const CONTINUATION_ITEMS: &[Seg] = &[
    Seg::K("onResponseReceivedActions"),
    Seg::I(0),
    Seg::K("appendContinuationItemsAction"),
    Seg::K("continuationItems"),
];

/// Extract a continuation token from the last item of a results list.
pub fn get_continuation_token(results: &JsonList) -> Option<String> {
    let last_result = results.last()?;

    if let Some(token) = nav_opt(last_result, CONTINUATION_TOKEN).and_then(|v| v.as_str()) {
        return Some(token.to_string());
    }

    // continuation tokens may be nested in a commandExecutorCommand list
    if let Some(commands) = nav_opt(last_result, COMMAND_EXECUTOR_COMMANDS).and_then(|v| v.as_array())
    {
        for command in commands {
            if nav_opt(command, &[Seg::K("continuationCommand"), Seg::K("request")])
                .and_then(|v| v.as_str())
                == Some("CONTINUATION_REQUEST_TYPE_BROWSE")
            {
                return nav_opt(command, &[Seg::K("continuationCommand"), Seg::K("token")])
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            }
        }
    }

    None
}

/// Follow 2025-style continuation tokens (used on the playlists page).
///
/// `request_func` receives `{"continuation": token}` merged into its request body.
pub async fn get_continuations_2025<R, Fut>(
    results: &JsonDict,
    limit: Option<usize>,
    mut request_func: R,
    parse_func: impl Fn(&JsonList) -> JsonList,
) -> Result<JsonList>
where
    R: FnMut(JsonDict) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let mut items: JsonList = Vec::new();

    let contents = results
        .get("contents")
        .and_then(|c| c.as_array())
        .ok_or_else(|| Error::Navigation("missing contents for continuation".into()))?;
    let mut continuation_token = get_continuation_token(contents);

    while let Some(token) = continuation_token {
        if let Some(l) = limit {
            if items.len() >= l {
                break;
            }
        }
        let body = json!({ "continuation": token }).as_object().cloned().unwrap();
        let response = request_func(body).await?;
        let Some(continuation_items) =
            nav_opt(&response, CONTINUATION_ITEMS).and_then(|v| v.as_array())
        else {
            break;
        };
        let parsed = parse_func(continuation_items);
        if parsed.is_empty() {
            break;
        }
        items.extend(parsed);
        continuation_token = get_continuation_token(continuation_items);
    }
    Ok(items)
}

/// Classic continuations: follow `results["continuations"]` until `limit`
/// (or all) items are gathered.
///
/// * `continuation_type` - e.g. `"musicShelfContinuation"`
/// * `ctoken_path` - rarely used specifier (`""` or `"Radio"`)
/// * `additional_params` - optional fixed params; otherwise derived from the shelf
#[allow(clippy::too_many_arguments)]
pub async fn get_continuations<R, Fut>(
    results: &JsonDict,
    continuation_type: &str,
    limit: Option<usize>,
    ctoken_path: &str,
    additional_params: Option<String>,
    mut request_func: R,
    parse_func: impl Fn(&JsonList) -> JsonList,
) -> Result<JsonList>
where
    R: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let _ = endpoint_marker();
    let mut items: JsonList = Vec::new();
    let mut results = results.clone();
    while results.get("continuations").is_some()
        && limit.map_or(true, |l| items.len() < l)
    {
        let params = match &additional_params {
            Some(p) => p.clone(),
            None => get_continuation_params(&results, ctoken_path)?,
        };
        let response = request_func(params).await?;
        let Some(new_results) = response
            .get("continuationContents")
            .and_then(|c| c.get(continuation_type))
            .cloned()
        else {
            break;
        };
        let contents = get_continuation_contents(&new_results, &parse_func);
        if contents.is_empty() {
            break;
        }
        items.extend(contents);
        results = new_results.as_object().cloned().unwrap_or_default();
    }
    Ok(items)
}

fn endpoint_marker() {}

/// Continuations with response validation and retries - mirrors
/// `get_validated_continuations`.
#[allow(clippy::too_many_arguments)]
pub async fn get_validated_continuations<R, Fut>(
    results: &JsonDict,
    continuation_type: &str,
    limit: usize,
    per_page: usize,
    ctoken_path: &str,
    mut request_func: R,
    parse_func: impl Fn(&JsonList) -> JsonList + Copy,
) -> Result<JsonList>
where
    R: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let mut items: JsonList = Vec::new();
    let mut results = results.clone();
    while results.get("continuations").is_some() && items.len() < limit {
        let additional_params = get_continuation_params(&results, ctoken_path)?;

        let parse_shelf = |raw_response: &Value| -> Result<(Value, JsonList)> {
            let shelf = raw_response
                .get("continuationContents")
                .and_then(|c| c.get(continuation_type))
                .ok_or_else(|| Error::Navigation("missing continuationContents".into()))?
                .clone();
            let parsed = get_continuation_contents(&shelf, &parse_func);
            Ok((shelf, parsed))
        };

        let current_count = items.len();
        let parsed_object =
            resend_request_until_parsed_response_is_valid(
                &mut request_func,
                additional_params,
                parse_shelf,
                |parsed: &(Value, JsonList)| validate_response(parsed, per_page, limit, current_count),
                3,
            )
            .await?;
        results = parsed_object.0.as_object().cloned().unwrap_or_default();
        items.extend(parsed_object.1);
    }
    Ok(items)
}

pub fn get_continuation_params(results: &JsonDict, ctoken_path: &str) -> Result<String> {
    let ctoken = results
        .get("continuations")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get(format!("next{ctoken_path}ContinuationData")))
        .and_then(|c| c.get("continuation"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| Error::Navigation("missing continuation data".into()))?;
    Ok(get_continuation_string(ctoken))
}

pub(crate) fn get_reloadable_continuation_params(results: &JsonDict) -> Result<String> {
    let ctoken = results
        .get("continuations")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("reloadContinuationData"))
        .and_then(|c| c.get("continuation"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| Error::Navigation("missing reloadable continuation data".into()))?;
    Ok(get_continuation_string(ctoken))
}

/// Returns the continuation string used in the continuation request.
fn get_continuation_string(ctoken: &str) -> String {
    format!("&ctoken={ctoken}&continuation={ctoken}")
}

pub fn get_continuation_contents(
    continuation: &Value,
    parse_func: &impl Fn(&JsonList) -> JsonList,
) -> JsonList {
    for term in ["contents", "items"] {
        if let Some(list) = continuation.get(term).and_then(|v| v.as_array()) {
            return parse_func(list);
        }
    }
    Vec::new()
}

type ParsedShelf = (Value, JsonList);

async fn resend_request_until_parsed_response_is_valid<R, Fut>(
    request_func: &mut R,
    request_additional_params: String,
    parse_func: impl Fn(&Value) -> Result<ParsedShelf>,
    validate_func: impl Fn(&ParsedShelf) -> bool,
    max_retries: u32,
) -> Result<ParsedShelf>
where
    R: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let response = request_func(request_additional_params.clone()).await?;
    let mut parsed_object = parse_func(&response)?;
    let mut retry_counter = 0;
    while !validate_func(&parsed_object) && retry_counter < max_retries {
        let response = request_func(request_additional_params.clone()).await?;
        if let Ok(attempt) = parse_func(&response) {
            if attempt.1.len() > parsed_object.1.len() {
                parsed_object = attempt;
            }
        }
        retry_counter += 1;
    }
    Ok(parsed_object)
}

fn validate_response(parsed: &ParsedShelf, per_page: usize, limit: usize, current_count: usize) -> bool {
    let remaining_items_count = limit.saturating_sub(current_count);
    let expected_items_count = per_page.min(remaining_items_count);

    // response is invalid if it has fewer items than the minimal expected count
    parsed.1.len() >= expected_items_count
}
