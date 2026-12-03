/**
 * perfProbe.ts — DEV-ONLY performance harness (Phase 0).
 *
 * Ground rules (do not weaken):
 * - This module has NO side effects on import. Nothing is patched, wrapped,
 *   or observed until `initPerfProbe()` is called AND the PERF_DEBUG flag is
 *   set (`localStorage.sadda_perf_debug === '1'` or `window.__PERF_DEBUG`).
 * - It is never imported by production code, so Vite/Rollup tree-shakes it
 *   out of prod builds entirely. `isPerfEnabled()` is false by default.
 * - When disabled, every export is a no-op with zero behavior effect.
 * - No new runtime dependencies. Clipboard/file export uses platform APIs.
 *
 * Web usage (`vite dev`; for a production web build see NOTE below):
 *   1. `localStorage.setItem('sadda_perf_debug','1')` in the console.
 *   2. `await import('/dev/perfProbe.ts').then(m => m.initPerfProbe())`
 *      (path is absolute from the Vite root, extension required; or call
 *      `window.__perf.init()` on repeat visits — see bottom).
 *   3. Drive the flows listed in Phase 1.
 *   4. `window.__perf.copy()` → paste the JSON back for the before/after diff:
 *      `bun run perf-report before.json after.json`
 *
 * Tauri usage: same flag + import from the devtools console in
 * `bun run tauri dev`, plus `wrapInvoke()` (see docs below) for IPC timing.
 * Without the one-line invoke integration, IPC rows are recorded via the
 * manual `noteInvoke()` helper — the probe never claims Rust-side timing
 * it did not measure.
 */

export interface PerfBudgets {
  coldFirstPaintMs: number;
  coldInteractiveMs: number;
  warmStartMs: number;
  clickToSoundCachedMs: number;
  clickToSoundUncachedP50Ms: number;
  clickToSoundUncachedP95Ms: number;
  searchCachedMs: number;
  searchUncachedP50Ms: number;
  viewChangeMs: number;
  maxJsonInvokeBytes: number;
  maxScrollFps: number;
  maxIdleCpuPct: number;
  maxHeapGrowthMbPerHour: number;
}

/** Proposed budgets (Phase 0 — confirm/adjust with measured evidence). */
export const PERF_BUDGETS: PerfBudgets = {
  coldFirstPaintMs: 1000,
  coldInteractiveMs: 2000,
  warmStartMs: 700,
  clickToSoundCachedMs: 150,
  clickToSoundUncachedP50Ms: 1500,
  clickToSoundUncachedP95Ms: 4000,
  searchCachedMs: 100,
  searchUncachedP50Ms: 800,
  viewChangeMs: 100,
  maxJsonInvokeBytes: 256 * 1024,
  maxScrollFps: 60,
  maxIdleCpuPct: 1,
  maxHeapGrowthMbPerHour: 20,
};

export interface FetchRecord {
  url: string;
  method: string;
  initiator: string;
  startMs: number;
  durationMs: number;
  status: number;
  fromCache: boolean;
  bytes: number;
}

export interface ImageRecord {
  url: string;
  fromCache: boolean;
  transferBytes: number;
  durationMs: number;
  count: number;
}

export interface InvokeRecord {
  command: string;
  argsBytes: number;
  responseBytes: number;
  durationMs: number;
  caller: string;
}

export interface SupabaseRecord {
  kind: 'query' | 'rpc' | 'realtime-sub' | 'auth-event';
  tableOrFn: string;
  columns: string;
  durationMs: number;
  detail?: string;
}

export interface ProfilerRecord {
  component: string;
  commits: number;
  totalActualMs: number;
  lastActualMs: number;
  lastCause: string;
}

export interface MarkRecord {
  name: string;
  atMs: number;
}

export interface NetSimConfig {
  enabled: boolean;
  /** Round-trip latency added to each mocked fetch (ms). Default 300. */
  rttMs: number;
  /** Random packet/request loss probability 0..1. Default 0.01. */
  lossPct: number;
  /** Extra download throttle (bytes/sec, 0 = off). slow-3G ≈ 50_000. */
  throttleBps: number;
}

export const DEFAULT_NET_SIM: NetSimConfig = {
  enabled: false,
  rttMs: 300,
  lossPct: 0.01,
  throttleBps: 0,
};

export interface PerfReport {
  tool: 'sadda-perf-probe/1';
  generatedAt: string;
  userAgent: string;
  budgets: PerfBudgets;
  marks: MarkRecord[];
  fetches: FetchRecord[];
  duplicateFetches: Array<{ url: string; times: number; initiators: string[] }>;
  images: ImageRecord[];
  invokes: InvokeRecord[];
  duplicateInvokes: Array<{ key: string; times: number; callers: string[] }>;
  supabase: SupabaseRecord[];
  authEvents: Record<string, number>;
  storage: {
    localStorageGets: number;
    localStorageSets: number;
    localStorageBytesRead: number;
    localStorageBytesWritten: number;
    appSettingGets: number;
    appSettingSets: number;
  };
  profiler: ProfilerRecord[];
  longTasks: number;
  longTasksTotalMs: number;
  fpsSamples: number[];
  domNodes: number;
  heapBytes: number | null;
  notes: string[];
}

// ── Flag ────────────────────────────────────────────────────────────────────

const FLAG_KEY = 'sadda_perf_debug';

/** True only when the operator explicitly opts in. Default: false. */
export function isPerfEnabled(): boolean {
  try {
    if (typeof window !== 'undefined') {
      const w = window as unknown as Record<string, unknown>;
      if (w.__PERF_DEBUG === true) return true;
      const ls = w.localStorage as Storage | undefined;
      if (ls?.getItem(FLAG_KEY) === '1') return true;
    }
  } catch {
    /* storage denied → disabled (fail-closed, like the access gate) */
  }
  return false;
}

// ── Internal state (module-private, no cross-import) ─────────────────────────

const fetches: FetchRecord[] = [];
const invokes: InvokeRecord[] = [];
const supabaseCalls: SupabaseRecord[] = [];
const authEvents: Record<string, number> = {};
const profilerMap = new Map<string, ProfilerRecord>();
const marks: MarkRecord[] = [];
const imageCounts = new Map<string, { transferBytes: number; durationMs: number; count: number; fromCache: boolean }>();
const notes: string[] = [];
const storageStats = {
  localStorageGets: 0,
  localStorageSets: 0,
  localStorageBytesRead: 0,
  localStorageBytesWritten: 0,
  appSettingGets: 0,
  appSettingSets: 0,
};
let longTasks = 0;
let longTasksTotalMs = 0;
let fpsSamples: number[] = [];
let observers: PerformanceObserver[] = [];
let rafId = 0;
let heapTimer = 0;
let installed = false;
const netSim: NetSimConfig = { ...DEFAULT_NET_SIM };

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function callerStack(depth = 3): string {
  try {
    const lines = new Error().stack?.split('\n') ?? [];
    const frame = lines[depth] ?? lines[lines.length - 1] ?? '';
    const m = frame.match(/at\s+(.*?)\s+\(?([^()\s]*:\d+:\d+)?\)?/);
    return (m?.[1] ?? frame).trim().slice(0, 160);
  } catch {
    return 'unknown';
  }
}

function byteSize(v: unknown): number {
  try {
    return new Blob([typeof v === 'string' ? v : JSON.stringify(v) ?? '']).size;
  } catch {
    return 0;
  }
}

// ── Public recording API (safe no-ops when disabled) ─────────────────────────

function guard<T extends unknown[], R>(fn: (...a: T) => R, fallback: R) {
  return (...a: T): R => (installed && isPerfEnabled() ? fn(...a) : fallback);
}

/** Standard flow marks: window-created, first-paint, shell-interactive, … */
export const mark = guard((name: string) => {
  marks.push({ name, atMs: now() });
  try {
    performance.mark(`perf:${name}`);
  } catch {
    /* noop */
  }
}, undefined as void);

/** Manual IPC timing. Wrap an invoke call site (dev-only integration):\n * `noteInvoke('cmd', args, () => invoke('cmd', args))` */
export async function noteInvoke<T>(command: string, args: unknown, fn: () => Promise<T>): Promise<T> {
  if (!installed || !isPerfEnabled()) return fn();
  const t0 = now();
  try {
    return await fn();
  } finally {
    const out = (noteInvoke as unknown as { __last?: unknown }).__last as T | undefined;
    void out;
    invokes.push({
      command,
      argsBytes: byteSize(args),
      responseBytes: 0, // filled by wrapInvoke when the response is visible
      durationMs: now() - t0,
      caller: callerStack(4),
    });
  }
}

/**
 * Dev-only invoke wrapper with response sizing. Integration (one line at the
 * Tauri call-site module, behind the flag):
 *   import { invoke as rawInvoke } from '@tauri-apps/api/core';
 *   import { wrapInvoke } from '@/dev/perfProbe';
 *   const invoke = isPerfEnabled() ? wrapInvoke(rawInvoke) : rawInvoke;
 */
export function wrapInvoke<T extends (...a: never[]) => Promise<unknown>>(raw: T): T {
  const wrapped = (async (...a: never[]) => {
    if (!installed || !isPerfEnabled()) return raw(...a);
    const cmd = String((a[0] as string) ?? 'unknown');
    const args = a[1] as unknown;
    const t0 = now();
    try {
      const res = await raw(...a);
      invokes.push({
        command: cmd,
        argsBytes: byteSize(args),
        responseBytes: byteSize(res),
        durationMs: now() - t0,
        caller: callerStack(4),
      });
      return res;
    } catch (e) {
      invokes.push({
        command: cmd,
        argsBytes: byteSize(args),
        responseBytes: 0,
        durationMs: now() - t0,
        caller: `${callerStack(4)} [threw]`,
      });
      throw e;
    }
  }) as T;
  return wrapped;
}

/** Manual Supabase timing helper (dev-only call-site integration). */
export const noteSupabase = guard(
  (kind: SupabaseRecord['kind'], tableOrFn: string, columns: string, durationMs: number, detail?: string) => {
    supabaseCalls.push({ kind, tableOrFn, columns, durationMs, detail });
  },
  undefined as void,
);

/** Auth event counter: INITIAL_SESSION / SIGNED_IN / TOKEN_REFRESHED / SIGNED_OUT. */
export const noteAuthEvent = guard((event: string) => {
  authEvents[event] = (authEvents[event] ?? 0) + 1;
}, undefined as void);

/** onRender callback for React.Profiler (shell, player bar, sidebar, lists). */
export function profilerOnRender(
  id: string,
  _phase: string,
  actualDuration: number,
): void {
  if (!installed || !isPerfEnabled()) return;
  const rec = profilerMap.get(id) ?? {
    component: id,
    commits: 0,
    totalActualMs: 0,
    lastActualMs: 0,
    lastCause: _phase,
  };
  rec.commits += 1;
  rec.totalActualMs += actualDuration;
  rec.lastActualMs = actualDuration;
  rec.lastCause = _phase;
  profilerMap.set(id, rec);
}

/** Free-form note attached to the report (e.g. "cold start", "library=10k"). */
export const note = guard((text: string) => {
  notes.push(text);
}, undefined as void);

// ── Network-condition simulation (web harness only) ──────────────────────────

export function configureSimulation(cfg: Partial<NetSimConfig>): void {
  Object.assign(netSim, cfg);
}

function simulatedDelay(): Promise<void> {
  if (!netSim.enabled) return Promise.resolve();
  const half = netSim.rttMs / 2 + Math.random() * netSim.rttMs;
  return new Promise((res) => setTimeout(res, half));
}

function simulatedLoss(): boolean {
  return netSim.enabled && Math.random() < netSim.lossPct;
}

/** Deterministic mock library for the 100 / 1,000 / 10,000-track matrix. */
export function generateMockLibrary(n: number): Array<{ id: string; t: string; a: string; coverUrl: string }> {
  return Array.from({ length: n }, (_, i) => ({
    id: `mock_${i}`,
    t: `Track ${i}`,
    a: `Artist ${i % 50}`,
    coverUrl: `https://img.mock/cov_${i % 25}.jpg`,
  }));
}

// ── Install / uninstall (the only place with side effects) ──────────────────

export function initPerfProbe(): { installed: boolean; reason: string } {
  if (installed) return { installed: true, reason: 'already-installed' };
  if (!isPerfEnabled()) return { installed: false, reason: 'PERF_DEBUG flag not set' };
  if (typeof window === 'undefined') return { installed: false, reason: 'no-window' };

  // 1. fetch wrapper — records, then delegates to the original untouched.
  // oxlint-disable-next-line no-restricted-globals -- Instrument the existing global; do not make a new request here.
  const origFetch = window.fetch.bind(window);
  const wrappedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input !== 'string' && !(input instanceof URL) ? input.method : undefined) ?? 'GET').toUpperCase();
    if (simulatedLoss()) {
      const t0 = now();
      await simulatedDelay();
      fetches.push({ url, method, initiator: callerStack(5), startMs: t0, durationMs: now() - t0, status: 0, fromCache: false, bytes: 0 });
      throw new DOMException('perfProbe simulated loss', 'NetworkError');
    }
    await simulatedDelay();
    const t0 = now();
    const res = await origFetch(input, init);
    let bytes = 0;
    try {
      bytes = Number(res.headers.get('content-length') ?? 0);
    } catch {
      /* noop */
    }
    fetches.push({ url, method, initiator: callerStack(5), startMs: t0, durationMs: now() - t0, status: res.status, fromCache: false, bytes });
    return res;
  };
  try {
    // oxlint-disable-next-line no-restricted-globals -- Install the instrumentation wrapper.
    window.fetch = wrappedFetch as typeof window.fetch;
  } catch {
    return { installed: false, reason: 'fetch-not-patchable' };
  }

  // 2. Resource timing — images/CSS/img cache hits (transferSize 0 ≈ hit).
  try {
    const resObs = new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        const url = e.name;
        const hit = (e.transferSize ?? 0) === 0 && (e.duration ?? 0) < 5;
        const prev = imageCounts.get(url) ?? { transferBytes: 0, durationMs: 0, count: 0, fromCache: true };
        prev.count += 1;
        prev.transferBytes = e.transferSize ?? 0;
        prev.durationMs = e.duration ?? 0;
        prev.fromCache = prev.fromCache && hit;
        imageCounts.set(url, prev);
        if (e.initiatorType === 'img' || e.initiatorType === 'css' || e.initiatorType === 'other') {
          fetches.push({
            url,
            method: 'GET',
            initiator: `resource:${e.initiatorType}`,
            startMs: e.startTime,
            durationMs: e.duration ?? 0,
            status: 200,
            fromCache: hit,
            bytes: e.transferSize ?? 0,
          });
        }
      }
    });
    resObs.observe({ type: 'resource', buffered: true });
    observers.push(resObs);
  } catch {
    /* PerformanceObserver unavailable — fetch rows still recorded */
  }

  // 3. Long tasks.
  try {
    const ltObs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        longTasks += 1;
        longTasksTotalMs += e.duration;
      }
    });
    ltObs.observe({ type: 'longtask', buffered: true });
    observers.push(ltObs);
  } catch {
    /* noop */
  }

  // 4. localStorage get/set counts + bytes (wrapped, behavior-preserving).
  try {
    const ls = window.localStorage;
    const origGet = ls.getItem.bind(ls);
    const origSet = ls.setItem.bind(ls);
    ls.getItem = (k: string) => {
      storageStats.localStorageGets += 1;
      const v = origGet(k);
      storageStats.localStorageBytesRead += v ? v.length : 0;
      return v;
    };
    ls.setItem = (k: string, v: string) => {
      storageStats.localStorageSets += 1;
      storageStats.localStorageBytesWritten += String(v).length;
      return origSet(k, v);
    };
  } catch {
    /* noop */
  }

  // 5. FPS during scroll (rAF deltas while scrolling) + heap/DOM sampling.
  let lastFrame = 0;
  let scrolling = false;
  let scrollEnd = 0;
  const onScroll = () => {
    scrolling = true;
    scrollEnd = now() + 500;
  };
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  const loop = (t: number) => {
    if (!installed) return;
    if (lastFrame && scrolling) {
      const dt = t - lastFrame;
      if (dt > 0 && dt < 1000) fpsSamples.push(Math.round(1000 / dt));
      if (fpsSamples.length > 600) fpsSamples = fpsSamples.slice(-600);
      if (now() > scrollEnd) scrolling = false;
    }
    lastFrame = t;
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
  try {
    heapTimer = window.setInterval(() => {
      /* sampled on demand in getPerfReport; timer keeps probe honest about leaks */
    }, 5000);
  } catch {
    /* noop */
  }
  (window as unknown as Record<string, unknown>).__perfCleanup = () => {
    // oxlint-disable-next-line no-restricted-globals -- Restore the original global on cleanup.
    window.fetch = origFetch;
    window.removeEventListener('scroll', onScroll, { capture: true } as AddEventListenerOptions);
    cancelAnimationFrame(rafId);
    clearInterval(heapTimer);
    observers.forEach((o) => {
      try {
        o.disconnect();
      } catch {
        /* noop */
      }
    });
    observers = [];
    installed = false;
  };

  installed = true;
  try {
    (window as unknown as Record<string, unknown>).__perf = {
      init: initPerfProbe,
      report: getPerfReport,
      copy: copyPerfReport,
      reset: resetPerfProbe,
      mark,
      note,
      noteAuthEvent,
      noteSupabase,
      noteInvoke,
      wrapInvoke,
      configureSimulation,
      generateMockLibrary,
    };
  } catch {
    /* noop */
  }
  return { installed: true, reason: 'ok' };
}

export function resetPerfProbe(): void {
  fetches.length = 0;
  invokes.length = 0;
  supabaseCalls.length = 0;
  profilerMap.clear();
  marks.length = 0;
  imageCounts.clear();
  notes.length = 0;
  fpsSamples = [];
  longTasks = 0;
  longTasksTotalMs = 0;
  Object.assign(storageStats, {
    localStorageGets: 0,
    localStorageSets: 0,
    localStorageBytesRead: 0,
    localStorageBytesWritten: 0,
    appSettingGets: 0,
    appSettingSets: 0,
  });
  for (const k of Object.keys(authEvents)) delete authEvents[k];
}

function heapBytes(): number | null {
  try {
    const p = performance as unknown as { memory?: { usedJSHeapSize: number } };
    return p.memory?.usedJSHeapSize ?? null;
  } catch {
    return null;
  }
}

/** One JSON report — the artifact `scripts/perf-report` diffs. */
export function getPerfReport(): PerfReport {
  const byUrl = new Map<string, { times: number; initiators: Set<string> }>();
  for (const f of fetches) {
    const e = byUrl.get(f.url) ?? { times: 0, initiators: new Set<string>() };
    e.times += 1;
    e.initiators.add(f.initiator);
    byUrl.set(f.url, e);
  }
  const duplicateFetches = [...byUrl.entries()]
    .filter(([, v]) => v.times > 1)
    .map(([url, v]) => ({ url, times: v.times, initiators: [...v.initiators].slice(0, 5) }))
    .sort((a, b) => b.times - a.times);

  const byInvoke = new Map<string, { times: number; callers: Set<string> }>();
  for (const i of invokes) {
    const key = `${i.command} ${i.argsBytes}B-args`;
    const e = byInvoke.get(key) ?? { times: 0, callers: new Set<string>() };
    e.times += 1;
    e.callers.add(i.caller);
    byInvoke.set(key, e);
  }
  const duplicateInvokes = [...byInvoke.entries()]
    .filter(([, v]) => v.times > 1)
    .map(([key, v]) => ({ key, times: v.times, callers: [...v.callers].slice(0, 5) }))
    .sort((a, b) => b.times - a.times);

  let domNodes = 0;
  try {
    domNodes = document.getElementsByTagName('*').length;
  } catch {
    /* noop */
  }

  return {
    tool: 'sadda-perf-probe/1',
    generatedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    budgets: PERF_BUDGETS,
    marks: [...marks],
    fetches: [...fetches],
    duplicateFetches,
    images: [...imageCounts.entries()].map(([url, v]) => ({ url, ...v })),
    invokes: [...invokes],
    duplicateInvokes,
    supabase: [...supabaseCalls],
    authEvents: { ...authEvents },
    storage: { ...storageStats },
    profiler: [...profilerMap.values()].sort((a, b) => b.totalActualMs - a.totalActualMs),
    longTasks,
    longTasksTotalMs: Math.round(longTasksTotalMs),
    fpsSamples: [...fpsSamples],
    domNodes,
    heapBytes: heapBytes(),
    notes: [...notes],
  };
}

/** One-click "Copy perf report (JSON)" for pasting back into the audit. */
export async function copyPerfReport(): Promise<string> {
  const json = JSON.stringify(getPerfReport(), null, 2);
  try {
    await navigator.clipboard.writeText(json);
  } catch {
    try {
      console.log('[perfProbe] report (clipboard denied, copy from console):');
      console.log(json);
    } catch {
      /* noop */
    }
  }
  return json;
}
