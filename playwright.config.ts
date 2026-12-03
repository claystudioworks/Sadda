import { defineConfig, devices } from '@playwright/test';
import { MOCK_SUPABASE_KEY, MOCK_SUPABASE_URL } from './ui-tests/jam-realtime-mock';

/**
 * UI audit harness for Sadda (Tauri v2 + React SPA).
 *
 * The real app runs inside a Tauri webview and talks to Rust over IPC. For
 * screenshotting and accessibility scans we serve the same frontend with Vite
 * and stub `window.__TAURI_INTERNALS__` (see ui-tests/mock-tauri.js), so the
 * shell renders deterministically in Chromium without a Rust backend.
 *
 * Widths follow the audit brief. The app ignores prefers-color-scheme, so
 * boot() in helpers.ts turns a project's `colorScheme: 'dark'` into the app's
 * own saved theme (sadda_theme = 'dark'); every other project runs light.
 */
const CI = !!process.env.CI;
// CI (and anyone else who sets UI_TEST_PORT) gets its own port and never
// reuses a server: a stray dev server on 1420 (another worktree, tauri dev)
// must not be the thing under test. Locally, the default still shares a
// running `tauri dev` on 1420.
const PORT = Number(process.env.UI_TEST_PORT) || 1420;
const BASE_URL = `http://localhost:${PORT}`;
// The Jam suite needs the cloud client configured, but only against a fake
// project that jam-realtime-mock.ts answers in-process. It gets its own Vite
// server (own env, own port) so the audit suites keep running exactly as
// before and no real Supabase project or key is ever involved.
const JAM_PORT = PORT + 1;
const JAM_BASE_URL = `http://localhost:${JAM_PORT}`;
// Screenshots, axe reports and Playwright output. Defaults to the tracked
// ui-audit/ folder; CI points it at a temp dir and uploads it as an artifact.
const AUDIT_DIR = process.env.UI_AUDIT_DIR || '../ui-audit';

// Specs named jam*.spec.ts belong to the Jam project, not the audit viewports.
const JAM_SPEC = /jam[^/\\]*\.spec\.ts$/;

const AUDIT_PROJECTS = [
    { name: 'mobile-375', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 } } },
    { name: 'tablet-768', use: { ...devices['Desktop Chrome'], viewport: { width: 768, height: 1024 } } },
    // The shipped Tauri window has minWidth 1128 / minHeight 746 — this is
    // the narrowest width a real user can reach, so it is a first-class target.
    { name: 'desktop-min-1128', use: { ...devices['Desktop Chrome'], viewport: { width: 1128, height: 746 } } },
    { name: 'desktop-1440', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'desktop-1440-dark',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, colorScheme: 'dark' },
    },
];

export default defineConfig({
  testDir: './ui-tests',
  outputDir: `${AUDIT_DIR}/test-results`,
  fullyParallel: false,
  workers: CI ? 2 : 1,
  forbidOnly: CI,
  reporter: CI
    ? [['list'], ['html', { open: 'never', outputFolder: `${AUDIT_DIR}/playwright-report` }], ['json', { outputFile: `${AUDIT_DIR}/results.json` }]]
    : [['list']],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: BASE_URL,
    trace: CI ? 'retain-on-failure' : 'off',
    screenshot: CI ? 'only-on-failure' : 'off',
    video: 'off',
  },
  webServer: [
    {
      command: `bun run dev --port ${PORT} --strictPort`,
      url: BASE_URL,
      reuseExistingServer: !CI && !process.env.UI_TEST_PORT,
      timeout: 120_000,
    },
    {
      command: `bun run dev --port ${JAM_PORT} --strictPort`,
      url: JAM_BASE_URL,
      reuseExistingServer: !CI && !process.env.UI_TEST_PORT,
      timeout: 120_000,
      env: {
        UI_VITE_CACHE_DIR: './node_modules/.vite-jam',
        VITE_SUPABASE_URL: MOCK_SUPABASE_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: MOCK_SUPABASE_KEY,
      },
    },
  ],
  projects: [
    ...AUDIT_PROJECTS.map((p) => ({ ...p, testIgnore: JAM_SPEC })),
    // Two browser contexts (host + guest) per test against the mocked
    // realtime hub. Desktop width: the Jam panel lives in the queue sidebar.
    {
      name: 'jam',
      testMatch: JAM_SPEC,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: JAM_BASE_URL },
    },
  ],
});
