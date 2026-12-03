# Third-party code and credits

Sadda is licensed under the **GNU General Public License v3.0 or later**
(see `LICENSE`). It includes or is derived from the projects below. Each keeps
its own copyright and license; all are compatible with GPL-3.0-or-later.

## Code derived from other projects

| Project | License | What Sadda uses |
|---|---|---|
| [Sonora](https://github.com/sonorahq/sonora) | GPL-3.0-or-later | Ported code: equalizer presets and band math (`src/lib/equalizerUtils.ts`, `src-tauri/src/audio_fx.rs`), the Spotify client (`src-tauri/src/spotify_sonora/`, `spotify_playback.rs`), Deezer stream handling (`deezer_crypto.rs`), lyrics-matching behaviour, and parts of the home/search UX. |
| [sonorahq/ytmusic-rs](https://github.com/sonorahq/ytmusic-rs) | see upstream | YouTube Music InnerTube client (git dependency `ytmusic-fork`). |
| ytmusic-rs (Rust port of [sigma67/ytmusicapi](https://github.com/sigma67/ytmusicapi)) | MIT | Vendored and patched in `src-tauri/vendor/ytmusic-rs`. |
| [librespot](https://github.com/librespot-org/librespot) | MIT | `librespot-core` 0.8.0 vendored in `src-tauri/vendor/librespot-core`, patched so a free Spotify account no longer exits the process. |
| [discord-rich-presence](https://github.com/vionya/discord-rich-presence) | MIT | Vendored in `src-tauri/vendor/discord-rich-presence`. |
| [hifi](https://github.com/sachinsenal0x64/hifi) / [binimum/hifi-api](https://github.com/binimum/hifi-api) | MIT | The embedded HiFi API crate in `src-tauri/crates/hifi-api` is a Rust port. |
| [rustypipe-botguard](https://codeberg.org/ThetaDev/rustypipe-botguard) | GPL-3.0 | Optional PO-token sidecar (run as a separate process). |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | Downloaded at runtime as a separate executable for stream resolution. |

## Assets

- SF Symbols-style icons via `@bradleyhodges/sfsymbols` (see that package's license).
- Star, speaker, and Compilations folder PNG glyphs from [SF Symbols Online](https://github.com/andrewtavis/sf-symbols-online/tree/45a764728dec376b77f808f1043822389759e66a/glyphs).
- [Tajawal](https://fonts.google.com/specimen/Tajawal) font, Arabic subset, bundled via `@fontsource/tajawal` (SIL Open Font License 1.1).

## Dependencies

Rust crates and npm packages are listed in `src-tauri/Cargo.lock` and
`package-lock.json`, each under its own license.

If you think something is missing or credited wrongly, please open an issue.
