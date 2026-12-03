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

## 8. Automated logic coverage

Run `bun run test jamSession jamProtocol` for the Jam suite, or `bun run check`
for the full frontend logic suite. The Jam tests run without React, a DOM,
a browser, a real Supabase project, or media emulation.

- `src/services/jamSession.test.ts` exercises the production session state
  machine with an in-memory realtime transport and fake timers: room codes,
  host/guest presence, connection errors and timeouts, local fallback,
  cancellation, reconnect, late-join sync, host departure, and who can end a room.
- `src/services/jamProtocol.test.ts` exercises playback decisions and queue
  updates: host-only playback broadcasts, drift correction, initial sync,
  stable queue slots, duplicate delivery, and reference-only payloads.

The checklist above is for manual QA. UI details, live Supabase connectivity,
and actual WebRTC audio delivery are outside the automated logic suite.
