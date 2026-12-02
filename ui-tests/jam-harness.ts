/**
 * Page-object helpers for the Jam regression suite (jam.spec.ts).
 *
 * A `JamClient` is one independent browser context (own localStorage,
 * own BroadcastChannel namespace, own realtime socket) standing in for one
 * machine. Host and guests never share anything except through RealtimeHub.
 */
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RealtimeHub } from './jam-realtime-mock';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_KEY = 'sadda_user_profile_v1';

/** Served by the harness for every track so playback really starts (silence). */
export const SILENCE_URL = 'https://jam-media.test/silence.wav';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface Identity {
  label: string;
  name: string;
  storageState: StorageState;
}

export interface JamClient {
  label: string;
  name: string;
  context: BrowserContext;
  page: Page;
  /** Console errors, for "nothing blew up" assertions. */
  errors: string[];
}

/** supabase.channel() name the app derives from a join code. */
export const channelOf = (code: string) => `sadda_jam_${code.replace('-', '').toLowerCase()}`;

/** 8 kHz, 8-bit, mono PCM silence: tiny, decodes everywhere, long enough to seek in. */
function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const data = Buffer.alloc(rate * seconds, 0x80);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
const WAV = silentWav(240);

/**
 * Load the app and wait until it is interactive. A cold Vite dev server can
 * re-optimise dependencies and leave the first load blank, so a blank page
 * gets a couple of reloads before the test is failed.
 */
async function loadApp(page: Page): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      if (attempt === 1) await page.goto('/', { waitUntil: 'domcontentloaded' });
      else await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Start a Jam' }).waitFor({ timeout: 30_000 });
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
    }
  }
}

/** Everything every client needs before any app code runs. */
async function prepareContext(context: BrowserContext): Promise<void> {
  await context.addInitScript({ path: path.join(HERE, 'mock-tauri.js') });
  // Give every mocked track a playable source (the audit mock returns none),
  // so play / pause / seek are real HTMLMediaElement events.
  await context.addInitScript((src) => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const original = internals.invoke.bind(internals);
    const decorate = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(decorate);
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.t === 'string' && typeof o.a === 'string') o.audioUrl = src;
        for (const k of Object.keys(o)) o[k] = decorate(o[k]);
      }
      return v;
    };
    internals.invoke = async (cmd, args) => decorate(await original(cmd, args));
    try {
      localStorage.setItem('sadda_theme', 'light');
    } catch {
      /* noop */
    }
  }, SILENCE_URL);
  // Seeking needs byte ranges, otherwise the media element cannot seek at all.
  await context.route('https://jam-media.test/**', (route) => {
    const range = /bytes=(\d*)-(\d*)/.exec(route.request().headers()['range'] ?? '');
    if (!range) {
      return route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        headers: { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' },
        body: WAV,
      });
    }
    const start = range[1] ? Number(range[1]) : 0;
    const end = Math.min(range[2] ? Number(range[2]) : WAV.length - 1, WAV.length - 1);
    return route.fulfill({
      status: 206,
      contentType: 'audio/wav',
      headers: {
        'access-control-allow-origin': '*',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${WAV.length}`,
      },
      body: WAV.subarray(start, end + 1),
    });
  });
  // The app copies the join code with navigator.clipboard.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
}

/**
 * Boot the app once for `label`, give the guest profile a unique id and
 * display name (presence keys must not collide), and keep the resulting
 * localStorage so every later context for this identity starts in one load.
 * The profile is patched rather than hand-written so it always has the
 * shape the current app expects.
 */
export async function createIdentity(browser: Browser, baseURL: string, label: string, name: string): Promise<Identity> {
  const context = await browser.newContext({ baseURL });
  await prepareContext(context);
  // Cloud calls of this throwaway boot must not leave the machine either.
  await context.route(/\.supabase\.test\//, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await context.routeWebSocket(/\/realtime\/v1\/websocket/, () => undefined);
  const page = await context.newPage();
  await loadApp(page);
  await page.waitForFunction((k) => !!localStorage.getItem(k), PROFILE_KEY, { timeout: 30_000 });
  await page.evaluate(
    ({ k, id, display }) => {
      const profile = JSON.parse(localStorage.getItem(k) as string);
      profile.id = id;
      profile.username = display.toLowerCase();
      profile.displayName = display;
      localStorage.setItem(k, JSON.stringify(profile));
    },
    { k: PROFILE_KEY, id: `jam-test-${label}`, display: name },
  );
  const storageState = await context.storageState();
  await context.close();
  return { label, name, storageState };
}

/** Start one client for `identity`, wired to the shared hub. */
export async function startClient(browser: Browser, hub: RealtimeHub, baseURL: string, identity: Identity): Promise<JamClient> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, storageState: identity.storageState });
  const errors: string[] = [];
  await hub.attach(context, identity.label);
  await prepareContext(context);
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await loadApp(page);
  return { label: identity.label, name: identity.name, context, page, errors };
}

// ---------------------------------------------------------------- locators

export const modalOf = (c: JamClient) => c.page.getByRole('dialog').filter({ hasText: 'Jam Session' });
export const codeButton = (c: JamClient) => c.page.getByRole('button', { name: 'Copy session code' });
export const listenersLabel = (c: JamClient) => c.page.getByText(/^Listeners \(\d+\)$/);
export const leaveButton = (c: JamClient) => c.page.getByRole('button', { name: /^(End Jam|Leave Jam)$/ });
export const playerBar = (c: JamClient) => c.page.locator('footer');
export const playPause = (c: JamClient) => playerBar(c).getByRole('button', { name: /^(Play|Pause)$/ });
export const seekSlider = (c: JamClient) => playerBar(c).getByRole('slider', { name: 'Seek' });

// ------------------------------------------------------------------ actions

export async function openJamModal(c: JamClient): Promise<Locator> {
  await c.page.getByRole('button', { name: 'Start a Jam' }).first().click();
  const dialog = modalOf(c);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Host flow: modal -> Start a Jam. Resolves with the join code shown in the panel. */
export async function startJam(c: JamClient): Promise<string> {
  const dialog = await openJamModal(c);
  await dialog.getByRole('button', { name: 'Start a Jam' }).click();
  return joinCodeOf(c);
}

/** Read the XXX-XXX code from the open Jam panel. */
export async function joinCodeOf(c: JamClient): Promise<string> {
  await expect(codeButton(c)).toBeVisible({ timeout: 20_000 });
  const text = (await codeButton(c).innerText()).trim();
  const match = text.match(/[A-Z0-9]{3}-[A-Z0-9]{3}/);
  if (!match) throw new Error(`No join code in "${text}"`);
  return match[0];
}

/** Guest flow: modal -> Join Jam tab -> type code -> Join Session. Does not wait for the outcome. */
export async function submitJoin(c: JamClient, rawCode: string): Promise<Locator> {
  const dialog = await openJamModal(c);
  await dialog.getByRole('tab', { name: 'Join Jam' }).click();
  await dialog.getByPlaceholder('ABC-123').fill(rawCode);
  await dialog.getByRole('button', { name: 'Join Session' }).click();
  return dialog;
}

/** Guest flow that is expected to succeed: resolves once the panel shows the code. */
export async function joinJam(c: JamClient, code: string): Promise<void> {
  await submitJoin(c, code);
  await expect(codeButton(c)).toBeVisible({ timeout: 20_000 });
  await expect(modalOf(c)).toBeHidden();
}

export async function expectListeners(c: JamClient, n: number): Promise<void> {
  await expect(listenersLabel(c)).toHaveText(new RegExp(`Listeners \\(${n}\\)`, 'i'), { timeout: 15_000 });
}

export async function expectNoJam(c: JamClient): Promise<void> {
  await expect(codeButton(c)).toBeHidden({ timeout: 15_000 });
  await expect(c.page.getByRole('button', { name: 'Start a Jam' }).first()).toBeVisible();
}

/** Search the mock catalogue and double-click `title` to play it. */
export async function playFromSearch(c: JamClient, title = 'Midnight Drive'): Promise<void> {
  const input = c.page.locator('input').first();
  await input.click();
  await input.fill('adele');
  const row = c.page.locator('div[draggable="true"]').filter({ hasText: title }).first();
  await row.waitFor({ timeout: 20_000 });
  await row.dblclick();
}

export async function expectNowPlaying(c: JamClient, title: string): Promise<void> {
  await expect(playerBar(c)).toContainText(title, { timeout: 20_000 });
}

/** Jam actions the hub has seen from `from`, by action type. */
export const sent = (hub: RealtimeHub, type: string, from: string) => hub.broadcastsOf(type, from).length;

export async function closeAll(...clients: (JamClient | undefined)[]): Promise<void> {
  await Promise.all(clients.map((c) => c?.context.close().catch(() => undefined)));
}
