import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Stat({ label, value, hint, tone = 'neutral', icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'neutral' | 'good' | 'bad' | 'warn'; icon?: ReactNode }) {
  return (
    <div className="rounded-lg border bg-surface p-4 shadow-card">
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{label}</span>
        {icon ? <span aria-hidden className="[&_svg]:size-4">{icon}</span> : null}
      </div>
      <div
        className={cn(
          'tabular mt-1 text-2xl font-semibold',
          tone === 'good' && 'text-success',
          tone === 'bad' && 'text-destructive',
          tone === 'warn' && 'text-warning',
        )}
      >
        {value}
      </div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/** Accessible bar sparkline: decorative bars + a visually hidden summary table. */
export function BarSpark({ data, label, className }: { data: { label: string; value: number }[]; label: string; className?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <figure className={className}>
      <div className="flex h-24 items-end gap-[3px]" aria-hidden>
        {data.map((d, i) => (
          <div key={i} className="flex-1 rounded-t-sm bg-primary/70 transition-[height]" style={{ height: `${Math.max(4, (d.value / max) * 100)}%` }} title={`${d.label}: ${d.value}`} />
        ))}
      </div>
      <figcaption className="sr-only">
        {label}: {data.map((d) => `${d.label} ${d.value}`).join(', ')}
      </figcaption>
    </figure>
  );
}
