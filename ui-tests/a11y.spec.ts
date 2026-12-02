import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { boot, openNav } from './helpers';

/**
 * Shell-level accessibility assertions. Each test targets one AGENT_LOG item
 * and must fail before the corresponding fix.
 */
test.describe('shell accessibility', () => {
  test('seek and volume sliders expose accessible names', async ({ page }) => {
    await boot(page);
    const sliders = page.locator('[role="slider"]');
    await expect(sliders).toHaveCount(2);

    await expect(page.getByRole('slider', { name: /seek|progress|playback position/i })).toHaveCount(1);
    await expect(page.getByRole('slider', { name: /volume/i })).toHaveCount(1);
  });
});

test.describe('document metadata', () => {
  test('the document has a title', async ({ page }) => {
    await boot(page);
    await expect(page).toHaveTitle(/\S/);
    await expect(page).toHaveTitle(/Sadda/i);
  });
});

test.describe('aria references', () => {
  test('every aria-controls / aria-labelledby / aria-describedby points at a real element', async ({ page }) => {
    await boot(page);
    const dangling = await page.evaluate(() => {
      const out: string[] = [];
      const attrs = ['aria-controls', 'aria-labelledby', 'aria-describedby'] as const;
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(attrs.map((a) => `[${a}]`).join(',')))) {
        // Only exposed elements matter: anything inside an inert / aria-hidden
        // subtree is not announced, so a reference there cannot dangle for AT.
        if (el.closest('[inert], [aria-hidden="true"]')) continue;
        for (const attr of attrs) {
          const raw = el.getAttribute(attr);
          if (!raw) continue;
          for (const id of raw.split(/\s+/).filter(Boolean)) {
            if (!document.getElementById(id)) {
              out.push(`${attr}="${id}" on <${el.tagName.toLowerCase()} role="${el.getAttribute('role') || ''}">`);
            }
          }
        }
      }
      return out;
    });
    expect(dangling).toEqual([]);
  });
});

test.describe('color contrast', () => {
  for (const screen of ['home', 'songs', 'library', 'settings', 'queue'] as const) {
    test(`${screen}: no WCAG AA color-contrast violations`, async ({ page }) => {
      await boot(page);
      if (screen === 'songs') await openNav(page, 'Songs');
      if (screen === 'library') await openNav(page, 'Library');
      if (screen === 'settings') await openNav(page, 'Settings');
      if (screen === 'queue') await page.getByRole('button', { name: 'Queue', exact: true }).click();
      // Let the view transition settle so the scan samples the final styles.
      await page.waitForTimeout(700);
      const res = await new AxeBuilder({ page }).withTags(['wcag2aa', 'wcag21aa']).analyze();
      const contrast = res.violations.filter((v) => v.id === 'color-contrast');
      expect(
        contrast.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} :: ${(n.failureSummary || '').split('\n')[1] || ''}`))
      ).toEqual([]);
    });
  }
});

test.describe('form controls', () => {
  test('the topbar search field has an accessible name', async ({ page }) => {
    await boot(page);
    const named = page.getByRole('textbox', { name: /search/i });
    await expect(named).toHaveCount(1);
  });
});

test.describe('control names', () => {
  for (const screen of ['podcasts', 'fullscreen'] as const) {
    test(`${screen}: every button has an accessible name`, async ({ page }) => {
      if (screen === 'podcasts') {
        await page.addInitScript(() => localStorage.setItem('sadda_show_podcasts', 'true'));
      }
      await boot(page);
      if (screen === 'podcasts') await openNav(page, 'Podcasts');
      else await page.getByRole('button', { name: 'Fullscreen view', exact: true }).click();
      // The Lyrics pill swaps in a second transport row (like button etc.).
      const lyricsPill = page.getByRole('button', { name: /lyrics/i });
      if (await lyricsPill.count()) await lyricsPill.first().click();
      await page.waitForTimeout(800);
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const unnamed = res.violations.filter((v) => v.id === 'button-name');
      expect(unnamed.flatMap((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([]);
    });
  }
});

test.describe('dialogs', () => {
  test('the add-to-playlist palette is a modal dialog and closes on Escape', async ({ page }) => {
    await boot(page);
    await page.keyboard.press('Control+b');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});

test.describe('scrollable regions', () => {
  test('horizontal scrollers are keyboard-focusable and named', async ({ page }) => {
    await boot(page);
    // The result-tabs strip and its siblings only mount once search runs.
    const input = page.locator('input').first();
    await input.click();
    await input.fill('adele');
    await page.waitForTimeout(1200);
    const rails = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.overflow-x-auto')).map((e) => ({
        focusable: e.tabIndex === 0,
        label: e.getAttribute('aria-label'),
        cls: (e.className || '').toString().slice(0, 60),
      }))
    );
    expect(rails.length).toBeGreaterThan(0);
    for (const rail of rails) {
      expect({ focusable: rail.focusable, label: rail.label, cls: rail.cls }).toEqual(
        expect.objectContaining({ focusable: true })
      );
      expect(rail.label).toBeTruthy();
    }
  });
});

test.describe('command palette combobox', () => {
  test('search input is a combobox wired to a listbox of options', async ({ page }) => {
    await boot(page);
    await page.keyboard.press('Control+b');
    const input = page.getByRole('combobox');
    await expect(input).toBeVisible();
    await expect(input).toHaveAttribute('aria-expanded', 'true');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    const listboxId = await listbox.evaluate((e) => e.id);
    await expect(input).toHaveAttribute('aria-controls', listboxId);

    let active = await input.getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    await expect(page.locator(`#${active}`)).toHaveAttribute('aria-selected', 'true');

    await input.press('ArrowDown');
    active = await input.getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    await expect(page.locator(`#${active}`)).toHaveAttribute('aria-selected', 'true');
    expect(await page.locator(`#${active}`).getAttribute('role')).toBe('option');
  });
});

test.describe('target size (WCAG 2.2 AA: 24x24 minimum)', () => {
  test('small icon controls have expanded hit areas', async ({ page }) => {
    await boot(page);
    const input = page.locator('input').first();
    await input.click();
    await input.fill('adele');
    await page.waitForTimeout(600);

    // The clear button renders only with text.
    const clear = page.getByRole('button', { name: 'Clear search' });
    await expect(clear).toBeVisible();
    const rect = await clear.evaluate((e) => e.getBoundingClientRect());
    if (rect.height < 24) {
      // A smaller visual needs an expanded hit area to reach 24px.
      const label = await page.evaluate((probe) => {
        const el = document.elementFromPoint(probe.x, probe.y) as HTMLElement | null;
        return el?.closest('button')?.getAttribute('aria-label') ?? null;
      }, { x: rect.x + rect.width / 2, y: rect.y - 4 });
      expect(label).toBe('Clear search');
    } else {
      expect(rect.height).toBeGreaterThanOrEqual(24);
    }
  });
});

test.describe('library rows', () => {
  test('downloaded-row remove buttons have accessible names', async ({ page }) => {
    await boot(page);
    await openNav(page, 'Library');
    await page.waitForTimeout(1800);
    // The seeded local folder renders 40 downloaded rows with xmark buttons.
    const remove = page.getByRole('button', { name: /remove/i }).first();
    await expect(remove).toBeVisible();
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .filter((b) => (b.textContent || '').trim() === '' && !b.getAttribute('aria-label') && !b.title)
        .map((b) => b.className.slice(0, 60))
        .filter((c) => c.includes('rounded-full'))
    );
    expect(unnamed).toEqual([]);
  });
});

test.describe('display preferences', () => {
  test('the font-scale setting applies to fixed-px labels', async ({ page }) => {
    await boot(page);
    await page.keyboard.press('Control+b');
    const badge = page.locator('.font-mono').first(); // the Ctrl+B shortcut badge
    const at100 = await badge.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(at100).toBeGreaterThan(0);
    await page.evaluate(() => {
      // Same variable Settings -> Display writes (displayPrefs.ts).
      document.documentElement.style.setProperty('--sadda-font-scale', '1.2');
    });
    const at120 = await badge.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    // 11px must become ~13.2px: px literals used to stay 11px at any scale.
    expect(at120).toBeGreaterThan(at100 * 1.15);
    expect(at120).toBeLessThan(at100 * 1.25);
  });
});

test.describe('target size (sliders)', () => {
  test('the seek and volume slider elements meet the 24px minimum', async ({ page }) => {
    await boot(page);
    const heights = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="slider"]')).map((e) => e.getBoundingClientRect().height)
    );
    expect(heights.length).toBe(2);
    for (const h of heights) expect(h).toBeGreaterThanOrEqual(24);
  });
});

test.describe('performance', () => {
  test('the document does not block first paint on external font stylesheets', async ({ page }) => {
    await boot(page);
    const remoteFontStylesheets = await page.locator('link[rel="stylesheet"][href^="https://fonts."]').count();
    expect(remoteFontStylesheets).toBe(0);
  });
});

test.describe('focus visible (WCAG 2.4.7)', () => {
  for (const dark of [false, true]) {
    test(`keyboard focus is visible on every shell control (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await boot(page, dark);
      await page.mouse.click(5, 400); // park focus on the document, not a control
      const missing = new Set<string>();
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        // Library rings animate in (transition-shadow); sample the settled state.
        await page.waitForTimeout(250);
        const r = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          const c = getComputedStyle(el);
          // The app ring is a 2px outline. Text fields inside a styled
          // wrapper (topbar search) show focus on the wrapper instead: a
          // focus-within border/ring, so accept a ring with a spread there.
          const outline = c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) >= 2;
          const wrap = el.tagName === 'INPUT' && el.parentElement
            ? getComputedStyle(el.parentElement).boxShadow
            : 'none';
          const wrapperRing = /\d+px 0px 0px [1-9]\d*px/.test(wrap.replace(/rgba\(0, 0, 0, 0\)[^,]*/g, ''));
          if (outline || wrapperRing) return null;
          return `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}[${el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30)}]`;
        });
        if (r) missing.add(r);
      }
      expect([...missing]).toEqual([]);
    });
  }
});
