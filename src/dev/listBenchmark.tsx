/**
 * listBenchmark.tsx — F8 dev-only benchmark (NEVER shipped).
 *
 * Mounts itself into a detached overlay root only when explicitly invoked
 * from the console: `await import('/dev/listBenchmark').then(m => m.runListBenchmark())`.
 * Compares the current `content-visibility:auto` full-DOM list against a
 * TanStack Virtual windowed list at 1k/5k/10k rows over identical rows:
 * mount time, DOM nodes, React commit counts, and (in a real browser with
 * the 300 ms sim OFF — this measures render cost, not network) scroll fps
 * via rAF deltas during programmatic scrolls.
 *
 * Adoption rule (owner decides): adopt Virtual only if it clearly beats
 * content-visibility at 5k rows AND drag-and-drop, shift-click range select,
 * keyboard nav, and scroll-to-playing-track keep working (manual checklist
 * in the results JSON).
 */
import React, { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { useVirtualizer } from '@tanstack/react-virtual';
import { generateMockLibrary } from './perfProbe';

export interface ListBenchResult {
  size: number;
  impl: 'content-visibility' | 'tanstack-virtual';
  mountMs: number;
  domNodes: number;
  commits: number;
  totalCommitMs: number;
  scrollFpsP50: number | null;
  parityChecklist: string[];
}

type Row = { id: string; t: string; a: string; coverUrl: string };

function FakeRow({ row, selected, onSelect }: { row: Row; selected: boolean; onSelect: (id: string) => void }) {
  return (
    <div
      data-row={row.id}
      onClick={() => onSelect(row.id)}
      style={{ display: 'flex', gap: 8, height: 56, alignItems: 'center', padding: '0 12px', contentVisibility: 'auto' }}
    >
      <input type="checkbox" checked={selected} readOnly tabIndex={-1} />
      <div style={{ width: 40, height: 40, background: '#444' }} />
      <div style={{ flex: 1 }}>{row.t} — {row.a}</div>
    </div>
  );
}

function FullList({ rows }: { rows: Row[] }) {
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  return (
    <div style={{ height: 600, overflowY: 'auto' }}>
      {rows.map((r) => (
        <FakeRow key={r.id} row={r} selected={sel.has(r.id)} onSelect={(id) => setSel((p) => new Set(p).add(id))} />
      ))}
    </div>
  );
}

function VirtualList({ rows }: { rows: Row[] }) {
  const parentRef = React.useRef<HTMLDivElement>(null);
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  const virt = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 56, overscan: 5 });
  return (
    <div ref={parentRef} style={{ height: 600, overflowY: 'auto' }}>
      <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
        {virt.getVirtualItems().map((v) => {
          const r = rows[v.index];
          return (
            <div key={r.id} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${v.start}px)` }}>
              <FakeRow row={r} selected={sel.has(r.id)} onSelect={(id) => setSel((p) => new Set(p).add(id))} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const PARITY = [
  'drag-and-drop reorder across the list',
  'shift-click range select',
  'keyboard up/down + enter',
  'scroll-to-playing-track on track change',
];

async function measure(impl: ListBenchResult['impl'], size: number): Promise<ListBenchResult> {
  const rows = generateMockLibrary(size) as Row[];
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#111;overflow:hidden;';
  document.body.appendChild(host);
  let commits = 0;
  let totalCommitMs = 0;
  const root = createRoot(host);
  const t0 = performance.now();
  await new Promise<void>((resolve) => {
    root.render(
      <Profiler
        id={`bench-${impl}-${size}`}
        onRender={(_id, _phase, actual) => {
          commits += 1;
          totalCommitMs += actual;
        }}
      >
        {impl === 'content-visibility' ? <FullList rows={rows} /> : <VirtualList rows={rows} />}
      </Profiler>
    );
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
  const mountMs = performance.now() - t0;
  const domNodes = host.getElementsByTagName('*').length;
  // Programmatic scroll fps (rAF deltas while scrolling the inner scroller).
  let scrollFpsP50: number | null = null;
  try {
    const scroller = host.querySelector('div[style*="overflow"]') as HTMLElement | null;
    const inner = (host.firstElementChild?.firstElementChild as HTMLElement | null) ?? host;
    const target = (scroller ?? inner) as HTMLElement;
    const samples: number[] = [];
    let last = 0;
    await new Promise<void>((resolve) => {
      let steps = 0;
      const tick = (t: number) => {
        if (last) samples.push(1000 / Math.max(1, t - last));
        last = t;
        target.scrollTop = (steps / 30) * target.scrollHeight;
        if (++steps < 30) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    samples.sort((a, b) => a - b);
    scrollFpsP50 = samples.length ? Math.round(samples[Math.floor(samples.length / 2)]) : null;
  } catch {
    scrollFpsP50 = null;
  }
  root.unmount();
  host.remove();
  return { size, impl, mountMs: Math.round(mountMs), domNodes, commits, totalCommitMs: Math.round(totalCommitMs), scrollFpsP50, parityChecklist: PARITY };
}

export async function runListBenchmark(): Promise<ListBenchResult[]> {
  const out: ListBenchResult[] = [];
  for (const size of [1000, 5000, 10000]) {
    out.push(await measure('content-visibility', size));
    out.push(await measure('tanstack-virtual', size));
  }
  console.table(out.map(({ parityChecklist: _p, ...r }) => r));
  console.log('[listBenchmark] parity checklist (verify manually before adopting):', PARITY);
  return out;
}
