#!/usr/bin/env node
/**
 * scripts/perf-report.mjs — diff two perfProbe JSON reports (before/after).
 * Dev-only tooling. No runtime dependencies.
 *
 *   npm run perf-report -- before.json after.json [--fail-on-regression]
 *
 * Exit code: 0 when no budget regressions / duplicate-count increases,
 * 1 with --fail-on-regression when the "after" report is worse.
 */
import { readFileSync } from 'node:fs';

const [beforePath, afterPath, ...flags] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error('usage: node scripts/perf-report.mjs <before.json> <after.json> [--fail-on-regression]');
  process.exit(2);
}

const before = JSON.parse(readFileSync(beforePath, 'utf8'));
const after = JSON.parse(readFileSync(afterPath, 'utf8'));
const failOnRegression = flags.includes('--fail-on-regression');
const budgets = after.budgets ?? before.budgets ?? {};

const rows = [];
let regressions = 0;
const check = (name, b, a, unit, lowerIsBetter = true) => {
  const delta = a - b;
  const worse = lowerIsBetter ? delta > 0 : delta < 0;
  if (worse) regressions += 1;
  rows.push({ metric: name, before: `${b}${unit}`, after: `${a}${unit}`, delta: `${delta > 0 ? '+' : ''}${delta}${unit}`, worse });
};

const ms = (marks, name) => marks.find((m) => m.name === name)?.atMs ?? NaN;
const span = (marks, a, b) => {
  const x = ms(marks, a);
  const y = ms(marks, b);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round(y - x) : NaN;
};

const bSpan = span(before.marks ?? [], 'window-created', 'shell-interactive');
const aSpan = span(after.marks ?? [], 'window-created', 'shell-interactive');
if (Number.isFinite(bSpan) && Number.isFinite(aSpan)) check('boot→interactive', bSpan, aSpan, 'ms');
check('fetch count', (before.fetches ?? []).length, (after.fetches ?? []).length, '');
check('duplicate-fetch urls', (before.duplicateFetches ?? []).length, (after.duplicateFetches ?? []).length, '');
check('invoke count', (before.invokes ?? []).length, (after.invokes ?? []).length, '');
check('duplicate-invoke keys', (before.duplicateInvokes ?? []).length, (after.duplicateInvokes ?? []).length, '');
check('long tasks', before.longTasks ?? 0, after.longTasks ?? 0, '');
check('long-task total', before.longTasksTotalMs ?? 0, after.longTasksTotalMs ?? 0, 'ms');
check('DOM nodes', before.domNodes ?? 0, after.domNodes ?? 0, '');
const fps = (r) => (r.fpsSamples?.length ? r.fpsSamples.reduce((s, v) => s + v, 0) / r.fpsSamples.length : NaN);
const bFps = fps(before);
const aFps = fps(after);
if (Number.isFinite(bFps) && Number.isFinite(aFps)) check('mean scroll fps', Math.round(bFps), Math.round(aFps), '', false);

// Budget verdicts on the AFTER report.
const verdicts = [];
const over = (name, v, limit) => {
  if (Number.isFinite(v) && Number.isFinite(limit) && v > limit) {
    verdicts.push(`OVER BUDGET: ${name} = ${v} (budget ${limit})`);
    regressions += 1;
  }
};
over('warm start (boot→interactive)', aSpan, budgets.warmStartMs);

console.log(`perf-report: ${beforePath} → ${afterPath}\n`);
console.table(rows);
if (verdicts.length) console.log(verdicts.join('\n'));
console.log(`\n${regressions === 0 ? 'OK: no regressions' : `${regressions} regression(s)`}`);
process.exit(failOnRegression && regressions > 0 ? 1 : 0);
