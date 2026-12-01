'use client';
import { useFormatter, useNow } from 'next-intl';

/** Renders an RFC3339 timestamp in Asia/Kolkata (P14) with a machine-readable <time>. */
export function Time({ value, mode = 'short', className }: { value: string | null | undefined; mode?: 'short' | 'relative' | 'time' | 'date'; className?: string }) {
  const f = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  if (!value) return <span className={className}>—</span>;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return <span className={className}>—</span>;
  const text = mode === 'relative' ? f.relativeTime(d, now) : f.dateTime(d, mode);
  return (
    <time dateTime={value} title={f.dateTime(d, 'short')} className={className ? `${className} tabular` : 'tabular'}>
      {text}
    </time>
  );
}
