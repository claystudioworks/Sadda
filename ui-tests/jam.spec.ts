/**
 * Jam regression suite: docs/JamSystemChecklist.md as executable specs.
 *
 * Two (or three) independent browser contexts play host and guests. Supabase
 * Realtime is mocked at the WebSocket level (jam-realtime-mock.ts), so the
 * suite needs no real project, URL or key and runs headless in CI.
 *
 * Naming: every test title starts with its checklist row ("1.1", "2.4", ...)
 * so `bunx --no-install playwright test jam -g "2.4"` runs one row. The row-by-row mapping,
 * including rows that cannot be automated and why, is appended to the
 * checklist doc.
 */
import { test as base, expect, chromium, type Browser } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RealtimeHub } from './jam-realtime-mock';
import {
  channelOf,
  closeAll,
  codeButton,
  createIdentity,
  expectListeners,
  expectNoJam,
  expectNowPlaying,
  joinCodeOf,
  joinJam,
  leaveButton,
  modalOf,
  openJamModal,
  playFromSearch,
  playPause,
  playerBar,
  seekSlider,
  sent,
  startClient,
  startJam,
  submitJoin,
  type Identity,
  type JamClient,
} from './jam-harness';

const HERE = path.dirname(fileURLToPath(import.meta.url));

interface WorkerFixtures {
  jamBrowser: Browser;
  identities: { host: Identity; guest: Identity; guest2: Identity };
}

/** What a test gets: a hub of its own and a factory for clients wired to it. */
interface JamApi {
  hub: RealtimeHub;
  client(who: keyof WorkerFixtures['identities']): Promise<JamClient>;
  /** Host starts a Jam and a guest joins it; both settle at 2 listeners. */
  hostAndGuest(): Promise<{ host: JamClient; guest: JamClient; code: string; channel: string }>;
}

// One browser for the whole file. Autoplay is allowed because a guest's
// player starts from a remote event, not from a click on that machine.
const test = base.extend<{ jam: JamApi }, WorkerFixtures>({
  jamBrowser: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires an object-destructured fixture argument.
    async ({}, use) => {
      const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
      await use(browser);
      await browser.close();
    },
    { scope: 'worker' },
  ],
  identities: [
    async ({ jamBrowser }, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL as string;
      const [host, guest, guest2] = await Promise.all([
        createIdentity(jamBrowser, baseURL, 'host', 'Alice'),
        createIdentity(jamBrowser, baseURL, 'guest', 'Bob'),
        createIdentity(jamBrowser, baseURL, 'guest2', 'Carol'),
      ]);
      await use({ host, guest, guest2 });
    },
    { scope: 'worker' },
  ],
  jam: async ({ jamBrowser, identities }, use, testInfo) => {
    const hub = new RealtimeHub();
    const clients: JamClient[] = [];
    const api: JamApi = {
      hub,
      async client(who) {
        const c = await startClient(jamBrowser, hub, testInfo.project.use.baseURL as string, identities[who]);
        clients.push(c);
        return c;
      },
      async hostAndGuest() {
        const host = await api.client('host');
        const guest = await api.client('guest');
        const code = await startJam(host);
        await joinJam(guest, code);
        await expectListeners(host, 2);
        await expectListeners(guest, 2);
        return { host, guest, code, channel: channelOf(code) };
      },
    };
    await use(api);
    await closeAll(...clients);
  },
});

const CODE_RE = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;
const JOIN_FAILED = 'Could not join that session. Check the code and try again.';

// ===========================================================================
// 0. Preflight (the parts that are checkable without a real project)
// ===========================================================================
test.describe('0. Preflight', () => {
  test('0.2 CSP allows realtime websockets (connect-src has wss:)', async () => {
    const conf = JSON.parse(fs.readFileSync(path.join(HERE, '../src-tauri/tauri.conf.json'), 'utf8'));
    expect(conf.app.security.csp['connect-src']).toContain('wss:');
    expect(conf.app.security.devCsp['connect-src']).toContain('wss:');
  });

  test('0.3 starting a Jam logs the channel subscription and raises no CSP violation', async ({ jam }) => {
    const host = await jam.client('host');
    const logs: string[] = [];
    host.page.on('console', (m) => logs.push(m.text()));
    await startJam(host);
    await expect.poll(() => logs.some((l) => l.includes('Subscribing to Jam channel'))).toBe(true);
    expect(logs.filter((l) => /Content Security Policy|violates the following/i.test(l))).toEqual([]);
  });

  test('0.5 two independent clients share nothing except the hub', async ({ jam }) => {
    const a = await jam.client('host');
    const b = await jam.client('guest');
    const [ida, idb] = await Promise.all([a, b].map((c) => c.page.evaluate(() => localStorage.getItem('sadda_user_profile_v1'))));
    expect(JSON.parse(ida as string).displayName).toBe('Alice');
    expect(JSON.parse(idb as string).displayName).toBe('Bob');
  });
});

// ===========================================================================
// 1. Creating a Jam (host)
// ===========================================================================
test.describe('1. Creating a Jam (host)', () => {
  test('1.0 the Jam modal renders above the app shell (darwin reads --z-modal)', async ({ jam }) => {
    const host = await jam.client('host');
    const dialog = await openJamModal(host);
    // Whatever is painted at the dialog's centre must be the dialog itself.
    const covered = await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !top || !el.contains(top);
    });
    expect(covered).toBe(false);
    const z = await host.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--z-modal').trim());
    expect(Number(z)).toBeGreaterThanOrEqual(9999);
  });

  test('1.1 start a Jam: modal closes, panel opens, XXX-XXX code shown, host tracked in presence', async ({ jam }) => {
    const host = await jam.client('host');
    const code = await startJam(host);
    expect(code).toMatch(CODE_RE);
    await expect(modalOf(host)).toBeHidden();
    await expect(leaveButton(host)).toHaveText(/End Jam/);
    expect(jam.hub.presenceKeys(channelOf(code))).toEqual(['jam-test-host']);
  });

  test('1.2 start a Jam while the realtime service is unreachable: host falls back to a local session after the 4s timeout', async ({ jam }) => {
    jam.hub.blackhole = true;
    const host = await jam.client('host');
    const dialog = await openJamModal(host);
    await dialog.getByRole('button', { name: 'Start a Jam' }).click();
    // Never acknowledged: still connecting, then the timeout fallback.
    await expect(dialog.getByRole('button', { name: /Creating Jam/ })).toBeVisible();
    const code = await joinCodeOf(host);
    expect(code).toMatch(CODE_RE);
    // The hub never saw this host, so nobody could join it.
    expect(jam.hub.presenceKeys(channelOf(code))).toEqual([]);
    expect(jam.hub.memberCount(channelOf(code))).toBe(0);
  });

  test('1.3 start a Jam while already in a Jam: the entry button now shows the live Jam, no second channel', async ({ jam }) => {
    const host = await jam.client('host');
    const code = await startJam(host);
    // Once live, the player-bar entry stops opening the "Start a Jam" modal.
    const entry = host.page.getByRole('button', { name: /^Jam live \(1\)/ });
    await expect(entry).toHaveAttribute('aria-pressed', 'true');
    await entry.click();
    await entry.click();
    await expect(modalOf(host)).toBeHidden();
    expect(jam.hub.memberCount(channelOf(code))).toBe(1);
    expect(jam.hub.socketsOpened.get('host')).toBe(1);
    expect(jam.hub.presenceKeys(channelOf(code))).toEqual(['jam-test-host']);
  });

  test('1.4 host sees themselves first in Listeners with the Host badge', async ({ jam }) => {
    const host = await jam.client('host');
    await startJam(host);
    await expectListeners(host, 1);
    await expect(host.page.locator('div.rounded-control').filter({ hasText: 'Alice' }).first()).toContainText('Host');
  });

  test('1.5 copy button puts XXX-XXX on the clipboard', async ({ jam }) => {
    const host = await jam.client('host');
    const code = await startJam(host);
    await codeButton(host).click();
    await expect.poll(() => host.page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  });
});

// ===========================================================================
// 2. Joining (guest)
// ===========================================================================
test.describe('2. Joining (guest)', () => {
  test('2.1 correct code while the host is active: guest joins, panel opens, both see 2 listeners', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await expect(leaveButton(guest)).toHaveText(/Leave Jam/);
    await expect(leaveButton(host)).toHaveText(/End Jam/);
    // The host is told, in the app's own notification, who joined.
    await expect(host.page.getByText('Bob joined your Jam Room')).toBeVisible();
  });

  for (const bad of ['abc', '1234567', 'A!B-C1X']) {
    test(`2.2 wrong format "${bad}" is rejected locally and makes NO network call`, async ({ jam }) => {
      const guest = await jam.client('guest');
      const httpBefore = jam.hub.httpCount('guest');
      const socketsBefore = jam.hub.socketsOpened.get('guest') ?? 0;
      const dialog = await submitJoin(guest, bad);
      await expect(dialog.getByText(JOIN_FAILED)).toBeVisible();
      await expect(dialog).toBeVisible(); // modal stays open
      await expect(codeButton(guest)).toBeHidden(); // panel never opened
      expect(jam.hub.socketsOpened.get('guest') ?? 0).toBe(socketsBefore);
      // The app polls its own config in the background; the join attempt adds nothing.
      expect(jam.hub.jamTrafficSince('guest', httpBefore)).toEqual([]);
      expect(jam.hub.broadcasts).toHaveLength(0);
    });
  }

  test('2.3 well-formed but invented code, no host: rejected after the host wait, panel stays closed', async ({ jam }) => {
    const guest = await jam.client('guest');
    const dialog = await submitJoin(guest, 'ZZZ-999');
    await expect(dialog.getByText(JOIN_FAILED)).toBeVisible({ timeout: 15_000 });
    await expect(codeButton(guest)).toBeHidden();
    // It did connect (the guard here is the missing host) and then left again.
    expect(jam.hub.socketsOpened.get('guest')).toBe(1);
    await expect.poll(() => jam.hub.presenceKeys(channelOf('ZZZ-999'))).toEqual([]);
  });

  test('2.4 code of a Jam whose host just left cannot be ghost-joined', async ({ jam }) => {
    const host = await jam.client('host');
    const guest = await jam.client('guest');
    const code = await startJam(host);
    await leaveButton(host).click(); // End Jam
    await expectNoJam(host);
    await expect.poll(() => jam.hub.presenceKeys(channelOf(code))).toEqual([]);

    const dialog = await submitJoin(guest, code);
    await expect(dialog.getByText(JOIN_FAILED)).toBeVisible({ timeout: 15_000 });
    await expect(codeButton(guest)).toBeHidden();
    await expect.poll(() => jam.hub.presenceKeys(channelOf(code))).toEqual([]);
  });

  test('2.5 case and whitespace are normalised: padded lowercase input still joins', async ({ jam }) => {
    const host = await jam.client('host');
    const guest = await jam.client('guest');
    const code = await startJam(host);
    await joinJam(guest, ` ${code.toLowerCase()}`); // 8 chars: the input is maxLength 8
    await expectListeners(host, 2);
    expect(jam.hub.presenceKeys(channelOf(code)).sort()).toEqual(['jam-test-guest', 'jam-test-host']);
  });

  test('2.6 the host re-joining their own ended code through the guest flow is treated as invalid', async ({ jam }) => {
    const host = await jam.client('host');
    const code = await startJam(host);
    await leaveButton(host).click();
    await expectNoJam(host);
    const dialog = await submitJoin(host, code);
    await expect(dialog.getByText(JOIN_FAILED)).toBeVisible({ timeout: 15_000 });
    await expect(codeButton(host)).toBeHidden();
  });
});

// ===========================================================================
// 3. Shared playback sync
// ===========================================================================
const sharedQueueLabel = (c: JamClient) => c.page.getByText(/^Shared Queue \(\d+\)$/);
const sharedQueueSize = async (c: JamClient) => Number((await sharedQueueLabel(c).innerText()).match(/\((\d+)\)/)?.[1]);
const sliderValue = async (c: JamClient) => Number(await seekSlider(c).getAttribute('aria-valuenow'));

/** Right-click a search result and choose "Add to Queue". */
async function addToQueueFromSearch(c: JamClient, title: string): Promise<void> {
  const input = c.page.locator('input').first();
  await input.click();
  await input.fill('adele');
  const row = c.page.locator('div[draggable="true"]').filter({ hasText: title }).first();
  await row.waitFor({ timeout: 20_000 });
  await row.click({ button: 'right' });
  await c.page.getByText(/^Add to Queue$/).first().click();
}

/** Click the seek slider at `ratio` of its width (a user dragging the thumb). */
async function seekTo(c: JamClient, ratio: number): Promise<void> {
  const box = await seekSlider(c).boundingBox();
  if (!box) throw new Error('seek slider not on screen');
  await c.page.mouse.click(box.x + box.width * ratio, box.y + box.height / 2);
}

test.describe('3. Shared playback sync', () => {
  test('3.1 host plays a new track: guests get play_track, switch track and receive the shared queue', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await playFromSearch(host, 'Midnight Drive');
    await expectNowPlaying(guest, 'Midnight Drive');
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause'); // guest really plays it
    await expect.poll(() => sent(jam.hub, 'play_track', 'host')).toBeGreaterThan(0);
    await expect.poll(() => sharedQueueSize(guest)).toBe(await sharedQueueSize(host));
    expect(await sharedQueueSize(guest)).toBeGreaterThan(1);
  });

  test('3.2 host pauses then resumes: guests match the playing state', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await playFromSearch(host);
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');

    await playPause(host).click(); // pause
    await expect(playPause(host)).toHaveAttribute('aria-label', 'Play');
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Play');

    await playPause(host).click(); // resume
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');
    const toggles = jam.hub.broadcastsOf('toggle_play_pause', 'host').map((b) => b.payload.payload as { isPlaying: boolean });
    expect(toggles.map((t) => t.isPlaying)).toEqual(expect.arrayContaining([false, true]));
  });

  test('3.3 host seeks by more than 3s: guests follow after the debounce', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await playFromSearch(host);
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');
    await seekTo(host, 0.5); // ~2 minutes in
    await expect.poll(() => sliderValue(host)).toBeGreaterThan(100);
    await expect.poll(() => sliderValue(guest), { timeout: 15_000 }).toBeGreaterThan(100);
    const seeks = jam.hub.broadcastsOf('seek_track', 'host').map((b) => (b.payload.payload as { elapsedTime: number }).elapsedTime);
    expect(Math.max(...seeks)).toBeGreaterThan(100);
  });

  test('3.4 a guest is passive: their pause, seek and next are NOT broadcast', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await playFromSearch(host);
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');
    await expect.poll(() => sent(jam.hub, 'play_track', 'host')).toBeGreaterThan(0);
    const before = jam.hub.broadcasts.length;

    await playPause(guest).click(); // guest pauses locally
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Play');
    await seekTo(guest, 0.7);
    await guest.page.getByRole('button', { name: 'Next track' }).click();
    await guest.page.waitForTimeout(3000); // longer than the seek debounce

    const fromGuest = jam.hub.broadcasts.slice(before).filter((b) => b.from === 'guest' && ['play_track', 'toggle_play_pause', 'seek_track'].includes(String(b.payload.type)));
    expect(fromGuest).toEqual([]);
    // ...and the host was not moved by any of it.
    await expect(playPause(host)).toHaveAttribute('aria-label', 'Pause');
  });

  test('3.5 host adds to the queue: guests see the appended item', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await addToQueueFromSearch(host, 'Paper Cut');
    await expect.poll(() => sharedQueueSize(guest)).toBe(1);
    expect(sent(jam.hub, 'add_to_queue', 'host')).toBe(1);
    await expect(guest.page.getByText('Paper Cut').first()).toBeVisible();
  });

  test('3.6 guest adds to the queue: the host receives it through the broadcast', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await addToQueueFromSearch(guest, 'Blue Static');
    await expect.poll(() => sharedQueueSize(host)).toBe(1);
    expect(sent(jam.hub, 'add_to_queue', 'guest')).toBe(1);
  });
});

// ===========================================================================
// 4. Sync request / response
// ===========================================================================
test.describe('4. Sync request / response', () => {
  test('4.1 guest joining while the host is playing: sync_request, sync_response with track/queue/position, guest plays it', async ({ jam }) => {
    const host = await jam.client('host');
    const guest = await jam.client('guest');
    const code = await startJam(host);
    await playFromSearch(host);
    await expect(playPause(host)).toHaveAttribute('aria-label', 'Pause');
    await host.page.waitForTimeout(2500); // let the host get a few seconds in

    await joinJam(guest, code);
    await expect.poll(() => sent(jam.hub, 'sync_request', 'guest')).toBe(1);
    await expect.poll(() => sent(jam.hub, 'sync_response', 'host')).toBe(1);
    const reply = jam.hub.broadcastsOf('sync_response', 'host')[0].payload.payload as {
      currentTrack: { t: string } | null;
      queue: unknown[];
      isPlaying: boolean;
      elapsedTime: number;
    };
    expect(reply.currentTrack?.t).toBe('Midnight Drive');
    expect(reply.queue.length).toBeGreaterThan(1);
    expect(reply.isPlaying).toBe(true);
    expect(reply.elapsedTime).toBeGreaterThan(1);

    await expectNowPlaying(guest, 'Midnight Drive');
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');
  });

  test('4.2 a guest more than 2s out of sync is pulled back to the host position on the next toggle', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await playFromSearch(host);
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Pause');
    await seekTo(guest, 0.8); // guest wanders off locally (passive: not broadcast)
    await expect.poll(() => sliderValue(guest)).toBeGreaterThan(150);

    await playPause(host).click(); // host pause carries the host position
    await expect(playPause(guest)).toHaveAttribute('aria-label', 'Play');
    await expect.poll(() => sliderValue(guest), { timeout: 10_000 }).toBeLessThan(30);
  });

  test('4.3 host with nothing playing: sync_response has no track, guest stays connected with an empty player', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await expect.poll(() => sent(jam.hub, 'sync_response', 'host')).toBe(1);
    const reply = jam.hub.broadcastsOf('sync_response', 'host')[0].payload.payload as { currentTrack: unknown };
    expect(reply.currentTrack ?? null).toBeNull();
    await expect(playerBar(guest)).toContainText('Nothing playing');
    await expectListeners(guest, 2);
    await expectListeners(host, 2);
  });
});

// ===========================================================================
// 4b. Participants / presence   (the checklist numbers this block "4" again)
// ===========================================================================
test.describe('4b. Participants / presence', () => {
  test('4b.1 a second guest joins: everyone sees 3 listeners and is told who joined', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    const guest2 = await jam.client('guest2');
    await joinJam(guest2, await joinCodeOf(host));
    for (const c of [host, guest, guest2]) await expectListeners(c, 3);
    await expect(host.page.getByText('Carol joined your Jam Room')).toBeVisible();
    await expect(guest.page.getByText('Carol joined your Jam Room')).toBeVisible();
  });

  test('4b.2 a guest leaves from the panel: count drops, the session continues', async ({ jam }) => {
    const { host, guest, channel } = await jam.hostAndGuest();
    await leaveButton(guest).click();
    await expectNoJam(guest);
    await expectListeners(host, 1);
    await expect(leaveButton(host)).toHaveText(/End Jam/);
    expect(jam.hub.presenceKeys(channel)).toEqual(['jam-test-host']);
  });

  test('4b.3 host with several guests: everyone stays connected and presence is stable', async ({ jam }) => {
    const { host, guest, code, channel } = await jam.hostAndGuest();
    const guest2 = await jam.client('guest2');
    await joinJam(guest2, code);
    for (const c of [host, guest, guest2]) await expectListeners(c, 3);
    await host.page.waitForTimeout(4000); // longer than every join / host-wait timer
    for (const c of [host, guest, guest2]) await expectListeners(c, 3);
    expect(jam.hub.presenceKeys(channel).sort()).toEqual(['jam-test-guest', 'jam-test-guest2', 'jam-test-host']);
    expect(jam.hub.broadcastsOf('end_jam')).toHaveLength(0);
  });

  test('4b.4 a guest tab closes or crashes: presence cleans up on the others, the session continues', async ({ jam }) => {
    const { host, guest, code } = await jam.hostAndGuest();
    const guest2 = await jam.client('guest2');
    await joinJam(guest2, code);
    for (const c of [host, guest, guest2]) await expectListeners(c, 3);

    await guest2.context.close(); // no phx_leave: the socket just goes away
    await expectListeners(host, 2);
    await expectListeners(guest, 2);
    await expect(leaveButton(host)).toHaveText(/End Jam/);
  });
});

// ===========================================================================
// 5. Session ending
// ===========================================================================
test.describe('5. Session ending', () => {
  test('5.1 host clicks End Jam: end_jam is broadcast, guests close, the host panel closes', async ({ jam }) => {
    const { host, guest, channel } = await jam.hostAndGuest();
    await leaveButton(host).click();
    await expectNoJam(host);
    await expectNoJam(guest);
    expect(sent(jam.hub, 'end_jam', 'host')).toBe(1);
    await expect.poll(() => jam.hub.presenceKeys(channel)).toEqual([]);
  });

  test('5.2 host app crashes (no broadcast): guests see the host vanish and end their session', async ({ jam }) => {
    const { host, guest } = await jam.hostAndGuest();
    await host.context.close(); // the app is gone: no phx_leave, no end_jam
    await expectNoJam(guest);
    expect(jam.hub.broadcastsOf('end_jam')).toHaveLength(0); // it really was a crash, not a clean end
  });

  test('5.3 all guests leave, host stays: the session keeps running', async ({ jam }) => {
    const { host, guest, channel } = await jam.hostAndGuest();
    await leaveButton(guest).click();
    await expectNoJam(guest);
    await expectListeners(host, 1);
    await host.page.waitForTimeout(3000);
    await expectListeners(host, 1);
    await expect(leaveButton(host)).toHaveText(/End Jam/);
    expect(jam.hub.presenceKeys(channel)).toEqual(['jam-test-host']);
  });

  test('5.4 last guest after the host is already gone: nothing left to leave, the guest ended itself at 5.2', async ({ jam }) => {
    const { host, guest, code, channel } = await jam.hostAndGuest();
    await host.context.close();
    await expectNoJam(guest);
    await expect(leaveButton(guest)).toBeHidden();
    await expect.poll(() => jam.hub.presenceKeys(channel)).toEqual([]);
    // And the dead code cannot be joined again (same guard as 2.4).
    const dialog = await submitJoin(guest, code);
    await expect(dialog.getByText(JOIN_FAILED)).toBeVisible({ timeout: 15_000 });
  });

  test('5.5 a guest leaves while the host is active: only that guest disconnects', async ({ jam }) => {
    const { host, guest, code, channel } = await jam.hostAndGuest();
    const guest2 = await jam.client('guest2');
    await joinJam(guest2, code);
    for (const c of [host, guest, guest2]) await expectListeners(c, 3);

    await leaveButton(guest2).click();
    await expectNoJam(guest2);
    await expectListeners(host, 2);
    await expectListeners(guest, 2);
    expect(jam.hub.presenceKeys(channel).sort()).toEqual(['jam-test-guest', 'jam-test-host']);
    expect(jam.hub.broadcastsOf('end_jam')).toHaveLength(0);
  });
});

// ===========================================================================
// 6. Edge cases
// ===========================================================================
test.describe('6. Edge cases', () => {
  test('6.1 realtime connection drops mid-session: the client reconnects and re-announces itself', async ({ jam }) => {
    const { host, guest, channel } = await jam.hostAndGuest();
    jam.hub.crash('guest'); // server-side drop: the hub forgets the guest, no phx_leave
    await expect.poll(() => jam.hub.presenceKeys(channel).includes('jam-test-guest') ? 'back' : 'gone', { timeout: 30_000, intervals: [500, 1000, 2000] }).toBe('back');
    expect(jam.hub.socketsOpened.get('guest')).toBeGreaterThanOrEqual(2); // a second socket: it reconnected
    // Before the fix the guest stayed in the panel while absent from presence.
    await expect(codeButton(guest)).toBeVisible();
    await expectListeners(host, 2);
    await expectListeners(guest, 2);
  });

  test('6.4 broadcast payloads stay far below the 64 KB limit (queue is sent as references)', async ({ jam }) => {
    const { host } = await jam.hostAndGuest();
    await addToQueueFromSearch(host, 'Golden Hour');
    await expect.poll(() => sent(jam.hub, 'add_to_queue', 'host')).toBe(1);
    await playFromSearch(host); // play_track carries the whole queue
    const sizes = jam.hub.broadcasts.map((b) => JSON.stringify(b.payload).length);
    expect(Math.max(...sizes)).toBeLessThan(16 * 1024);
    const queueAdd = jam.hub.broadcastsOf('add_to_queue', 'host')[0];
    expect(JSON.stringify(queueAdd.payload).length).toBeLessThan(1024);
  });
});
