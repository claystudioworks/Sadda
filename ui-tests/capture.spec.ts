import { test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { boot, openNav, layoutMetrics, shotPath, reportPath, PHASE, AUDIT_ROOT } from './helpers';

type Screen = {
  name: string;
  go: (page: Page) => Promise<void>;
  /** Skip on viewports narrower than this (desktop-only surfaces). */
  minWidth?: number;
};

// Every clickText target is a sidebar row; openNav also opens the drawer
// below md, where the sidebar is off-canvas.
const clickText = (page: Page, name: string) => openNav(page, name);

const SCREENS: Screen[] = [
  { name: 'home', go: async () => {} },
  {
    name: 'search',
    go: async (page) => {
      const input = page.locator('input').first();
      await input.click();
      await input.fill('adele');
      await page.waitForTimeout(1500);
    },
  },
  { name: 'library', go: async (page) => clickText(page, 'Library') },
  { name: 'songs', go: async (page) => clickText(page, 'Songs') },
  { name: 'genres', go: async (page) => clickText(page, 'Genres') },
  { name: 'favorite-songs', go: async (page) => clickText(page, 'Favorite Songs') },
  { name: 'artists', go: async (page) => clickText(page, 'Artists') },
  { name: 'radio', go: async (page) => clickText(page, 'Radio') },
  { name: 'podcasts', go: async (page) => clickText(page, 'Podcasts') },
  {
    name: 'settings',
    go: async (page) => {
      await clickText(page, 'Settings');
      await page.waitForTimeout(900);
    },
  },
  {
    name: 'queue',
    go: async (page) => {
      await page.getByRole('button', { name: 'Queue' }).click();
      await page.waitForTimeout(700);
    },
    minWidth: 1024,
  },
  {
    name: 'lyrics-tab',
    go: async (page) => {
      await page.getByRole('button', { name: 'Queue' }).click();
      await page.getByRole('tab', { name: 'Lyrics' }).click();
      await page.waitForTimeout(700);
    },
    minWidth: 1024,
  },
  {
    name: 'add-to-playlist',
    go: async (page) => {
      // Cmd/Ctrl+B opens the command palette in the shell.
      await page.keyboard.press('Control+b');
      await page.waitForTimeout(700);
    },
  },
  {
    name: 'profile',
    go: async (page) => {
      await page.getByRole('button', { name: 'Profile' }).click();
      await page.waitForTimeout(900);
    },
  },
  {
    name: 'notifications',
    go: async (page) => {
      await page.getByRole('button', { name: 'Notifications' }).click();
      await page.waitForTimeout(700);
    },
  },
  {
    name: 'fullscreen',
    go: async (page) => {
      await page.getByRole('button', { name: 'Fullscreen view' }).click();
      await page.waitForTimeout(900);
    },
  },
];

const widthOf = (project: string) => (project.includes('mobile') ? 375 : project.includes('tablet') ? 768 : 1440);

test.describe('screen capture', () => {
  for (const screen of SCREENS) {
    test(`${screen.name}`, async ({ page }, testInfo) => {
      const project = testInfo.project.name;
      if (screen.minWidth && widthOf(project) < screen.minWidth) {
        test.skip(true, 'desktop-only surface');
        return;
      }
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });

      await boot(page);
      try {
        await screen.go(page);
        await page.waitForTimeout(600);
      } catch (e) {
        fs.writeFileSync(
          reportPath(project, screen.name),
          JSON.stringify({ project, navigationFailed: String(e).slice(0, 400) }, null, 2)
        );
        throw e;
      }

      await page.screenshot({ path: shotPath(project, screen.name) });
      const layout = await layoutMetrics(page);
      const axe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();

      fs.writeFileSync(
        reportPath(project, screen.name),
        JSON.stringify(
          {
            project,
            phase: PHASE,
            layout,
            consoleErrors: errors.slice(0, 20),
            violations: axe.violations.map((v) => ({
              id: v.id,
              impact: v.impact,
              help: v.help,
              nodes: v.nodes.length,
              targets: v.nodes.slice(0, 4).map((n) => n.target.join(' ')),
            })),
          },
          null,
          2
        )
      );
    });
  }

  test('summary', async ({}, testInfo) => {
    const project = testInfo.project.name;
    const dir = path.join(AUDIT_ROOT, PHASE, project);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.report.json')) : [];
    const rows = files.map((f) => {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'));
      return {
        screen: f.replace('.report.json', ''),
        overflow: d.layout?.overflowing ?? null,
        scrollWidth: d.layout?.scrollWidth ?? null,
        violations: (d.violations || []).map((v: { id: string; impact: string; nodes: number }) => `${v.id}(${v.nodes})`),
        errors: (d.consoleErrors || []).length,
      };
    });
    fs.writeFileSync(path.join(AUDIT_ROOT, PHASE, `${project}.summary.json`), JSON.stringify(rows, null, 2));
  });
});
