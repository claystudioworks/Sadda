import { test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { boot, AUDIT_ROOT, PHASE } from './helpers';

test('boot performance snapshot', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    (window as unknown as { __perf: unknown[] }).__perf = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) (window as unknown as { __perf: unknown[] }).__perf.push({ name: e.name, start: Math.round(e.startTime), dur: Math.round(('duration' in e ? e.duration : 0) as number) });
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const le = e as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (!le.hadRecentInput && le.value) (window as unknown as { __perf: unknown[] }).__perf.push({ name: 'cls', value: le.value });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await boot(page);
  await page.waitForTimeout(2500);
  const data = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const res = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const js = res.filter((r) => r.name.endsWith('.tsx') || r.name.endsWith('.ts') || r.name.includes('/@vite'));
    const transfer = res.reduce((a, r) => a + (r.transferSize || 0), 0);
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    return {
      domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      firstContentfulPaint: paint ? Math.round(paint.startTime) : null,
      requests: res.length,
      transferKB: Math.round(transfer / 1024),
      devModuleRequests: js.length,
      observers: (window as unknown as { __perf: unknown[] }).__perf.slice(0, 10),
    };
  });
  const dir = path.join(AUDIT_ROOT, PHASE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `perf-${testInfo.project.name}.json`), JSON.stringify(data, null, 2));
  console.log('PERF:' + JSON.stringify(data));
});
