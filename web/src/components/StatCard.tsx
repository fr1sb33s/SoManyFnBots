import type { ReactNode } from 'react';
import { formatCount, formatPercent } from '../lib/format';

interface StatCardProps {
  icon: ReactNode;
  label: string;
  value: string;
  hint: string;
  tone?: 'accent' | 'real' | 'bot' | 'neutral';
}

export function StatCard({ icon, label, value, hint, tone = 'neutral' }: StatCardProps) {
  return (
    <article className={`stat-card stat-card--${tone}`}>
      <div className="stat-top">
        <span className="stat-icon" aria-hidden="true">
          {icon}
        </span>
        <span>{label}</span>
      </div>
      <div className="stat-value">{value}</div>
      <div className="stat-hint">{hint}</div>
    </article>
  );
}

/** Tiny helper so pages agree on how shares are phrased. */
export function shareText(part: number, whole: number): string {
  if (whole <= 0) return '—';
  return formatPercent(part / whole, 0);
}

export function countText(value: number): string {
  return formatCount(value);
}
