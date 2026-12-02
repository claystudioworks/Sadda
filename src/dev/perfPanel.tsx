/**
 * perfPanel.tsx — hidden PERF_DEBUG dev panel (Phase 9 ask).
 *
 * Never imported by the app (tree-shaken from prod). Mount from the console:
 *   localStorage.setItem('sadda_perf_debug','1')
 *   await import('/dev/perfPanel').then(m => m.mountPerfPanel())
 * Shows live cache hit rates, in-flight requests, invoke counts, slow
 * components, storage counters, and one-click report copy. Unmount with
 * `unmountPerfPanel()`. Zero behavior effect when not mounted.
 */
import React, { useState, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { isPerfEnabled } from './perfProbe';
import { imageCacheStats } from '../services/image/imageService';
import { resourceStats } from '../services/resource/resourceLayer';
import { entityStats } from '../services/resource/entityStore';

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return n;
}

const Panel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useTick(1000);
  const [report, setReport] = useState<unknown>(null);
  const img = imageCacheStats();
  const res = resourceStats();
  const ent = entityStats();
  const imgTotal = img.hits + img.misses;
  const resTotal = res.fresh + res.stale + res.miss;
  const row = (k: string, v: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span style={{ opacity: 0.7 }}>{k}</span>
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
    </div>
  );
  return (
    <div
      style={{
        position: 'fixed', right: 12, bottom: 12, width: 340, maxHeight: '70vh', overflowY: 'auto',
        background: 'rgba(10,10,14,0.95)', color: '#eee', border: '1px solid #444',
        borderRadius: 12, padding: 12, fontSize: 12, zIndex: 99999, fontFamily: 'monospace',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
        <strong>PERF_DEBUG</strong>
        <button onClick={onClose} style={{ cursor: 'pointer' }}>×</button>
      </div>
      <div style={{ opacity: 0.6, marginBottom: 4 }}>images (single pipeline)</div>
      {row('hit rate', imgTotal ? `${Math.round((100 * img.hits) / imgTotal)}%` : '—')}
      {row('memory / in-flight', `${img.memory} / ${img.inflight}`)}
      <div style={{ opacity: 0.6, margin: '8px 0 4px' }}>resources</div>
      {row('fresh/stale/miss', `${res.fresh}/${res.stale}/${res.miss}`)}
      {row('hit rate', resTotal ? `${Math.round((100 * (res.fresh + res.stale)) / resTotal)}%` : '—')}
      {row('entities tr/al/ar', `${ent.tracks}/${ent.albums}/${ent.artists}`)}
      <div style={{ opacity: 0.6, margin: '8px 0 4px' }}>probe</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          style={{ cursor: 'pointer' }}
          onClick={async () => {
            const { getPerfReport } = await import('./perfProbe');
            setReport(getPerfReport());
          }}
        >
          Snapshot report
        </button>
        <button
          style={{ cursor: 'pointer' }}
          onClick={async () => {
            const { copyPerfReport } = await import('./perfProbe');
            await copyPerfReport();
          }}
        >
          Copy report JSON
        </button>
      </div>
      {report ? (
        <pre style={{ marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 240, overflowY: 'auto' }}>
          {JSON.stringify(report, null, 1).slice(0, 4000)}
        </pre>
      ) : null}
      <div style={{ opacity: 0.5, marginTop: 8 }}>
        Invoke counts + slow components: integrate wrapInvoke() at call sites
        (dev-only, approved) and profilerOnRender in shell Profiler wrappers.
      </div>
    </div>
  );
};

export function mountPerfPanel(): boolean {
  if (!isPerfEnabled() || root) return false;
  try {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    root.render(<Panel onClose={unmountPerfPanel} />);
    return true;
  } catch {
    return false;
  }
}

export function unmountPerfPanel(): void {
  try {
    root?.unmount();
  } catch { /* noop */ }
  root = null;
  try {
    host?.remove();
  } catch { /* noop */ }
  host = null;
}
