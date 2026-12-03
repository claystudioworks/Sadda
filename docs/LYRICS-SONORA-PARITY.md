# Lyrics — Sonora Architecture Parity

Sadda's lyrics subsystem is a 1:1 port of Sonora's lyrics architecture
(`sonora/crates/music/src/lyrics/*`, provider crates, `crates/state/src/lyrics.rs`,
`crates/music/src/models.rs` lyric types, `crates/views/src/chrome/aside.rs` rendering).

## Module map

| Sonora | Sadda (`src/services/lyrics/`) |
|---|---|
| `music/src/models.rs` (Lyrics/Line/Lane/Word/Hit/Query/Voice/WritingSystem) | `types.ts` |
| `music/src/lyrics/mod.rs` (rank/reshape/score/active/undecorated) | `rank.ts` |
| `music/src/lyrics/lrc.rs` (parse/normalize pipeline) | `lrc.ts` |
| `music/src/lyrics/sheet.rs` (instrumental/headed) | `sheet.ts` |
| `music/src/lyrics/shape.rs` (conform retiming) | `shape.ts` |
| `music/src/lyrics/ttml.rs` (Apple sheets) | `ttml.ts` |
| `music/src/lyrics/catalog.rs` (hit/candidates) | `catalog.ts` |
| `music/src/lyrics/romanize.rs` | `romanize.ts` |
| `music/src/lyrics/japanese.rs` | `japanese.ts` |
| `music/src/lib.rs::LyricsProvider` | `providers/types.ts` |
| `music/src/lrclib` | `providers/lrclib.ts` (+ `lyricsfile.ts` for `filed`) |
| `music/src/netease` (incl. YRC + `作词/作曲` writers) | `providers/netease.ts` |
| `music/src/kugou` (KRC cipher/inflate + word tags) | `providers/kugou.ts` |
| `music/src/musixmatch` (token dance, richsync, `Writer(s):`) | `providers/musixmatch.ts` |
| `music/src/binimum` (Apple Music, trust 180) | `providers/apple.ts` |
| `music/src/local/lyrics.rs` (sidecar/tags, trust 100) | `providers/local.ts` (+ embedded-hit fast path in `store.ts`) |
| `music/src/spotify/lyrics.rs` | `providers/streaming.ts` (`SpotifyLyricsProvider`) |
| `music/src/youtube/lyrics.rs` | `providers/streaming.ts` (`YouTubeLyricsProvider`) |
| `state/src/lyrics.rs` (`Lyrics` store) | `store.ts` (`LyricsStore`) |
| `views/.../aside.rs` (states/footer/picker/karaoke/blur/romanized) | `QueuePanel.tsx` lyrics tab + `FullscreenView.tsx` panel |
| `models.rs` legacy bridge | `index.ts` (`hitToLegacy`, `fetchRankedLyrics`) + `services/metadata/lyrics.ts` (`LyricsPlugin` facade) |

Provider order follows Sonora `main.rs`: local, spotify, youtube, apple,
musixmatch, lrclib, kugou, netease — plus Sadda's Genius plain-lyrics source
as a provider (`providers/genius.ts`) instead of a separate fallback chain.

## Preserved semantics

- Ranking constants verbatim (`CLOSE_ENOUGH 3`, `WAY_OFF 10`, `TITLE 40`,
  `ARTIST 30`, `ALBUM 15`, `SYNCED 200`, `WORDED 400`, `DRIFTED 50`,
  `TRUNCATED 500`, `TRUSTED 25`), fingerprint dedupe, `low_quality` shout
  filter, `reshape`/`conform` retiming of untrusted worded sheets.
- Store constants verbatim (`RECENT 16`, `SAVE_DELAY 800ms`, `WORDED 3` /
  `TIMED 2` paint depths); progressive paint (worded settles, first timed
  shows, plain never preempts), `keep_displayed_first` + `picked` pinning,
  `revision` bumps, next-track prefetch, provider-gated cache keys.
- Parser pipeline verbatim: multi-stamps, `[offset]`, trailing `[end]`,
  `<word>` tags with repeat shifting, `close`, `structural` filtering,
  worded-only `separate_background`, leading-lane folding, `demark`,
  `collapse`, `unspoof`, `unwiden`, `bracket`, `recapitalize`, romanization.
- State machine: `idle/loading/ready/instrumental/missing/failed` with
  distinct UI states, source + writers footer, and a version picker
  (`choose`) in both lyric surfaces.

## Deliberate deviations (platform, not architecture)

- Kanji readings: no `kakasi` binding in the web client — kana-only text
  follows the exact Sonora path; kanji falls back to `transliteration` as
  the kakasi substitute before the shared `polish` pass.
- `Sheets` cache database → `localStorage` (`sadda_lyrics_sheets_v1`);
  Musixmatch token file → `localStorage`; KRC inflate via
  `DecompressionStream('deflate')`.
- Spotify/YouTube providers need privileged sessions: Spotify delegates its
  direct-id path to the existing Tauri `spotify_sonora_lyrics` command;
  YouTube sheets ride the Tauri Rust chain (`fetch_lyrics` takes the video
  id), which already mirrors Sonora ranking server-side.
- `defaultEnabledProviders()` enables the full provider vec (Sonora's
  settings default enables 6 of 8; NetEase/Kugou/Genius stay on here so web
  keeps word-timed coverage — a setting, not architecture).
- Byte offsets (Rust) vs UTF-16 offsets (TS) in background-lane placement:
  computed and consumed in one consistent coordinate space.

## Verification

- `bun run typecheck` is clean; `bun run build` succeeds.
- 42-case engine harness (ported from Sonora's `lrc`/`mod`/`netease`/
  `lrclib` Rust tests: stamps, gaps, word tags, repeats, offsets,
  structural labels, background lanes, ranking, active line/word, sheet
  guards, YRC, lyricsfile, romanization) — all passing at merge time.

## Lyric text + animation layer (aside.rs port)

`src/components/lyrics/` carries Sonora's *text and animation* only — not
the panel chrome (scroll container, tabs, menus stay Sadda's):

| Sonora (`views/.../chrome/aside.rs`, `ui/src/motion.rs`) | Sadda |
|---|---|
| `swept` / `progress_between` / `karaoke_window` / `LANDING` / `REVEAL` / `SWEEP_STRETCH` / `SWEEP_LEAST` / `SWEPT` | `sonoraText.ts` (`wordShare`, same curves) |
| `karaoke_lane` / `lit` overlay + `wide` even-fill | per-word clipped lit overlay in `SonoraLyricLine.tsx` (wrap-safe, zero measurement) |
| `shade` (active/passed/ahead) + `primary_karaoke_fade` (Control 110ms tint drain) | line classes + overlay opacity fade |
| `secondary_lyrics_lane` + `lane-in`/`lane-out` (Base 200ms) | `SonoraLineContent` lanes with `sn-lane-in/out` (`sonoraLyrics.css`), keyed by arrival/departure takes |
| arrival/departure grow + color ramp (`ramp`, ease-out-expo, Base) | `useSonoraVerse` + `sn-line-anim` color/size transitions |
| `verse-sheet` resolve (blur + fade, once, ease-in-out) | `SonoraResolve` keyed by `lyricsRevision` |
| `instrumental_row` (3 notes, staggered fill, gaps ≥ 5s) | `SonoraBreakNotes`, clickable to the break start |
| `romanized_lyrics_lane` (muted sub-lane) + counter-voice right alignment | sub-lanes under the original + `text-right` counter lines |
| `KARAOKE_FRAME` 45Hz sweep | `useSonoraNow` interpolation (`KARAOKE_TICK_MS`) |

Deliberate adaptations: Sadda keeps its own line colors (red active in the
queue, white in fullscreen) and centered layout; `layer_scale` lift becomes
a color/size CSS transition (no layout shift); the romanized lane replaces
Sadda's old replace-in-place transliteration.
