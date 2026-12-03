# Jam System — Scenarios & Possibilities Checklist

Guides for verifying the Sadda Jam (listen-together) feature works end to end.
Everything below assumes the Realtime connection prerequisites are healthy
(valid Supabase publishable key, CSP allows `wss:`).

## 0. Preflight (do these once before testing a scenario)

- [ ] `VITE_SUPABASE_PUBLISHABLE_KEY` is in root `.env` and is `sb_publishable_...`
- [ ] `src/index.html` CSP contains `connect-src 'self' ws: wss: https: http:`
- [ ] DevTools console shows `[Sadda][Jam] Subscribing to Jam channel` with no CSP warning
- [ ] `https://<ref>.supabase.co/auth/v1/settings` returns **200** with the publishable key
- [ ] Two independent clients available (two browser tabs/windows or two machines) so
    host vs guest behaviour can be observed at the same time

## 1. Creating a Jam (Host)

| # | Possibility | Expected behaviour | Where to look |
|---|-------------|--------------------|---------------|
| 1.1 | Start a Jam with a healthy supabase key | Modal closes, panel opens, join code shown, toast `🚀 Jam created!` | `JamModal` `jam_created`, `Jam` logs |
| 1.2 | Start a Jam while Supabase is unreachable | 8s timeout; error `Failed to connect to real-time service.`; modal stays open | `Jam` log `connection timed out` |
| 1.3 | Start a Jam while already in a Jam | Button disabled (`Already in a Jam`) — no duplicate channel | JamModal button state |
| 1.4 | Host sees themselves in the Listeners list | Presence sync shows host first with `HOST` badge | `JamPanel` + console |
| 1.5 | Join code copy button | Clicking copies `XXX-XXX` to clipboard (with textarea fallback in Tauri webview) | `JamPanel` |

## 2. Joining (Guest) — valid codes only

| # | Scenario | Expected behaviour | Where |
|---|----------|--------------------|-------|
| 2.1 | Enter correct code while host active | Joins, panel opens, toast `✨ Joined`, auto-sync starts | `JamContext.joinJam` |
| 2.2 | Enter code with wrong format (e.g. `abc`, `1234567`, `A!B-C1X`) | Rejected with `Invalid jam code. Use format ABC-123.`; **no Supabase call** | `parseJoinCode` |
| 2.3 | Enter a well-formed but invented code, no host waiting on it | Connects, then `No active host present for code` → rejects after 4s with `No active jam found for that code.`; panel stays closed | `setInActive`/`waitForHostPresence` |
| 2.4 | Enter a code for a Jam whose host just left | Same as 2.3 (no host) — cannot ghost-join a dead session | Same |
| 2.5 | Case/whitespace variations (`abc-xyz`, ` ABC-XYZ`) | Normalised to `ABC-XXX` before use | `parseJoinCode` |
| 2.6 | The host joins through the Guest flow | Also valid only if an other host present; otherwise treated as invalid | Same |

## 3. Shared playback sync

| # Scenario | Expected behaviour | Where |
|---|----------|--------------------|-------|
| 3.1 | Host plays a new track | Guests receive `play_track`, change track, update shared queue. Toast `🎵 ... played ...` | `JamBridge` |
| 3.2 | Host pauses/resumes | Guests match playing state, toast `⏸️/▶️` | `JamBridge` |
| 3.3 | Host seeks (>3s jump) | Guests seek within 800ms debounce | `JamBridge` |
| 3.4 | Guest `/ next / seek` while guest | Guests are passive — action NOT broadcast (host-only outbound) | `JamBridge` guard `isHost` |
| 3.5 | Host adds to queue | Guests see appended queue item + toast | `JamBul»` |
| 3.6 | Guest adds to queue | Toast shown to others; queue synced via broadcast | `add_to_queue` |

## 4. Sync request/response

| # Scenario | Expected behaviour | Where |
|---|----------|--------------------|-------|
| 4.1 | Guest joins after host has audio playing | Guest requests sync 500ms after join, host replies `sync_response` with track/queue/position/isPlaying | `requestSyncFromHost` |
| 4.2 | Guest was out of sync by >2s while toggling | Position gets corrected via `audioRef.currentTime` | `JamBridge` |
| 4.3 | Host has nothing playing | Sync response with `currentTrack: null` — guest shows empty player, stays connected | `sync_response` |

## 4b. Participant / presence

| # Scenario | Expected | Where |
|---|----------|--------------------|-------|
| 4b.1 | Second guest joins | Others get toast `🎉 name joined!`; Listener count updates | `presence join` |
| 4b.2 | Guest leaves via Panel | `👋 left` toast; count updates; session continues | `presence leave` |
| 4b.3 | Host has multiple guests, all wait | Everyone stays connected, presence stable | `presence_state` |
| 4b.4 | Guest tab closed/crashed | Presence `leave` cleanup on others, session continues | `presence` |

## 5. Session ending ("jam ends when all exit")

| # Scenario | Expected | Where |
|---|----------|--------------------|-------|
| 5.1 | Host clicks `End Jam` | `end_jam` broadcast sent; all guests get toast `Jam session has ended.` and close; host panel closes | `leaveJam` + broadcast handler `end_jam` |
| 5.2 | Host app closes / crashes (no broadcast) | Guests see host presence disappear, detect no host, auto-end their session | `presence sync` + `endJamRemotely` |
| 5.3 | All guests leave, host stays | Session continues (host can wait for more listeners) — correctly keeps running | — |
| 5.4 | Last guest leaves after host already gone | Client already ended when host vanished (5.2) | — |
| 5.5 | Guest leaves while host still active | Only that guest disconnects; host and others unaffected | — |

## 6. Edge cases

| # Scenario | Expected | Where |
|---|----------|--------------------|-------|
| 6.1 | Realtime connection drops mid-session | supabase-js reconnects automatically; presence state recovers. If not recovered after reconnect, session should be resigned | Realtime |
| 6.2 | Two hosts somehow present (duplicate tab creating twice) | Second host subscription overwrites `channelRef`, presence keeps both entries — last host set as true wins; acceptable dev edge | `setupChannel` |
| 6.3 | Host taps `leave` during 8s connecting phase | Promise resolves `false` on the removed channel; toast shows failure — ok | — |
| 6.4 | Extremely large queue payload | broadcast stays within 64-bytes limit? If exceeding — Susceptible subset; keep queue small for tests | `sendBroadcast` |

## 7. How to reproduce a failed jam (debug workflow)

1. Open two windows; Window-Hash-Host, Window-Guest.
2. Host creates → grab code → guest joins using it.
3. Play/pause/seek in host while watching guest console `[Sadda][Jam]` & `[JamBridge]`.
4. Kill Host tab and watch Guest auto-end (2s–4s later).
5. Join with `GHZ-123` (made-up) and confirm rejection + toast within ~1s.
6. Check `localStorage['sadda_log_level']` = `debug` for verbose traces.

## 8. Automated coverage (`ui-tests/jam.spec.ts`)

Every row above is either a named Playwright test or carries a `manual-only`
note with the reason. Run one row with `bunx --no-install playwright test jam -g "2.4 "`, the
whole suite with `bunx --no-install playwright test --project=jam`. Two independent browser
contexts act as host and guest(s); Supabase Realtime is mocked at the
WebSocket level (`ui-tests/jam-realtime-mock.ts`, a Phoenix-protocol hub in
the test process), so no real project, URL or key is involved. The same suite
runs headless in the CI `ui-tests` job (project `jam`). Tracks play a real
(silent) WAV served by the harness, so play / pause / seek are real media events.

(The block called "4. Participant / presence" in older copies of this file is
numbered **4b** above: the checklist had two section 4s.)

| Row | Test | Notes |
|---|---|---|
| 0.1 key in `.env` | manual-only | needs the real project's `sb_publishable_` key; the suite deliberately uses a fake project |
| 0.2 CSP allows `wss:` | `0.2 CSP allows realtime websockets` | checks `tauri.conf.json` (the CSP now lives there, not in `src/index.html`) |
| 0.3 subscribe log, no CSP warning | `0.3 starting a Jam logs the channel subscription…` | |
| 0.4 `/auth/v1/settings` is 200 | manual-only | hits the real Supabase project |
| 0.5 two independent clients | `0.5 two independent clients share nothing…` | |
| 1.1 start a Jam | `1.1 start a Jam: modal closes, panel opens…` | plus `1.0`: the modal renders above the shell (guards `--z-modal`) |
| 1.2 Supabase unreachable | `1.2 … falls back to a local session after the 4s timeout` | **row is outdated**: the timeout is 4s (not 8s) and the host does not get an error, it falls back to a local-only session nobody can join |
| 1.3 already in a Jam | `1.3 … the entry button now shows the live Jam` | the modal is no longer reachable while live (the entry button toggles the panel); "Already in a Jam" remains as a defensive state |
| 1.4 host listed first, HOST badge | `1.4 host sees themselves first…` | |
| 1.5 copy code | `1.5 copy button puts XXX-XXX on the clipboard` | the Tauri-webview textarea fallback is **manual-only** (headless Chromium always has `navigator.clipboard`) |
| 2.1 join with correct code | `2.1 correct code while the host is active…` | the "✨ Joined" toast is not rendered anywhere; the suite asserts the panel, the listeners and the host's in-app "joined your Jam Room" notification |
| 2.2 wrong format, no Supabase call | `2.2 wrong format "abc" / "1234567" / "A!B-C1X" …` | **guard**: asserts no realtime socket, no Jam HTTP request and no broadcast. The modal shows "Could not join that session…" (the specific toast text is not rendered) |
| 2.3 invented code, no host | `2.3 well-formed but invented code, no host…` | rejected after the 4s host wait; the guest connects, then leaves again |
| 2.4 host just left | `2.4 code of a Jam whose host just left cannot be ghost-joined` | **guard**: presence stays empty |
| 2.5 case / whitespace | `2.5 case and whitespace are normalised…` | the input is `maxLength` 8, so one padding character is the most a user can add |
| 2.6 host via guest flow | `2.6 the host re-joining their own ended code…` | |
| 3.1 host plays a track | `3.1 host plays a new track…` | guest really plays it; queue sizes match |
| 3.2 host pause / resume | `3.2 host pauses then resumes…` | this test caught a real bug: a stale `togglePlayPause` in `JamBridge` meant a host pause never paused guests (fixed) |
| 3.3 host seeks > 3s | `3.3 host seeks by more than 3s…` | |
| 3.4 guest is passive | `3.4 a guest is passive…` | **guard**: guest pause, seek and next produce no `toggle_play_pause` / `seek_track` / `play_track` broadcast |
| 3.5 host adds to queue | `3.5 host adds to the queue…` | |
| 3.6 guest adds to queue | `3.6 guest adds to the queue…` | |
| 4.1 late guest gets sync | `4.1 guest joining while the host is playing…` | |
| 4.2 drift > 2s corrected | `4.2 a guest more than 2s out of sync…` | |
| 4.3 host has nothing playing | `4.3 host with nothing playing…` | |
| 4b.1 second guest joins | `4b.1 a second guest joins…` | |
| 4b.2 guest leaves via panel | `4b.2 a guest leaves from the panel…` | |
| 4b.3 several guests stay | `4b.3 host with several guests…` | |
| 4b.4 guest tab closed | `4b.4 a guest tab closes or crashes…` | |
| 5.1 End Jam | `5.1 host clicks End Jam…` | |
| 5.2 host crashes | `5.2 host app crashes (no broadcast)…` | the host context is closed: no `phx_leave`, no `end_jam` |
| 5.3 all guests leave | `5.3 all guests leave, host stays…` | |
| 5.4 last guest after host gone | `5.4 last guest after the host is already gone…` | |
| 5.5 one guest leaves | `5.5 a guest leaves while the host is active…` | |
| 6.1 connection drops | `6.1 realtime connection drops mid-session…` | caught a real bug: after a reconnect the guest stayed in the panel but vanished from presence (the "late SUBSCRIBED" guard discarded the channel). Fixed: it re-announces itself |
| 6.2 two hosts | manual-only | not reachable from the UI (the Start button is gone while live); needs two tabs sharing one profile id and a hand-forced duplicate `createJam` |
| 6.3 leave during the connecting phase | manual-only | while connecting there is no Leave control (the panel is not open yet; the modal only shows a loading button) |
| 6.4 large queue payload | `6.4 broadcast payloads stay far below the 64 KB limit…` | asserts the reference-only payloads are small; the server's 64 KB enforcement itself is not reproducible in the mock |
