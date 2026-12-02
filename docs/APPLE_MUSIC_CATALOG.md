# Apple Music catalog in Sadda

Sadda implements the read-only catalog surface shipped by
[`@syncfm/applemusic-api` 0.0.6](https://github.com/sync-fm/applemusic-api)
through its Rust Tauri backend. The package itself is not bundled into the
WebView: authentication and HTTP requests stay in Rust.

## Available calls

`AppleMusicCatalog` in `src/services/appleMusicCatalog.ts` exposes:

| Call | Apple catalog route |
| --- | --- |
| `search(term, options)` | `search` |
| `hints(term, options)` | `search/hints` |
| `suggestions(term, options)` | `search/suggestions` |
| `get(resource, id, options)` | `albums`, `artists`, `songs`, `music-videos` |
| `relationship(resource, id, name, options)` | Shipped resource relationships |
| `view(resource, id, name, options)` | Album, artist, and music-video views |
| `verifyTokenValidity()` | Token probe |

The bridge accepts the upstream query options, including nested `fields`,
`include`, `relate`, and `art`. Responses retain Apple's resource shape and
pagination `next` link. Pass the appropriate `offset` in a subsequent query
to fetch another page. Rust validates every resource, relationship and view
segment before constructing a URL.
Search suggestions include the upstream web defaults, including the required
resource `types`; callers can override any of them.

`tracks`, `albumTracks`, and `playlistTracks` return Sadda `Track` objects
for the app's search and album views. Apple Music search is opt-in at
**Preferences → Search & Streaming Catalogs**. Sources has the storefront
setting and a connection test. The public catalog bearer is acquired and
refreshed automatically; a manual bearer and media user token remain
optional advanced settings stored through Sadda's secure store.

Apple's catalog responses can carry 30-second previews. This integration
does not provide subscription stream playback or personal library mutation.
The sync-fm release does not implement those features. Full playback is a
separate MusicKit integration and requires its own authorization and player.
