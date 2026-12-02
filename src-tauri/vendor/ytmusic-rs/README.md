# ytmusicapi (Rust)

An unofficial **Rust port of [sigma67/ytmusicapi](https://github.com/sigma67/ytmusicapi)** —
an API wrapper for YouTube Music (private InnerTube API). It emulates requests made by
the YouTube Music web client and permits both authenticated and non-authenticated use.

## Status

This is a faithful port of the library's core architecture:

| Component            | Python original        | Rust port                          |
| -------------------- | ---------------------- | ---------------------------------- |
| InnerTube client     | `ytmusic.py`           | `src/ytmusic.rs`                   |
| Browser auth         | `auth/browser.py`      | `src/auth/mod.rs`                  |
| OAuth device flow    | `auth/oauth/`          | `src/auth/mod.rs` (`OAuthCredentials`) |
| Navigation helpers   | `navigation.py`        | `src/navigation.rs`                |
| Continuations        | `continuations.py`     | `src/continuations.rs`             |
| Search mixin         | `mixins/search.py`     | `src/mixins/search.rs`             |
| Browsing mixin       | `mixins/browsing.py`   | `src/mixins/browsing.rs`           |
| Playlists mixin      | `mixins/playlists.py`  | `src/mixins/playlists.rs`          |
| Watch mixin          | `mixins/watch.py`      | `src/mixins/watch.rs`              |
| Library mixin        | `mixins/library.py`    | `src/mixins/library.rs`            |
| Explore/moods/charts | `mixins/explore.py`    | `src/mixins/explore.rs`            |
| Podcasts mixin       | `mixins/podcasts.py`   | `src/mixins/podcasts.rs`           |
| Uploads mixin        | `mixins/uploads.py`    | `src/mixins/uploads.rs`            |

### Implemented

- `search` — all filters (`songs`, `videos`, `albums`, `artists`, `playlists`,
  `community_playlists`, `featured_playlists`, `profiles`), scopes (`library`,
  `uploads`) and `ignore_spelling`
- `get_search_suggestions`, `remove_search_suggestions`
- `get_home`
- `get_artist`, `get_artist_albums`
- `get_album`, `get_album_browse_id`, `get_song`, `get_song_related`
- `get_lyrics` (plain and timed/timestamped lyrics, mobile client emulation)
- `get_song_credits`
- `get_channel` (alias `get_user`), `get_user_playlists`, `get_user_videos`
- `get_playlist` (with suggestions & related), `get_liked_songs`
- `create_playlist`, `edit_playlist`, `delete_playlist`,
  `add_playlist_items`, `remove_playlist_items`, `join_collaborative_playlist`
- `get_watch_playlist` (radio/shuffle, counterparts, lyrics/related browse ids)
- Library: `get_library_playlists`, `get_library_songs` (incl. response validation),
  `get_library_albums`, `get_library_artists`, `get_library_subscriptions`,
  `get_history`, `add_history_item`, `remove_history_items`,
  `rate_song`, `rate_playlist`, `edit_song_library_status`,
  `subscribe_artist`, `subscribe_artists`, `unsubscribe_artists`,
  `get_library_channels` (alias of `get_library_subscriptions`),
  `get_account_info`,
  `get_tasteprofile`, `set_tasteprofile`
- Explore & charts: `get_mood_categories`, `get_mood_playlists`, `get_explore`,
  `get_charts`
- Podcasts: `get_podcast`, `get_episode`, `get_episodes_playlist`,
  `get_saved_episodes`, `get_channel_episodes`, `get_library_podcasts`
- Uploads: `get_library_upload_*`, `upload_song`, `delete_upload_entity`
- `get_basejs_url`, `get_signature_timestamp` (for fresh streaming URLs)

### Not yet ported

None — all public methods of the Python reference are implemented.

## Results are dynamic JSON

Like the Python library, all methods return results as dynamic JSON
([`serde_json::Value`]) with the **exact same key structure** documented in the
[Python API reference](https://ytmusicapi.readthedocs.io/) — e.g. `search` returns
objects with `videoId`, `title`, `artists`, `resultType`, etc.

## Usage

Add to your `Cargo.toml`:

```toml
[dependencies]
ytmusic-rs = "0.1"
```

The library is imported as `ytmusicapi`:

```rust
use ytmusicapi::{SearchFilter, YTMusic};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // unauthenticated client
    let yt = YTMusic::new()?;

    let results = yt.search("Oasis Wonderwall", Some(SearchFilter::Songs), None, 10, false).await?;
    println!("{}", serde_json::to_string_pretty(&results)?);

    Ok(())
}
```

### Authentication

For managing your library you need credentials, obtained exactly like in Python:
copy a request from your browser's dev tools into `browser.json`
(see the [upstream setup docs](https://ytmusicapi.readthedocs.io/en/stable/setup/browser.html)).

```rust
use ytmusicapi::{SearchFilter, YTMusic};

let yt = YTMusic::with_auth("browser.json")?;
let history = yt.get_history().await?;
```

OAuth is supported via `oauth.json` + client credentials:

```rust
use ytmusicapi::{OAuthCredentials, YTMusic};

// step 1: run once - prints a URL + code for the user to approve
let creds = OAuthCredentials::new(client_id, client_secret);
let device = creds.get_device_code().await?;
println!("Open {} and enter {}", device.verification_url, device.user_code);
// step 2: after approval
let token = creds.get_token_from_device_code(&device.device_code).await?;
std::fs::write("oauth.json", serde_json::to_string_pretty(&token)?)?;

// then authenticate with both
let yt = YTMusic::with_auth_and_oauth("oauth.json", creds)?;
```

## Tests

The smoke tests hit the live API (they need internet access):

```sh
cargo test
```

## License / credits

All reverse-engineering credit belongs to [sigma67](https://github.com/sigma67) and
the ytmusicapi contributors; this crate is a port of their work. Licensed MIT like
the upstream project.
