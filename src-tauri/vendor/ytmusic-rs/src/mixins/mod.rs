//! Mixins - feature modules implemented as `impl YTMusic` blocks, mirroring
//! `ytmusicapi/mixins/`.

pub mod browsing;
pub mod explore;
pub mod library;
pub mod playlists;
pub mod podcasts;
pub mod search;
pub mod uploads;
pub mod watch;

use crate::error::{Error, Result};

/// Validate a library sort order parameter.
pub(crate) fn validate_order_parameter(order: Option<&str>) -> Result<()> {
    const ORDERS: [&str; 3] = ["a_to_z", "z_to_a", "recently_added"];
    if let Some(o) = order {
        if !ORDERS.contains(&o) {
            return Err(Error::UserError(format!(
                "Invalid order provided. Please use one of the following orders or leave out the parameter: {}",
                ORDERS.join(", ")
            )));
        }
    }
    Ok(())
}

/// Returns request params belonging to a specific sorting order.
pub(crate) fn prepare_order_params(order: &str) -> &'static str {
    match order {
        "a_to_z" => "ggMGKgQIARAA",
        "z_to_a" => "ggMGKgQIARAB",
        "recently_added" => "ggMGKgQIABAB",
        _ => "",
    }
}

/// Map a rating to its like endpoint path.
pub(crate) fn prepare_like_endpoint(rating: &str) -> Result<&'static str> {
    match rating {
        "LIKE" => Ok("like/like"),
        "DISLIKE" => Ok("like/dislike"),
        "INDIFFERENT" => Ok("like/removelike"),
        _ => Err(Error::UserError(
            "Invalid rating provided. Use one of LIKE, DISLIKE or INDIFFERENT.".into(),
        )),
    }
}
