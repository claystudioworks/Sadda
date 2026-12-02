import { test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Where capture/perf write screenshots and reports. CI sets UI_AUDIT_DIR to
// a temp dir (uploaded as an artifact) so a run never touches the tracked
// ui-audit/ folder. Relative values resolve from sadaaa/, like the config.
export const AUDIT_ROOT = process.env.UI_AUDIT_DIR
  ? path.resolve(HERE, '..', process.env.UI_AUDIT_DIR)
  : path.resolve(HERE, '../../ui-audit');
export const PHASE: 'before' | 'after' = process.env.AUDIT_PHASE === 'after' ? 'after' : 'before';

export function shotPath(project: string, name: string): string {
  const dir = path.join(AUDIT_ROOT, PHASE, project);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.png`);
}

export function reportPath(project: string, name: string): string {
  const dir = path.join(AUDIT_ROOT, PHASE, project);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.report.json`);
}

/**
 * Load the shell with the Tauri mock.
 *
 * `dark` picks the app theme. Left out, it follows the project's
 * `colorScheme`, so desktop-1440-dark scans the dark theme and every other
 * project scans light (the app itself ignores prefers-color-scheme).
 * UIContext only accepts 'light' | 'dark' for `sadda_theme`; the old helper
 * wrote 'black', which only rendered dark through the invalid-value
 * fallback. The value is always written, after the mock, which only seeds
 * a theme when none is saved.
 */
export async function boot(page: Page, dark?: boolean): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  const theme = (dark ?? test.info().project.use.colorScheme === 'dark') ? 'dark' : 'light';
  await page.addInitScript({ path: path.join(HERE, 'mock-tauri.js') });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('sadda_theme', t);
    } catch {
      /* noop */
    }
  }, theme);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input', { timeout: 60_000 });
  await page.waitForTimeout(1200);
  return errors;
}

/**
 * Click a sidebar destination (Library, Songs, Settings, a playlist...).
 *
 * From Tailwind's md breakpoint (768px) up, the sidebar is always on
 * screen. Below it, the sidebar is a drawer behind the "Open menu" button,
 * so open that first, as a user would. Choosing a row closes the drawer.
 */
export async function openNav(page: Page, name: string): Promise<void> {
  const item = page.getByRole('button', { name, exact: true });
  const menu = page.getByRole('button', { name: 'Open menu', exact: true });
  if (!(await item.first().isVisible()) && (await menu.isVisible())) {
    await menu.click();
  }
  await item.first().click();
}

export async function layoutMetrics(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflowing = doc.scrollWidth > window.innerWidth + 1;
    // Elements wider than the viewport (common cause of horizontal scroll).
    const offenders: { tag: string; cls: string; w: number }[] = [];
    if (overflowing) {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const r = el.getBoundingClientRect();
        if (r.width > window.innerWidth + 1 && r.height > 0) {
          offenders.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 80), w: Math.round(r.width) });
          if (offenders.length >= 8) break;
        }
      }
    }
    return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth, overflowing, offenders };
  });
}

export const IGNORED_CONSOLE = /Failed to load resource|favicon|net::ERR|the server responded with a status/i;
