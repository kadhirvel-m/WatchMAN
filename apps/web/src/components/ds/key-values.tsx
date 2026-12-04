import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface KeyValueItem {
  label: string;
  value: ReactNode;
  /** Monospace value (ids, hashes, IPs). */
  mono?: boolean;
  /** Skip the row (e.g. a field the role may not see). */
  hidden?: boolean;
  /** Stacked layout: span every column. */
  wide?: boolean;
}

/**
 * Definition list for detail pages and cards. `stacked` (default): label above value in 1–3 responsive columns.
 * `inline`: label column + value column (stacks on phones); `dense` tightens it for side panels.
 */
export function KeyValues({ items, layout = 'stacked', cols = 2, dense, className }: { items: KeyValueItem[]; layout?: 'stacked' | 'inline'; cols?: 1 | 2 | 3; dense?: boolean; className?: string }) {
  const shown = items.filter((i) => !i.hidden);
  if (layout === 'inline') {
    return (
      <dl className={cn(dense ? 'grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs' : 'grid grid-cols-1 gap-x-4 gap-y-2.5 text-[13px] sm:grid-cols-[minmax(8rem,auto)_1fr]', className)}>
        {shown.map((it) => (
          <div key={it.label} className="contents">
            <dt className={dense ? 'text-faint' : 'text-muted-foreground'}>{it.label}</dt>
            <dd className={cn('min-w-0 break-words', dense ? (it.mono ? 'break-all font-mono text-[11px]' : 'text-[13px]') : it.mono && 'font-mono text-xs')}>{it.value ?? '—'}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <dl className={cn('grid gap-x-6 gap-y-3', cols === 1 ? 'grid-cols-1' : cols === 3 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2', className)}>
      {shown.map((it) => (
        <div key={it.label} className={cn('grid min-w-0 gap-0.5', it.wide && (cols === 3 ? 'sm:col-span-2 lg:col-span-3' : cols === 2 ? 'sm:col-span-2' : undefined))}>
          <dt className="text-xs text-faint">{it.label}</dt>
          <dd className={cn('min-w-0 break-words text-[13px] text-foreground', it.mono && 'font-mono text-xs')}>{it.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
