import type { ReactNode } from 'react';

interface StatCardProps {
  label: ReactNode;
  value: ReactNode;
  description: ReactNode;
}

/** Compact profile metric with one hierarchy for all stats. */
export function StatCard({ label, value, description }: StatCardProps) {
  return (
    <div className="card-surface sm:ak-frame-p-5 ak-frame ak-frame-2xl/4 border transition-colors flex flex-col justify-between bg-surface border-line">
      <span className="text-2xs font-semibold block mb-1 text-ink-muted">{label}</span>
      <div className="text-2xl sm:text-3xl font-semibold font-numeral tracking-tight text-ink">{value}</div>
      <span className="text-2xs block mt-1.5 truncate text-ink-faint">{description}</span>
    </div>
  );
}
