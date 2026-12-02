/**
 * Lighthouse on the production build (dev-only tooling).
 *
 * `npm run build` + `npx vite preview` first, then `node scripts/lighthouse.mjs`.
 * The app gates on Tauri IPC (boot.ts) in a plain browser, so the audit page
 * gets the same deterministic mock the Playwright harness uses, injected via
 * evaluateOnNewDocument before navigation. The resulting flow report lands in
 * ui-audit/lighthouse-flow.json; key metrics are printed as JSON.
 *
 * Puppeteer-core drives the Chromium binary that Playwright installed — no
 * second browser download.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { chromium } from '@playwright/test';
import { startFlow, desktopConfig } from 'lighthouse';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const URL_TO_AUDIT = process.env.AUDIT_URL || 'http://localhost:4173/';
const mock = fs.readFileSync(path.join(HERE, '../ui-tests/mock-tauri.js'), 'utf8');

const browser = await puppeteer.launch({
  executablePath: chromium.executablePath(),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(mock);

  // Desktop app: audit with desktop form factor and no artificial CPU
  // throttling — Lighthouse's mobile preset misrepresents a Tauri desktop
  // window.
  const desktop = {
    ...desktopConfig,
    settings: {
      ...desktopConfig.settings,
      throttling: { rtt: 40, throughput: 10 * 1024 * 1024, uploadThroughput: 5 * 1024 * 1024, cpuSlowdownMultiplier: 1, requestLatencyMs: 0 },
    },
  };
  const flow = await startFlow(page, { name: 'Sadda guest shell (production bundle)', config: desktop });
  await flow.navigate(URL_TO_AUDIT, { stepName: 'cold boot' });

  const result = await flow.createFlowResult();
  const outDir = path.join(HERE, '../../ui-audit');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'lighthouse-flow.json'), JSON.stringify(result, null, 2));

  const steps = result.steps.map((step) => {
    const lhr = step.lhr ?? step;
    const cats = lhr.categories || {};
    const audits = lhr.audits || {};
    const metric = (id) => audits[id]?.displayValue ?? audits[id]?.numericValue ?? null;
    const a11yFails = (cats.accessibility?.auditRefs || [])
      .filter((r) => audits[r.id] && audits[r.id].score !== 1 && audits[r.id].scoreMode !== 'notApplicable')
      .map((r) => ({ id: r.id, title: audits[r.id].title, score: audits[r.id].score }));
    return {
      step: lhr.requestedUrl || step.name,
      performance: cats.performance?.score,
      accessibility: cats.accessibility?.score,
      metrics: {
        fcp: metric('first-contentful-paint'),
        lcp: metric('largest-contentful-paint'),
        tbt: metric('total-blocking-time'),
        cls: metric('cumulative-layout-shift'),
        speedIndex: metric('speed-index'),
      },
      a11yFails,
    };
  });
  console.log('LIGHTHOUSE:' + JSON.stringify(steps, null, 2));
} finally {
  await browser.close();
}
